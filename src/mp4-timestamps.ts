/**
 * Zero-dependency in-place timestamp de-jitterer for fragmented MP4 streams
 * produced by Chrome's CDP `Page.startScreenRecording`.
 *
 * Chrome's `Mp4MuxerDelegate` truncates per-sample `trun` durations (e.g.
 * `16666 µs -> 999` ticks at `1/60000`, losing 1 tick/frame across each
 * 120-frame fragment) and then snaps `tfdt.baseMediaDecodeTime` back to
 * wall-clock time at every keyframe (`moof`), creating a deterministic
 * `+18.5 ms` PTS discontinuity every 2 seconds. Independently, Chrome's
 * WebRTC-oriented `VideoCaptureOracle` can stretch dozens of consecutive
 * healthy 60 Hz frames to `17.4–18.8 ms` after a single brief hiccup.
 *
 * Because every `moof` fragment already allocates 64-bit/32-bit `tfdt` and
 * per-sample `uint32` `trun` duration slots in-place, this module rewrites
 * only those timestamp integers (plus matching `tfra` seek times and `mvhd`
 * duration) without shifting any byte offsets, touching the AV1 `mdat`
 * bitstream, or invoking `ffmpeg`.
 */

import fsp from "node:fs/promises";

interface BoxHeader {
  offset: number;
  headerSize: number;
  size: number;
  end: number;
  type: string;
}

interface SampleSlot {
  durByteOffset: number;
  rawDur: number;
}

interface FragmentRecord {
  moofOffset: number;
  tfdtOffset: number;
  tfdtVersion: number;
  tfdtBase: number;
  firstSampleIndex: number;
  samples: SampleSlot[];
}

export interface PatchMp4TimestampsResult {
  patched: boolean;
  reason?: string;
  timescale: number;
  sampleCount: number;
  fragmentCount: number;
  modifiedDurations: number;
  modifiedFragments: number;
  modifiedTfraEntries: number;
}

const UINT32_MAX = 0xffffffff;

function readBoxHeader(buf: Buffer, offset: number, limit: number): BoxHeader | null {
  if (offset < 0 || offset + 8 > limit) return null;
  const size32 = buf.readUInt32BE(offset);
  const type = buf.toString("ascii", offset + 4, offset + 8);
  let headerSize = 8;
  let size = size32;
  if (size32 === 1) {
    if (offset + 16 > limit) return null;
    const bigSize = buf.readBigUInt64BE(offset + 8);
    if (bigSize > BigInt(Number.MAX_SAFE_INTEGER)) return null;
    size = Number(bigSize);
    headerSize = 16;
  } else if (size32 === 0) {
    size = limit - offset;
  }
  if (size < headerSize || offset + size > limit) return null;
  return {
    offset,
    headerSize,
    size,
    end: offset + size,
    type,
  };
}

function readChildren(buf: Buffer, start: number, end: number): BoxHeader[] {
  const boxes: BoxHeader[] = [];
  let off = start;
  while (off + 8 <= end) {
    const box = readBoxHeader(buf, off, end);
    if (!box) break;
    boxes.push(box);
    off = box.end;
  }
  return boxes;
}

