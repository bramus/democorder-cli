import { execFileSync, spawn } from "node:child_process";
import fsp from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import { sleep } from "./cdp.js";
import {
  createFfmpegProgressParser,
  type EncodeProgressInfo,
} from "./progress.js";

export type Av1Encoder = "libsvtav1" | "libaom-av1" | null;

export function makeEven(n: number): number {
  const rounded = Math.max(2, Math.round(n));
  return rounded % 2 === 0 ? rounded : rounded + 1;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 10) return `${kb.toFixed(1)} KB`;
  const roundedKb = Math.round(kb);
  if (roundedKb < 1024) return `${roundedKb} KB`;
  const mb = kb / 1024;
  return `${mb.toFixed(mb < 10 ? 2 : 1)} MB`;
}

export function findFfmpeg(explicitPath?: string | null): string {
  const candidates = [
    explicitPath,
    process.env.FFMPEG_BIN,
    "/opt/homebrew/bin/ffmpeg",
    "/usr/local/bin/ffmpeg",
    "ffmpeg",
  ].filter((c): c is string => Boolean(c));

  for (const candidate of candidates) {
    if (candidate.includes("\0")) continue;
    try {
      execFileSync(candidate, ["-version"], { stdio: "ignore", shell: false });
      return candidate;
    } catch {
      // Try next candidate
    }
  }

  throw new Error(
    "ffmpeg is required to encode recorded demo videos. Install ffmpeg or pass --ffmpeg <path>."
  );
}

export function detectAv1Encoder(ffmpegBin: string): Av1Encoder {
  try {
    const out = execFileSync(ffmpegBin, ["-hide_banner", "-encoders"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      shell: false,
    });
    if (/\blibsvtav1\b/.test(out)) return "libsvtav1";
    if (/\blibaom-av1\b/.test(out)) return "libaom-av1";
  } catch {
    // Ignore detection failures
  }
  return null;
}

async function runFfmpegEncode(opts: {
  ffmpegBin: string;
  ffmpegArgs: string[];
  totalFrames: number;
  codec: "h264" | "av1";
  label: string;
  errorLabel?: string;
  onProgress?: (info: EncodeProgressInfo) => void;
}): Promise<void> {
  const ffmpeg = spawn(opts.ffmpegBin, opts.ffmpegArgs, {
    stdio: ["ignore", "pipe", "pipe"],
    shell: false,
  });

  const totalFrames = Math.max(1, opts.totalFrames);
  let encodedFrames = 0;
  let speed: string | null = null;
  let finalizing = false;

  const emitProgress = () => {
    opts.onProgress?.({
      codec: opts.codec,
      encoderLabel: opts.label,
      pipedFrames: 0,
      encodedFrames,
      totalFrames,
      speed,
      finalizing,
    });
  };

  const progressParser = createFfmpegProgressParser(totalFrames, (update) => {
    encodedFrames = Math.max(encodedFrames, update.encodedFrames);
    if (update.speed !== null) {
      speed = update.speed;
    }
    if (update.finalizing) {
      finalizing = true;
    }
    emitProgress();
  });

  let ffmpegStderr = "";
  const ffmpegExitPromise = new Promise<{
    code: number | null;
    signal: NodeJS.Signals | null;
  }>((resolve, reject) => {
    ffmpeg.once("error", reject);
    ffmpeg.once("close", (code, signal) => {
      resolve({ code, signal });
    });
  });

  ffmpeg.stdout.on("data", (chunk: Buffer) => {
    progressParser.push(chunk.toString("utf8"));
  });
  ffmpeg.stderr.on("data", (chunk: Buffer) => {
    ffmpegStderr += chunk.toString();
  });

  emitProgress();

  const errLabel = opts.errorLabel ?? opts.label;
  try {
    const { code: ffmpegExit, signal: ffmpegSignal } = await ffmpegExitPromise;
    progressParser.flush();
    if (ffmpegExit !== 0) {
      const status = ffmpegSignal ? `signal ${ffmpegSignal}` : `exit ${ffmpegExit}`;
      throw new Error(`ffmpeg ${errLabel} encode failed (${status}):\n${ffmpegStderr}`);
    }
  } catch (err) {
    if (ffmpeg.exitCode === null) {
      try {
        ffmpeg.kill("SIGTERM");
      } catch {}
    }
    await Promise.race([ffmpegExitPromise.catch(() => {}), sleep(500)]);
    const msg = (err as Error).message;
    const stderrSuffix =
      ffmpegStderr && !msg.includes(ffmpegStderr) ? `\n${ffmpegStderr}` : "";
    throw new Error(`ffmpeg ${errLabel} encode failed: ${msg}${stderrSuffix}`);
  }
}

