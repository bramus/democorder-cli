/**
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import { execFileSync, spawn } from "node:child_process";
import fsp from "node:fs/promises";
import path from "node:path";
import type { Writable } from "node:stream";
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
  if (kb < 1024) return `${kb.toFixed(1)} KB`;
  return `${(kb / 1024).toFixed(2)} MB`;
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

async function writeStreamChunk(stream: Writable, buf: Buffer): Promise<void> {
  if (stream.destroyed || stream.writableEnded) {
    throw new Error("Stream closed before chunk could be written");
  }

  await new Promise<void>((resolve, reject) => {
    let settled = false;
    const cleanup = () => {
      stream.off("drain", onDrain);
      stream.off("error", onError);
      stream.off("close", onClose);
    };
    const onDrain = () => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve();
    };
    const onError = (err: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    };
    const onClose = () => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error("Stream closed before draining"));
    };

    stream.once("error", onError);
    stream.once("close", onClose);

    let canContinue = false;
    try {
      canContinue = stream.write(buf);
    } catch (err) {
      onError(err as Error);
      return;
    }

    if (canContinue) {
      if (!settled) {
        settled = true;
        cleanup();
        resolve();
      }
    } else {
      stream.once("drain", onDrain);
    }
  });
}

async function encodePipedFramesToFfmpeg(opts: {
  ffmpegBin: string;
  ffmpegArgs: string[];
  frameSequence: Buffer[];
  codec: "h264" | "av1";
  label: string;
  onProgress?: (info: EncodeProgressInfo) => void;
}): Promise<void> {
  const ffmpeg = spawn(opts.ffmpegBin, opts.ffmpegArgs, {
    stdio: ["pipe", "pipe", "pipe"],
    shell: false,
  });

  const totalFrames = opts.frameSequence.length;
  let pipedFrames = 0;
  let encodedFrames = 0;
  let speed: string | null = null;
  let finalizing = false;

  const emitProgress = () => {
    opts.onProgress?.({
      codec: opts.codec,
      encoderLabel: opts.label,
      pipedFrames,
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
  let ffmpegSpawnError: Error | null = null;
  let ffmpegStdinError: Error | null = null;

  const ffmpegExitPromise = new Promise<{
    code: number | null;
    signal: NodeJS.Signals | null;
  }>((resolve, reject) => {
    ffmpeg.once("error", (err) => {
      ffmpegSpawnError = err;
      reject(err);
    });
    ffmpeg.once("close", (code, signal) => {
      resolve({ code, signal });
    });
  });
  ffmpegExitPromise.catch(() => {});

  ffmpeg.stdin.on("error", (err) => {
    ffmpegStdinError = err;
  });
  ffmpeg.stdout.on("data", (chunk: Buffer) => {
    progressParser.push(chunk.toString("utf8"));
  });
  ffmpeg.stderr.on("data", (chunk: Buffer) => {
    ffmpegStderr += chunk.toString();
  });

  emitProgress();

  try {
    const bufferReportStep = Math.max(1, Math.floor(totalFrames / 20));
    for (let k = 0; k < totalFrames; k++) {
      if (ffmpegSpawnError) throw ffmpegSpawnError;
      if (ffmpegStdinError) throw ffmpegStdinError;
      await writeStreamChunk(ffmpeg.stdin, opts.frameSequence[k]);
      pipedFrames = k + 1;
      if (
        encodedFrames === 0 &&
        (pipedFrames === 1 ||
          pipedFrames === totalFrames ||
          pipedFrames % bufferReportStep === 0)
      ) {
        emitProgress();
      }
    }

    ffmpeg.stdin.end();
    const { code: ffmpegExit, signal: ffmpegSignal } = await ffmpegExitPromise;
    progressParser.flush();
    if (ffmpegStdinError) {
      throw ffmpegStdinError;
    }
    if (ffmpegExit !== 0) {
      const status = ffmpegSignal ? `signal ${ffmpegSignal}` : `exit ${ffmpegExit}`;
      throw new Error(`ffmpeg ${opts.label} encode failed (${status}):\n${ffmpegStderr}`);
    }
  } catch (err) {
    if (!ffmpeg.stdin.destroyed) {
      ffmpeg.stdin.destroy();
    }
    if (ffmpeg.exitCode === null) {
      try {
        ffmpeg.kill("SIGTERM");
      } catch {}
    }
    await Promise.race([ffmpegExitPromise.catch(() => {}), sleep(500)]);
    const msg = (err as Error).message;
    const stderrSuffix =
      ffmpegStderr && !msg.includes(ffmpegStderr) ? `\n${ffmpegStderr}` : "";
    throw new Error(`ffmpeg ${opts.label} encode failed: ${msg}${stderrSuffix}`);
  }
}

export interface EncodeMediaOptions {
  ffmpegBin: string;
  av1Encoder: Av1Encoder;
  encodeAv1: boolean;
  generatePoster: boolean;
  fps: number;
  outputWidth: number;
  outputHeight: number;
  screencastFormat: "jpeg" | "png";
  frameSequence: Buffer[];
  posterSourceBuf: Buffer;
  tmpDir: string;
  mp4Path: string;
  av1Path: string;
  posterPath: string;
  onStageStart?: (stage: "encodeH264" | "encodeAv1" | "poster", message: string) => void;
  onEncodeProgress?: (info: EncodeProgressInfo) => void;
  onStageComplete?: (stage: "encodeH264" | "encodeAv1" | "poster", summary: string) => void;
}

export interface EncodeMediaResult {
  mp4Size: number;
  av1Size: number | null;
  posterSize: number | null;
}

export async function encodeMediaOutputs(
  opts: EncodeMediaOptions
): Promise<EncodeMediaResult> {
  const pipeInputArgs = [
    "-y",
    "-v",
    "error",
    "-nostats",
    "-progress",
    "pipe:1",
    "-f",
    "image2pipe",
    "-framerate",
    String(opts.fps),
    "-vcodec",
    opts.screencastFormat === "png" ? "png" : "mjpeg",
    "-i",
    "-",
  ];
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
    `scale=${opts.outputWidth}:${opts.outputHeight}:flags=lanczos:out_color_matrix=bt709:out_range=tv,` +
    "format=yuv420p," +
    "setparams=color_primaries=bt709:color_trc=iec61966-2-1:colorspace=bt709:range=tv";
  const av1Vf =
    `scale=${opts.outputWidth}:${opts.outputHeight}:flags=lanczos:out_color_matrix=bt709:out_range=tv,` +
    "format=yuv420p10le," +
    "setparams=color_primaries=bt709:color_trc=iec61966-2-1:colorspace=bt709:range=tv";

  const tmpMp4Path = path.join(opts.tmpDir, "output.mp4");
  const ffmpegArgs = [
    ...pipeInputArgs,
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

  const totalFrames = opts.frameSequence.length;
  opts.onStageStart?.("encodeH264", `Encoding H.264 (${totalFrames} frames)...`);

  await encodePipedFramesToFfmpeg({
    ffmpegBin: opts.ffmpegBin,
    ffmpegArgs,
    frameSequence: opts.frameSequence,
    codec: "h264",
    label: "H.264",
    onProgress: opts.onEncodeProgress,
  });

  await fsp.mkdir(path.dirname(opts.mp4Path), { recursive: true });
  await fsp.copyFile(tmpMp4Path, opts.mp4Path);
  const mp4Size = (await fsp.stat(opts.mp4Path)).size;
  opts.onStageComplete?.("encodeH264", `Encoded H.264 · ${formatBytes(mp4Size)}`);

  let av1Size: number | null = null;
  if (opts.encodeAv1 && opts.av1Encoder) {
    const av1Label = `AV1 (${opts.av1Encoder})`;
    opts.onStageStart?.("encodeAv1", `Encoding AV1 (${opts.av1Encoder}, ${totalFrames} frames)...`);
    const tmpAv1Path = path.join(opts.tmpDir, "output-av1.mp4");
    const av1Args =
      opts.av1Encoder === "libsvtav1"
        ? [
            ...pipeInputArgs,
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
            ...pipeInputArgs,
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

    await encodePipedFramesToFfmpeg({
      ffmpegBin: opts.ffmpegBin,
      ffmpegArgs: av1Args,
      frameSequence: opts.frameSequence,
      codec: "av1",
      label: av1Label,
      onProgress: opts.onEncodeProgress,
    });
    await fsp.copyFile(tmpAv1Path, opts.av1Path);
    av1Size = (await fsp.stat(opts.av1Path)).size;
    opts.onStageComplete?.("encodeAv1", `Encoded ${av1Label} · ${formatBytes(av1Size)}`);
  }

  let posterSize: number | null = null;
  if (opts.generatePoster && opts.posterSourceBuf) {
    opts.onStageStart?.("poster", "Generating AVIF poster...");
    const avifBuf = await sharp(opts.posterSourceBuf)
      .resize(opts.outputWidth, opts.outputHeight, { kernel: sharp.kernel.lanczos3 })
      .avif({ quality: 45, effort: 8, chromaSubsampling: "4:2:0" })
      .toBuffer();
    await fsp.writeFile(opts.posterPath, avifBuf);
    posterSize = avifBuf.byteLength;
    opts.onStageComplete?.("poster", `Generated AVIF poster · ${formatBytes(posterSize)}`);
  }

  return { mp4Size, av1Size, posterSize };
}