function findVideoTrackInfo(
  buf: Buffer,
  moov: BoxHeader
): {
  trackId: number;
  timescale: number;
  mvhd?: { version: number; timescale: number; durationOffset: number; duration: number };
} | null {
  const moovChildren = readChildren(buf, moov.offset + moov.headerSize, moov.end);
  let mvhdInfo:
    | { version: number; timescale: number; durationOffset: number; duration: number }
    | undefined;

  for (const child of moovChildren) {
    if (child.type === "mvhd") {
      const p = child.offset + child.headerSize;
      if (p + 20 <= child.end) {
        const version = buf[p];
        if (version === 1 && p + 32 <= child.end) {
          const timescale = buf.readUInt32BE(p + 20);
          const duration = Number(buf.readBigUInt64BE(p + 24));
          mvhdInfo = { version, timescale, durationOffset: p + 24, duration };
        } else if (version === 0 && p + 20 <= child.end) {
          const timescale = buf.readUInt32BE(p + 12);
          const duration = buf.readUInt32BE(p + 16);
          mvhdInfo = { version, timescale, durationOffset: p + 16, duration };
        }
      }
    }
  }

  for (const child of moovChildren) {
    if (child.type !== "trak") continue;
    const trakChildren = readChildren(buf, child.offset + child.headerSize, child.end);
    let trackId: number | null = null;
    let timescale: number | null = null;
    let isVideo = false;

    for (const tc of trakChildren) {
      if (tc.type === "tkhd") {
        const p = tc.offset + tc.headerSize;
        if (p + 24 <= tc.end) {
          const ver = buf[p];
          if (ver === 1 && p + 24 <= tc.end) {
            trackId = buf.readUInt32BE(p + 20);
          } else if (ver === 0 && p + 16 <= tc.end) {
            trackId = buf.readUInt32BE(p + 12);
          }
        }
      } else if (tc.type === "mdia") {
        const mdiaChildren = readChildren(buf, tc.offset + tc.headerSize, tc.end);
        for (const mc of mdiaChildren) {
          if (mc.type === "hdlr") {
            const p = mc.offset + mc.headerSize;
            if (p + 12 <= mc.end) {
              const handlerType = buf.toString("ascii", p + 8, p + 12);
              if (handlerType === "vide") isVideo = true;
            }
          } else if (mc.type === "mdhd") {
            const p = mc.offset + mc.headerSize;
            if (p + 24 <= mc.end) {
              const ver = buf[p];
              if (ver === 1 && p + 24 <= mc.end) {
                timescale = buf.readUInt32BE(p + 20);
              } else if (ver === 0 && p + 16 <= mc.end) {
                timescale = buf.readUInt32BE(p + 12);
              }
            }
          }
        }
      }
    }

    if (isVideo && trackId !== null && timescale !== null && timescale > 0) {
      return { trackId, timescale, mvhd: mvhdInfo };
    }
  }

  return null;
}

function parseVideoFragment(
  buf: Buffer,
  moof: BoxHeader,
  videoTrackId: number,
  firstSampleIndex: number
): FragmentRecord | null {
  const moofChildren = readChildren(buf, moof.offset + moof.headerSize, moof.end);

  for (const traf of moofChildren) {
    if (traf.type !== "traf") continue;
    const trafChildren = readChildren(buf, traf.offset + traf.headerSize, traf.end);

    let trackId: number | null = null;
    let tfdtOffset = -1;
    let tfdtVersion = 0;
    let tfdtBase = 0;
    const samples: SampleSlot[] = [];
    let unsupportedTrun = false;

    for (const tc of trafChildren) {
      if (tc.type === "tfhd") {
        const p = tc.offset + tc.headerSize;
        if (p + 8 <= tc.end) {
          trackId = buf.readUInt32BE(p + 4);
        }
      } else if (tc.type === "tfdt") {
        const p = tc.offset + tc.headerSize;
        if (p + 8 <= tc.end) {
          const ver = buf[p];
          if (ver === 1 && p + 12 <= tc.end) {
            tfdtOffset = p + 4;
            tfdtVersion = 1;
            tfdtBase = Number(buf.readBigUInt64BE(p + 4));
          } else if (ver === 0 && p + 8 <= tc.end) {
            tfdtOffset = p + 4;
            tfdtVersion = 0;
            tfdtBase = buf.readUInt32BE(p + 4);
          }
        }
      } else if (tc.type === "trun") {
        const p = tc.offset + tc.headerSize;
        if (p + 8 > tc.end) {
          unsupportedTrun = true;
          continue;
        }
        const flags = (buf[p + 1] << 16) | (buf[p + 2] << 8) | buf[p + 3];
        const sampleCount = buf.readUInt32BE(p + 4);
        const hasDuration = (flags & 0x000100) !== 0;
        if (!hasDuration) {
          unsupportedTrun = true;
          continue;
        }
        let cursor = p + 8;
        if (flags & 0x000001) cursor += 4; // data_offset
        if (flags & 0x000004) cursor += 4; // first_sample_flags

        let stride = 0;
        if (flags & 0x000100) stride += 4; // sample_duration (always first in entry)
        if (flags & 0x000200) stride += 4; // sample_size
        if (flags & 0x000400) stride += 4; // sample_flags
        if (flags & 0x000800) stride += 4; // sample_composition_time_offset

        if (stride < 4 || cursor + sampleCount * stride > tc.end) {
          unsupportedTrun = true;
          continue;
        }

        for (let i = 0; i < sampleCount; i++) {
          const durByteOffset = cursor + i * stride;
          samples.push({
            durByteOffset,
            rawDur: buf.readUInt32BE(durByteOffset),
          });
        }
      }
    }

    if (trackId !== videoTrackId) continue;
    if (unsupportedTrun || tfdtOffset < 0 || samples.length === 0) {
      return null;
    }
    return {
      moofOffset: moof.offset,
      tfdtOffset,
      tfdtVersion,
      tfdtBase,
      firstSampleIndex,
      samples,
    };
  }

  return null;
}

