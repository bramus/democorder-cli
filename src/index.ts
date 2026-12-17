#!/usr/bin/env node
/**
 * CLI video recorder for portable `recording.json` files.
 */

import fs from "node:fs";
import path from "node:path";
import {
  estimateTotalDurationMs,
  extractRecordingStemFromUrl,
  isRemoteRecordingUrl,
  isStepEnabled,
  validateRemoteRecordingUrl,
} from "../lib/index.js";
import { findChrome, type BrowserDisplayMode } from "./cdp.js";
import { detectAv1Encoder, findFfmpeg } from "./encode.js";
import {
  createPalette,
  formatDisplayPath,
  formatElapsed,
  formatEstimate,
  formatResolvedTarget,
  formatSourceLabel,
  ProgressManager,
  sanitizeTerminalText,
  shouldUseColor,
  type ColorPalette,
  type ProgressVerbosity,
} from "./progress.js";
import {
  buildPathsInDir,
  loadRecordingJsonFile,
  recordJob,
  resolveJobOutputPaths,
  type CaptureSpeedOption,
  type RecordJob,
} from "./recorder.js";

interface CliArgs {
  files: string[];
  out?: string;
  urlOverride?: string;
  baseUrl?: string;
  encodeAv1: boolean;
  rawAv1: boolean;
  browserMode: BrowserDisplayMode;
  generatePoster: boolean;
  dryRun: boolean;
  keepFrames: boolean;
  captureSpeed: CaptureSpeedOption;
  chromePath?: string;
  ffmpegPath?: string;
  concurrency: number;
  verbosity: ProgressVerbosity;
}

function readCliVersion(): string {
  for (const relPath of ["../package.json", "../../package.json"]) {
    try {
      const pkgUrl = new URL(relPath, import.meta.url);
      const parsed = JSON.parse(fs.readFileSync(pkgUrl, "utf8")) as {
        version?: string;
      };
      if (typeof parsed.version === "string" && parsed.version.trim()) {
        return parsed.version.trim();
      }
    } catch {
      // Try next candidate
    }
  }
  return "0.0.0";
}

const CLI_VERSION = readCliVersion();

function printBanner(palette: ColorPalette): void {
  console.log(`\n🌸 The Democorder ${palette.dim(`v${CLI_VERSION}`)}`);
}

function printUsage(): void {
  console.log(`🌸 The Democorder v${CLI_VERSION}

Usage: democorder [options] <recording.json | url> [more ...]

Records scripted, real-time 1x demo videos from portable recording.json files
or remote http(s):// JSON URLs (such as The Democorder Studio direct URLs).
Reads the target "url" field stored in each JSON file (auto-converting
CodePen 2.0 URLs to *.codepen.dev), runs the scripted interactions in headless
Chrome 153+ via native CDP Page.startScreenRecording, and outputs H.264 .mp4,
optional AV1 -av1.mp4, and an .avif poster image.

Options:
  -o, --out <path>       Output .mp4 file path (single JSON) or output directory
                         (multiple JSONs, or path ending in /). Defaults to
                         <dir-of-json>/<basename>.mp4 for local files, or
                         ./<basename>.mp4 in the current directory for URLs.
  -u, --url <url>        Override the "url" field in recording.json
  --base-url <origin>    Base origin for relative URLs (e.g. http://127.0.0.1:3000)
  --no-av1               Skip generating companion -av1.mp4 video
  --raw-av1              Save Chrome's native VFR AV1 MP4 directly to the output
                         path without ffmpeg (skips H.264 re-encode)
  --no-poster            Skip generating companion .avif poster image
  --headful              Force a visible Chrome window (auto-enabled above 60 fps
                         on GUI desktops for >60 Hz display VSync)
  --headless             Force --headless=new even above 60 fps
  --dry-run              Validate JSON source(s) and resolved URLs without recording
  --keep-frames          Extract CFR PNG frames next to output video (debug)
  --capture-speed <n|auto>
                         Record at reduced speed (0.1–1) and speed back up to 1x
                         during encode (default: 1 / real-time)
  --chrome <path>        Path to Chrome 153+ binary (defaults to CHROME_BIN or auto-detect)
  --ffmpeg <path>        Path to ffmpeg binary (defaults to FFMPEG_BIN or auto-detect)
  --concurrency <n>      Parallel recordings for multiple files (1–8, default: 1)
  --verbose              Log each individual step and detailed progress milestones
  -q, --quiet            Suppress progress output; show only final results and errors
  -h, --help             Show this help message`);
}