export interface ExtractFramesOptions {
  ffmpegBin: string;
  captureMp4Path: string;
  framesDir: string;
  fps: number;
  outputWidth: number;
  outputHeight: number;
  captureSpeed: number;
  totalFrames: number;
  onProgress?: (extractedFrames: number, totalFrames: number) => void;
}

/**
 * Builds the leading FFmpeg video filter prefix that converts Chrome's VFR
 * `Page.startScreenRecording` stream to lock-step CFR at `fps` without phase
 * aliasing or `VideoCaptureOracle` duplicate/dropped frames.
 *
 * Chrome captures on a slightly off-nominal VSync clock (~16.65 ms on 60 Hz
 * macOS displays) at an arbitrary start phase, and its `VideoCaptureOracle`
 * smooth-stretches consecutive frame timestamps (17.5–22 ms) without actually
 * dropping frames. Feeding raw VFR timestamps directly into `fps=${fps}` causes
 * packets near the 0.5-frame rounding cliff to alias into dropped frames or
 * inserted freeze frames.
 *
 * Normalization:
 * 1. `settb=1/(fps*1000)` rescales input PTS into an exact 1000-ticks-per-frame
 *    timebase regardless of input container timebase (avoiding int64 truncation).
 * 2. Stateful `setpts` snaps single-VSync deltas (`0.55..1.45` frames) to exact
 *    `+1` capture ticks while bounding drift (`<= 8` frames), preserves true
 *    1-frame drops (`1.45..2.5` frames), and re-anchors to wall-clock elapsed
 *    time on static idle holds (`>= 2.5` frames) so total duration stays exact.
 * 3. When `captureSpeed < 1`, scales the de-jittered timeline by `captureSpeed`
 *    with a +10-tick (+0.01 frame) nudge so exact 0.5× half-frame ticks never
 *    oscillate on `fps`'s 0.5 rounding boundary.
 */
export function buildCfrFilterPrefix(fps: number, captureSpeed: number): string {
  const safeFps = Math.max(1, Math.round(fps));
  const tbDen = safeFps * 1000;
  const stepTicks = 1000;
  const dExpr = `(PTS-PREV_INPTS)*TB*${safeFps}`;
  const wallFrames = `(PTS-STARTPTS)*TB*${safeFps}`;
  const wallTicks = `round(${wallFrames})*${stepTicks}`;
  const driftFrames = `abs(${wallFrames}-(PREV_OUTPTS/${stepTicks}+1))`;

  const dejitterExpr =
    `if(eq(N\\,0)\\,0\\,` +
    `if(lt(${dExpr}\\,0.55)\\,max(PREV_OUTPTS\\,${wallTicks})\\,` +
    `if(lte(${dExpr}\\,1.45)\\,if(lte(${driftFrames}\\,8)\\,PREV_OUTPTS+${stepTicks}\\,max(PREV_OUTPTS\\,${wallTicks}))\\,` +
    `if(lt(${dExpr}\\,2.5)\\,PREV_OUTPTS+round(${dExpr})*${stepTicks}\\,` +
    `max(PREV_OUTPTS+2*${stepTicks}\\,${wallTicks})))))`;

  if (captureSpeed > 0 && captureSpeed < 1) {
    return `settb=1/${tbDen},setpts='${dejitterExpr}',setpts=${captureSpeed}*PTS+10,fps=${safeFps},`;
  }
  return `settb=1/${tbDen},setpts='${dejitterExpr}',fps=${safeFps},`;
}

/**
 * Extracts CFR PNG frames from a captured MP4 into `framesDir` for `--keep-frames`.
 */