/**
 * Computes de-jittered integer frame indices for a sequence of raw PTS ticks.
 * Matches the same drift-bounded snap rule as `buildCfrFilterPrefix()` in `encode.ts`:
 * - Sub-half-frame deltas (`< 0.55`) stay monotonic without advancing past wall clock.
 * - Single-VSync active frames (`0.55..1.45` frames, including `999`-tick truncation,
 *   `+18.5 ms` `moof` keyframe jumps, and `VideoCaptureOracle` `17.4–18.8 ms` ramps)
 *   snap to exact `+1` frame while cumulative drift is `<= 8` frames.
 * - True single-frame drops (`1.45..2.5`) advance cleanly by `Math.round(d)`.
 * - Static idle holds (`>= 2.5` frames) re-anchor to true wall-clock elapsed frames.
 */
export function computeDejitteredPtsTicks(
  rawPts: readonly number[],
  timescale: number,
  targetFps: number
): number[] {
  const n = rawPts.length;
  if (n === 0) return [];
  const safeFps = Math.max(1, Math.round(targetFps));
  const ticksPerFrame = timescale / safeFps;
  if (!Number.isFinite(ticksPerFrame) || ticksPerFrame <= 0) {
    return [...rawPts];
  }

  const startRaw = rawPts[0];
  const frameIndices = new Array<number>(n);
  frameIndices[0] = 0;

  for (let i = 1; i < n; i++) {
    const dFrames = (rawPts[i] - rawPts[i - 1]) / ticksPerFrame;
    const wallFrames = (rawPts[i] - startRaw) / ticksPerFrame;
    const wallIdx = Math.max(0, Math.round(wallFrames));
    const prevIdx = frameIndices[i - 1];

    if (dFrames < 0.55) {
      frameIndices[i] = Math.max(prevIdx, wallIdx);
    } else if (dFrames <= 1.45) {
      const drift = Math.abs(wallFrames - (prevIdx + 1));
      frameIndices[i] = drift <= 8 ? prevIdx + 1 : Math.max(prevIdx, wallIdx);
    } else if (dFrames < 2.5) {
      frameIndices[i] = prevIdx + Math.round(dFrames);
    } else {
      frameIndices[i] = Math.max(prevIdx + 2, wallIdx);
    }
  }

  return frameIndices.map((idx) => startRaw + Math.round(idx * ticksPerFrame));
}

/**
 * Patches a fragmented MP4 buffer in-place to fix Chrome's `Mp4MuxerDelegate`
 * `trun` duration truncation, keyframe `moof`/`tfdt` PTS discontinuities, and
 * `VideoCaptureOracle` timestamp warping.
 *
 * Returns metadata describing what was patched; leaves `buf` unmodified if the
 * file is not a compatible fragmented MP4.
 */