function parseCliArgs(argv: string[]): CliArgs {
  const args: CliArgs = {
    files: [],
    encodeAv1: true,
    rawAv1: false,
    browserMode: "auto",
    generatePoster: true,
    dryRun: false,
    keepFrames: false,
    captureSpeed: "auto",
    concurrency: 1,
    verbosity: "normal",
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--") continue;
    if (arg === "-h" || arg === "--help") {
      printUsage();
      process.exit(0);
    } else if (arg === "-o" || arg === "--out") {
      args.out = argv[++i];
      if (!args.out) throw new Error(`Missing path after ${arg}.`);
    } else if (arg.startsWith("--out=")) {
      args.out = arg.slice("--out=".length);
    } else if (arg === "-u" || arg === "--url") {
      args.urlOverride = argv[++i];
      if (!args.urlOverride) throw new Error(`Missing URL after ${arg}.`);
    } else if (arg.startsWith("--url=")) {
      args.urlOverride = arg.slice("--url=".length);
    } else if (arg === "--base-url") {
      args.baseUrl = argv[++i];
      if (!args.baseUrl) throw new Error("Missing origin after --base-url.");
    } else if (arg.startsWith("--base-url=")) {
      args.baseUrl = arg.slice("--base-url=".length);
    } else if (arg === "--no-av1") {
      args.encodeAv1 = false;
    } else if (arg === "--av1") {
      args.encodeAv1 = true;
    } else if (arg === "--raw-av1") {
      args.rawAv1 = true;
    } else if (arg === "--headful") {
      args.browserMode = "headful";
    } else if (arg === "--headless") {
      args.browserMode = "headless";
    } else if (arg === "--no-poster") {
      args.generatePoster = false;
    } else if (arg === "--dry-run") {
      args.dryRun = true;
    } else if (arg === "--keep-frames") {
      args.keepFrames = true;
    } else if (arg === "--capture-speed") {
      const raw = (argv[++i] ?? "").trim().toLowerCase();
      if (raw === "auto") {
        args.captureSpeed = "auto";
      } else {
        const val = Number.parseFloat(raw);
        if (!Number.isFinite(val) || val < 0.1 || val > 1) {
          throw new Error(
            'Invalid --capture-speed value: expected "auto" or a number between 0.1 and 1 (e.g. 0.5).'
          );
        }
        args.captureSpeed = val;
      }
    } else if (arg.startsWith("--capture-speed=")) {
      const raw = arg.slice("--capture-speed=".length).trim().toLowerCase();
      if (raw === "auto") {
        args.captureSpeed = "auto";
      } else {
        const val = Number.parseFloat(raw);
        if (!Number.isFinite(val) || val < 0.1 || val > 1) {
          throw new Error(
            'Invalid --capture-speed value: expected "auto" or a number between 0.1 and 1 (e.g. 0.5).'
          );
        }
        args.captureSpeed = val;
      }
    } else if (arg === "--chrome") {
      args.chromePath = argv[++i];
      if (!args.chromePath) throw new Error("Missing path after --chrome.");
    } else if (arg.startsWith("--chrome=")) {
      args.chromePath = arg.slice("--chrome=".length);
    } else if (arg === "--ffmpeg") {
      args.ffmpegPath = argv[++i];
      if (!args.ffmpegPath) throw new Error("Missing path after --ffmpeg.");
    } else if (arg.startsWith("--ffmpeg=")) {
      args.ffmpegPath = arg.slice("--ffmpeg=".length);
    } else if (arg === "--concurrency") {
      const val = Number.parseInt(argv[++i] ?? "", 10);
      if (!Number.isInteger(val) || val < 1 || val > 8) {
        throw new Error("Invalid --concurrency value: expected integer 1–8.");
      }
      args.concurrency = val;
    } else if (arg.startsWith("--concurrency=")) {
      const val = Number.parseInt(arg.slice("--concurrency=".length), 10);
      if (!Number.isInteger(val) || val < 1 || val > 8) {
        throw new Error("Invalid --concurrency value: expected integer 1–8.");
      }
      args.concurrency = val;
    } else if (arg === "--verbose") {
      args.verbosity = "verbose";
    } else if (arg === "-q" || arg === "--quiet") {
      args.verbosity = "quiet";
    } else if (arg.startsWith("-")) {
      throw new Error(`Unknown option: ${arg}`);
    } else {
      args.files.push(arg);
    }
  }

  if (args.rawAv1 && args.keepFrames) {
    throw new Error(
      "--raw-av1 cannot be combined with --keep-frames (frame extraction requires ffmpeg)."
    );
  }
  if (args.rawAv1 && typeof args.captureSpeed === "number" && args.captureSpeed < 1) {
    throw new Error(
      "--raw-av1 cannot be combined with --capture-speed < 1 (speed scaling requires ffmpeg)."
    );
  }

  return args;
}