export async function extractFramesFromVideo(
  opts: ExtractFramesOptions
): Promise<number> {
  await fsp.mkdir(opts.framesDir, { recursive: true });
  const cfrPrefix = buildCfrFilterPrefix(opts.fps, opts.captureSpeed);
  const vf = `${cfrPrefix}scale=${opts.outputWidth}:${opts.outputHeight}:flags=lanczos`;
  const framePattern = path.join(opts.framesDir, "frame_%04d.png");

  const args = [
    "-y",
    "-v",
    "error",
    "-nostats",
    "-progress",
    "pipe:1",
    "-i",
    opts.captureMp4Path,
    "-fps_mode",
    "cfr",
    "-r",
    String(opts.fps),
    "-vf",
    vf,
    "-start_number",
    "0",
    framePattern,
  ];

  const ffmpeg = spawn(opts.ffmpegBin, args, {
    stdio: ["ignore", "pipe", "pipe"],
    shell: false,
  });

  const totalFrames = Math.max(1, opts.totalFrames);
  let extractedFrames = 0;
  let ffmpegStderr = "";

  const parser = createFfmpegProgressParser(totalFrames, (update) => {
    extractedFrames = Math.max(extractedFrames, update.encodedFrames);
    opts.onProgress?.(extractedFrames, totalFrames);
  });

  const exitPromise = new Promise<{
    code: number | null;
    signal: NodeJS.Signals | null;
  }>((resolve, reject) => {
    ffmpeg.once("error", reject);
    ffmpeg.once("close", (code, signal) => resolve({ code, signal }));
  });

  ffmpeg.stdout.on("data", (chunk: Buffer) => {
    parser.push(chunk.toString("utf8"));
  });
  ffmpeg.stderr.on("data", (chunk: Buffer) => {
    ffmpegStderr += chunk.toString();
  });

  const { code, signal } = await exitPromise;
  parser.flush();
  if (code !== 0) {
    const status = signal ? `signal ${signal}` : `exit ${code}`;
    throw new Error(`ffmpeg frame extraction failed (${status}):\n${ffmpegStderr}`);
  }

  const entries = await fsp.readdir(opts.framesDir);
  return entries.filter((name) => name.endsWith(".png")).length;
}

export interface EncodeStageCompleteInfo {
  label: string;
  outputPath: string;
  sizeBytes: number;
}

export interface EncodeMediaOptions {
  ffmpegBin: string;
  av1Encoder: Av1Encoder;
  encodeAv1: boolean;
  generatePoster: boolean;
  fps: number;
  outputWidth: number;
  outputHeight: number;
  captureMp4Path: string;
  captureSpeed: number;
  totalFrames: number;
  posterSourceBuf: Buffer | null;
  tmpDir: string;
  mp4Path: string;
  av1Path: string;
  posterPath: string;
  onStageStart?: (stage: "encodeH264" | "encodeAv1" | "poster", message: string) => void;
  onEncodeProgress?: (info: EncodeProgressInfo) => void;
  onStageComplete?: (
    stage: "encodeH264" | "encodeAv1" | "poster",
    info: EncodeStageCompleteInfo
  ) => void;
}

export interface SavePosterOptions {
  posterSourceBuf: Buffer;
  outputWidth: number;
  outputHeight: number;
  posterPath: string;
  onStageStart?: (stage: "poster", message: string) => void;
  onStageComplete?: (stage: "poster", info: EncodeStageCompleteInfo) => void;
}

/**
 * Resizes and encodes a PNG screenshot buffer into an `.avif` poster image via
 * `sharp` without requiring `ffmpeg`.
 */
export async function savePosterImage(opts: SavePosterOptions): Promise<number> {
  opts.onStageStart?.("poster", "Saving poster...");
  const avifBuf = await sharp(opts.posterSourceBuf)
    .resize(opts.outputWidth, opts.outputHeight, { kernel: sharp.kernel.lanczos3 })
    .avif({ quality: 45, effort: 8, chromaSubsampling: "4:2:0" })
    .toBuffer();
  await fsp.mkdir(path.dirname(opts.posterPath), { recursive: true });
  await fsp.writeFile(opts.posterPath, avifBuf);
  const posterSize = avifBuf.byteLength;
  opts.onStageComplete?.("poster", {
    label: "Saved poster",
    outputPath: opts.posterPath,
    sizeBytes: posterSize,
  });
  return posterSize;
}

export interface EncodeMediaResult {
  mp4Size: number;
  av1Size: number | null;
  posterSize: number | null;
}