export function patchFragmentedMp4TimestampsBuffer(
  buf: Buffer,
  targetFps: number
): PatchMp4TimestampsResult {
  const empty = (reason: string): PatchMp4TimestampsResult => ({
    patched: false,
    reason,
    timescale: 0,
    sampleCount: 0,
    fragmentCount: 0,
    modifiedDurations: 0,
    modifiedFragments: 0,
    modifiedTfraEntries: 0,
  });

  const topBoxes = readChildren(buf, 0, buf.length);
  const moov = topBoxes.find((b) => b.type === "moov");
  if (!moov) return empty("no-moov");

  const videoTrack = findVideoTrackInfo(buf, moov);
  if (!videoTrack) return empty("no-video-track");

  const { trackId: videoTrackId, timescale, mvhd } = videoTrack;
  const fragments: FragmentRecord[] = [];
  let totalSamples = 0;

  for (const box of topBoxes) {
    if (box.type !== "moof") continue;
    const frag = parseVideoFragment(buf, box, videoTrackId, totalSamples);
    if (!frag) return empty("unsupported-fragment-layout");
    fragments.push(frag);
    totalSamples += frag.samples.length;
  }

  if (fragments.length === 0 || totalSamples < 2) {
    return empty("insufficient-samples");
  }

  // Reconstruct raw PTS for every sample across all fragments
  const rawPts = new Array<number>(totalSamples);
  const flatSamples = new Array<SampleSlot>(totalSamples);
  let idx = 0;
  for (const frag of fragments) {
    let curPts = frag.tfdtBase;
    for (const sample of frag.samples) {
      rawPts[idx] = curPts;
      flatSamples[idx] = sample;
      curPts += sample.rawDur;
      idx++;
    }
  }

  const cleanPts = computeDejitteredPtsTicks(rawPts, timescale, targetFps);
  const safeFps = Math.max(1, Math.round(targetFps));
  const ticksPerFrame = timescale / safeFps;

  // Derive clean per-sample durations so every fragment's `trun` sums seamlessly
  // to the next fragment's `tfdt.baseMediaDecodeTime`.
  const cleanDurs = new Array<number>(totalSamples);
  for (let i = 0; i < totalSamples - 1; i++) {
    const dur = cleanPts[i + 1] - cleanPts[i];
    if (!Number.isFinite(dur) || dur < 0 || dur > UINT32_MAX) {
      return empty("duration-out-of-range");
    }
    cleanDurs[i] = dur;
  }
  const rawLastDur = flatSamples[totalSamples - 1].rawDur;
  const lastFrames = rawLastDur / ticksPerFrame;
  cleanDurs[totalSamples - 1] =
    lastFrames >= 0.55 && lastFrames <= 1.45
      ? Math.round(ticksPerFrame)
      : rawLastDur;

  // Validate tfdt values fit in their existing integer width before writing anything
  for (const frag of fragments) {
    const newBase = cleanPts[frag.firstSampleIndex];
    if (
      !Number.isFinite(newBase) ||
      newBase < 0 ||
      (frag.tfdtVersion === 0 && newBase > UINT32_MAX)
    ) {
      return empty("tfdt-out-of-range");
    }
  }

  let modifiedFragments = 0;
  let modifiedDurations = 0;
  const moofNewBaseByOffset = new Map<number, number>();

  for (const frag of fragments) {
    const newBase = cleanPts[frag.firstSampleIndex];
    moofNewBaseByOffset.set(frag.moofOffset, newBase);
    if (newBase !== frag.tfdtBase) {
      if (frag.tfdtVersion === 1) {
        buf.writeBigUInt64BE(BigInt(newBase), frag.tfdtOffset);
      } else {
        buf.writeUInt32BE(newBase, frag.tfdtOffset);
      }
      modifiedFragments++;
    }

    for (let j = 0; j < frag.samples.length; j++) {
      const sample = frag.samples[j];
      const newDur = cleanDurs[frag.firstSampleIndex + j];
      if (newDur !== sample.rawDur) {
        buf.writeUInt32BE(newDur, sample.durByteOffset);
        modifiedDurations++;
      }
    }
  }

  // Keep `mfra -> tfra` random-access timestamps synchronized with patched `tfdt`s
  let modifiedTfraEntries = 0;
  for (const box of topBoxes) {
    if (box.type !== "mfra") continue;
    const mfraChildren = readChildren(buf, box.offset + box.headerSize, box.end);
    for (const tfra of mfraChildren) {
      if (tfra.type !== "tfra") continue;
      const p = tfra.offset + tfra.headerSize;
      if (p + 16 > tfra.end) continue;
      const ver = buf[p];
      const trackId = buf.readUInt32BE(p + 4);
      if (trackId !== videoTrackId) continue;
      const lengths = buf.readUInt32BE(p + 8);
      const lenTraf = ((lengths >> 4) & 3) + 1;
      const lenTrun = ((lengths >> 2) & 3) + 1;
      const lenSample = (lengths & 3) + 1;
      const entryCount = buf.readUInt32BE(p + 12);
      const timeSize = ver === 1 ? 8 : 4;
      const entryStride = timeSize * 2 + lenTraf + lenTrun + lenSample;
      let cursor = p + 16;
      if (cursor + entryCount * entryStride > tfra.end) continue;

      for (let e = 0; e < entryCount; e++) {
        const timeOff = cursor;
        const moofOffPos = cursor + timeSize;
        const oldTime =
          ver === 1 ? Number(buf.readBigUInt64BE(timeOff)) : buf.readUInt32BE(timeOff);
        const moofOff =
          ver === 1
            ? Number(buf.readBigUInt64BE(moofOffPos))
            : buf.readUInt32BE(moofOffPos);
        const newTime = moofNewBaseByOffset.get(moofOff);
        if (newTime !== undefined && newTime !== oldTime) {
          if (ver === 1) {
            buf.writeBigUInt64BE(BigInt(newTime), timeOff);
          } else if (newTime <= UINT32_MAX) {
            buf.writeUInt32BE(newTime, timeOff);
          }
          modifiedTfraEntries++;
        }
        cursor += entryStride;
      }
    }
  }

  // Update `mvhd` movie duration if it was originally populated (non-zero)
  if (mvhd && mvhd.duration > 0 && mvhd.timescale > 0) {
    const totalCleanTicks =
      cleanPts[totalSamples - 1] + cleanDurs[totalSamples - 1] - cleanPts[0];
    const nextMvhdDur = Math.max(
      1,
      Math.round((totalCleanTicks / timescale) * mvhd.timescale)
    );
    if (nextMvhdDur !== mvhd.duration) {
      if (mvhd.version === 1) {
        buf.writeBigUInt64BE(BigInt(nextMvhdDur), mvhd.durationOffset);
      } else if (nextMvhdDur <= UINT32_MAX) {
        buf.writeUInt32BE(nextMvhdDur, mvhd.durationOffset);
      }
    }
  }

  return {
    patched: modifiedDurations > 0 || modifiedFragments > 0 || modifiedTfraEntries > 0,
    timescale,
    sampleCount: totalSamples,
    fragmentCount: fragments.length,
    modifiedDurations,
    modifiedFragments,
    modifiedTfraEntries,
  };
}

/**
 * Reads `mp4Path`, patches fragmented MP4 timestamps in-place if needed, and
 * writes back only when modifications occurred.
 */
export async function patchFragmentedMp4TimestampsFile(
  mp4Path: string,
  targetFps: number
): Promise<PatchMp4TimestampsResult> {
  const buf = await fsp.readFile(mp4Path);
  const res = patchFragmentedMp4TimestampsBuffer(buf, targetFps);
  if (res.patched) {
    await fsp.writeFile(mp4Path, buf);
  }
  return res;
}