function buildJobs(args: CliArgs): RecordJob[] {
  if (args.files.length === 0) {
    printUsage();
    process.exit(1);
  }

  const outIsDirectory =
    Boolean(args.out) &&
    (args.files.length > 1 ||
      args.out!.endsWith(path.sep) ||
      args.out!.endsWith("/") ||
      (fs.existsSync(args.out!) && fs.statSync(args.out!).isDirectory()));

  if (args.out && args.out.includes("\0")) {
    throw new Error("Output path contains invalid characters.");
  }

  return args.files.map((rawFile) => {
    if (rawFile.includes("\0")) {
      throw new Error("Input path contains invalid characters.");
    }

    if (isRemoteRecordingUrl(rawFile)) {
      const validated = validateRemoteRecordingUrl(rawFile);
      const urlStem = extractRecordingStemFromUrl(validated.href);
      const stem = urlStem ?? "recording";
      const explicitSingleOut = Boolean(args.out) && !outIsDirectory;

      let outPaths: { mp4Path: string; av1Path: string; posterPath: string };
      if (explicitSingleOut) {
        const resolvedOut = path.resolve(args.out!);
        const mp4Path = resolvedOut.toLowerCase().endsWith(".mp4")
          ? resolvedOut
          : `${resolvedOut}.mp4`;
        const parsedOut = path.parse(mp4Path);
        outPaths = {
          mp4Path,
          av1Path: path.join(parsedOut.dir, `${parsedOut.name}-av1.mp4`),
          posterPath: path.join(parsedOut.dir, `${parsedOut.name}.avif`),
        };
      } else {
        const targetDir = args.out ? path.resolve(args.out) : process.cwd();
        outPaths = buildPathsInDir(targetDir, stem);
      }

      return {
        jsonPath: validated.href,
        isRemoteUrl: true,
        deriveStemFromConfig: !urlStem && !explicitSingleOut,
        mp4Path: outPaths.mp4Path,
        av1Path: outPaths.av1Path,
        posterPath: outPaths.posterPath,
        label: formatSourceLabel(validated.href, true),
      };
    }

    const jsonPath = path.resolve(rawFile);
    if (!fs.existsSync(jsonPath) || !fs.statSync(jsonPath).isFile()) {
      throw new Error(`Recording config file not found: "${rawFile}".`);
    }

    const parsedJson = path.parse(jsonPath);
    const stem = parsedJson.name.replace(/\.recording$/i, "") || "recording";

    let mp4Path: string;
    if (args.out) {
      if (outIsDirectory) {
        mp4Path = buildPathsInDir(args.out, stem).mp4Path;
      } else {
        const resolvedOut = path.resolve(args.out);
        mp4Path = resolvedOut.toLowerCase().endsWith(".mp4")
          ? resolvedOut
          : `${resolvedOut}.mp4`;
      }
    } else {
      mp4Path = path.join(parsedJson.dir, `${stem}.mp4`);
    }

    const parsedOut = path.parse(mp4Path);
    const av1Path = path.join(parsedOut.dir, `${parsedOut.name}-av1.mp4`);
    const posterPath = path.join(parsedOut.dir, `${parsedOut.name}.avif`);
    const label = formatSourceLabel(jsonPath, false);

    return { jsonPath, isRemoteUrl: false, mp4Path, av1Path, posterPath, label };
  });
}