export async function encodeMediaOutputs(
  opts: EncodeMediaOptions
): Promise<EncodeMediaResult> {
  const inputArgs = [
    "-y",
    "-v",
    "error",
    "-nostats",
    "-progress",
    "pipe:1",
    "-i",
    opts.captureMp4Path,
  ];
  const cfrArgs = ["-fps_mode", "cfr", "-r", String(opts.fps)];
  const cfrPrefix = buildCfrFilterPrefix(opts.fps, opts.captureSpeed);
  const srgbColorTags = [
    "-color_primaries",
    "bt709",
    "-color_trc",
    "iec61966-2-1",
    "-colorspace",
    "bt709",
    "-color_range",
    "tv",
  ];
  const h264Vf =
    `${cfrPrefix}scale=${opts.outputWidth}:${opts.outputHeight}:flags=lanczos:out_color_matrix=bt709:out_range=tv,` +
    "format=yuv420p," +
    "setparams=color_primaries=bt709:color_trc=iec61966-2-1:colorspace=bt709:range=tv";
  const av1Vf =
    `${cfrPrefix}scale=${opts.outputWidth}:${opts.outputHeight}:flags=lanczos:out_color_matrix=bt709:out_range=tv,` +
    "format=yuv420p10le," +
    "setparams=color_primaries=bt709:color_trc=iec61966-2-1:colorspace=bt709:range=tv";

  const tmpMp4Path = path.join(opts.tmpDir, "output.mp4");
  const ffmpegArgs = [
    ...inputArgs,
    ...cfrArgs,
    "-vf",
    h264Vf,
    "-c:v",
    "libx264",
    "-preset",
    "veryslow",
    "-crf",
    "28",
    "-tune",
    "animation",
    "-profile:v",
    "high",
    "-level:v",
    "5.1",
    "-x264-params",
    "ref=4:bframes=4",
    "-g",
    "300",
    ...srgbColorTags,
    "-movflags",
    "+faststart",
    "-an",
    tmpMp4Path,
  ];

  const totalFrames = Math.max(1, opts.totalFrames);
  opts.onStageStart?.("encodeH264", "Encoding H.264...");

  await runFfmpegEncode({
    ffmpegBin: opts.ffmpegBin,
    ffmpegArgs,
    totalFrames,
    codec: "h264",
    label: "H.264",
    onProgress: opts.onEncodeProgress,
  });

  await fsp.mkdir(path.dirname(opts.mp4Path), { recursive: true });
  await fsp.copyFile(tmpMp4Path, opts.mp4Path);
  const mp4Size = (await fsp.stat(opts.mp4Path)).size;
  opts.onStageComplete?.("encodeH264", {
    label: "Encoded H.264",
    outputPath: opts.mp4Path,
    sizeBytes: mp4Size,
  });

  let av1Size: number | null = null;
  if (opts.encodeAv1 && opts.av1Encoder) {
    opts.onStageStart?.("encodeAv1", "Encoding AV1...");
    const tmpAv1Path = path.join(opts.tmpDir, "output-av1.mp4");
    const av1Args =
      opts.av1Encoder === "libsvtav1"
        ? [
            ...inputArgs,
            ...cfrArgs,
            "-vf",
            av1Vf,
            "-c:v",
            "libsvtav1",
            "-preset",
            "4",
            "-crf",
            "50",
            "-svtav1-params",
            "scm=2:keyint=300:color-primaries=1:transfer-characteristics=13:matrix-coefficients=1:color-range=0",
            ...srgbColorTags,
            "-movflags",
            "+faststart",
            "-an",
            tmpAv1Path,
          ]
        : [
            ...inputArgs,
            ...cfrArgs,
            "-vf",
            av1Vf,
            "-c:v",
            "libaom-av1",
            "-crf",
            "50",
            "-cpu-used",
            "4",
            "-g",
            "300",
            "-aom-params",
            "tune-content=screen:enable-palette=1:enable-intrabc=1",
            ...srgbColorTags,
            "-movflags",
            "+faststart",
            "-an",
            tmpAv1Path,
          ];

    await runFfmpegEncode({
      ffmpegBin: opts.ffmpegBin,
      ffmpegArgs: av1Args,
      totalFrames,
      codec: "av1",
      label: "AV1",
      errorLabel: `AV1 (${opts.av1Encoder})`,
      onProgress: opts.onEncodeProgress,
    });
    await fsp.copyFile(tmpAv1Path, opts.av1Path);
    av1Size = (await fsp.stat(opts.av1Path)).size;
    opts.onStageComplete?.("encodeAv1", {
      label: "Encoded AV1",
      outputPath: opts.av1Path,
      sizeBytes: av1Size,
    });
  }

  let posterSize: number | null = null;
  if (opts.generatePoster && opts.posterSourceBuf) {
    posterSize = await savePosterImage({
      posterSourceBuf: opts.posterSourceBuf,
      outputWidth: opts.outputWidth,
      outputHeight: opts.outputHeight,
      posterPath: opts.posterPath,
      onStageStart: opts.onStageStart,
      onStageComplete: opts.onStageComplete,
    });
  }

  return { mp4Size, av1Size, posterSize };
}