async function main(): Promise<void> {
  const args = parseCliArgs(process.argv.slice(2));
  const jobs = buildJobs(args);

  const palette = createPalette(shouldUseColor(process.stdout));

  if (args.verbosity !== "quiet") {
    printBanner(palette);
  }

  if (args.dryRun) {
    if (args.verbosity !== "quiet") {
      console.log(palette.dim(`Validating ${jobs.length} recording source(s)...`));
    }
    for (const job of jobs) {
      const { config, resolvedUrl, urlKind, urlNote, sourceUrl } =
        await loadRecordingJsonFile(job.jsonPath, {
          urlOverride: args.urlOverride,
          baseUrl: args.baseUrl,
        });
      const outPaths = resolveJobOutputPaths(job, config);
      const displayLabel =
        job.isRemoteUrl && sourceUrl
          ? formatSourceLabel(sourceUrl, true)
          : job.label;
      const enabledStepsCount = config.steps.filter((s) => isStepEnabled(s)).length;
      const estMs = estimateTotalDurationMs(config);
      const estSuffix = estMs > 0 ? `, ~${formatEstimate(estMs)}` : "";
      const stepWord =
        enabledStepsCount === 1 && config.steps.length === 1 ? "step" : "steps";
      const stepCountLabel =
        enabledStepsCount === config.steps.length
          ? `${config.steps.length} ${stepWord}${estSuffix}`
          : `${enabledStepsCount}/${config.steps.length} ${stepWord}${estSuffix}`;
      const target = formatResolvedTarget(resolvedUrl, urlKind);
      const displayOut = sanitizeTerminalText(formatDisplayPath(outPaths.mp4Path));
      console.log(
        `${palette.green("✔")} ${palette.cyan(sanitizeTerminalText(displayLabel))} ${palette.dim(`(${stepCountLabel})`)} ${palette.dim("→")} ${sanitizeTerminalText(target.display)} ${palette.dim("→")} ${palette.cyan(displayOut)}`
      );
      if (args.verbosity === "verbose" && urlNote) {
        console.log(`  ${palette.dim(`· ${sanitizeTerminalText(urlNote)}`)}`);
      }
    }
    if (args.verbosity !== "quiet") {
      console.log(`\n${palette.done("All recording sources are valid.")}`);
    }
    process.exit(0);
  }

  const chromeBin = findChrome(args.chromePath);
  const ffmpegBin = args.rawAv1 ? null : findFfmpeg(args.ffmpegPath);
  const av1Encoder =
    !args.rawAv1 && args.encodeAv1 && ffmpegBin ? detectAv1Encoder(ffmpegBin) : null;
  const workerCount = Math.min(args.concurrency, jobs.length);

  if (args.verbosity === "verbose") {
    console.log(`  ${palette.dim(`· Chrome: ${sanitizeTerminalText(chromeBin)}`)}`);
    if (args.rawAv1) {
      console.log(`  ${palette.dim("· ffmpeg: skipped (--raw-av1)")}`);
    } else if (ffmpegBin) {
      const av1Info = !args.encodeAv1
        ? ""
        : av1Encoder
          ? ` (AV1: ${av1Encoder})`
          : " (AV1: unavailable)";
      console.log(`  ${palette.dim(`· ffmpeg: ${sanitizeTerminalText(ffmpegBin)}${av1Info}`)}`);
    }
  } else if (args.verbosity !== "quiet" && !args.rawAv1 && args.encodeAv1 && !av1Encoder) {
    console.log(
      palette.dim("Note: AV1 encoder unavailable in ffmpeg; skipping -av1.mp4.")
    );
  }

  const batchStartMs = performance.now();
  const progressManager = new ProgressManager({
    totalJobs: jobs.length,
    workerCount,
    verbosity: args.verbosity,
  });

  let cursorIdx = 0;
  const failures: Array<{ label: string; error: string }> = [];

  const runWorker = async () => {
    while (cursorIdx < jobs.length) {
      const idx = cursorIdx++;
      const job = jobs[idx];
      const jobProgress = progressManager.createJobReporter(idx + 1, job.label);
      try {
        await recordJob(job, {
          chromeBin,
          ffmpegBin,
          av1Encoder,
          encodeAv1: !args.rawAv1 && args.encodeAv1 && Boolean(av1Encoder),
          rawAv1: args.rawAv1,
          browserMode: args.browserMode,
          generatePoster: args.generatePoster,
          keepFrames: args.keepFrames,
          captureSpeed: args.captureSpeed,
          urlOverride: args.urlOverride,
          baseUrl: args.baseUrl,
          progress: jobProgress,
        });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        jobProgress.onFail(message);
        failures.push({ label: job.label, error: message });
      }
    }
  };

  try {
    await Promise.all(Array.from({ length: workerCount }, () => runWorker()));
  } finally {
    progressManager.dispose();
  }

  if (jobs.length > 1) {
    const elapsed = formatElapsed(performance.now() - batchStartMs);
    const succeeded = jobs.length - failures.length;
    if (failures.length === 0) {
      if (args.verbosity !== "quiet") {
        console.log(
          `\n${palette.done(`Done in ${elapsed}`)} ${palette.dim(`(${succeeded}/${jobs.length} recordings)`)}`
        );
      }
    } else {
      console.log(
        `\n${palette.red(`Finished: ${succeeded}/${jobs.length} recording(s) succeeded`)} ${palette.dim(`in ${elapsed}.`)}`
      );
    }
  }
  if (failures.length > 0) {
    process.exit(1);
  }
  process.exit(0);
}

main().catch((err) => {
  console.error(`Error: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
