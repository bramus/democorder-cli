/**
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 *
 * Zero-dependency terminal progress reporting for democorder-cli.
 * Supports animated TTY progress (single-job phase breakdown and multi-worker
 * live status lines) as well as clean plain-text milestones for non-TTY/CI.
 */

import {
  ACTION_CATALOG,
  canonicalizeAction,
  formatDuration,
  summarizeStep,
  type RecordingStep,
} from "democorder-lib";

export type ProgressPhase =
  | "load"
  | "launch"
  | "prepare"
  | "record"
  | "saveFrames"
  | "encodeH264"
  | "encodeAv1"
  | "poster";

export type ProgressVerbosity = "quiet" | "normal" | "verbose";

export interface JobReadyInfo {
  label: string;
  name?: string;
  resolvedUrl: string;
  urlNote?: string;
  viewportWidth: number;
  viewportHeight: number;
  outputWidth: number;
  outputHeight: number;
  fps: number;
  dpr: number;
  enabledStepsCount: number;
  totalStepsCount: number;
  estimatedDurationMs: number;
  outPath: string;
}

export interface StepProgressInfo {
  index: number; // 1-based among enabled steps
  total: number;
  action: string;
  actionLabel: string;
  summary: string;
  estimatedMs: number;
  completedEstimatedMs: number;
  totalEstimatedMs: number;
  recordingElapsedMs: number;
  rawFrames: number;
}

export interface EncodeProgressInfo {
  codec: "h264" | "av1";
  encoderLabel: string;
  pipedFrames: number;
  encodedFrames: number;
  totalFrames: number;
  speed: string | null;
  finalizing: boolean;
}

export interface JobProgressReporter {
  onStart(detail: string): void;
  onLoadUpdate(detail: string): void;
  onJobReady(info: JobReadyInfo): void;
  startPhase(phase: ProgressPhase, message: string): void;
  updatePhase(
    phase: ProgressPhase,
    message: string,
    options?: { progress?: number | null }
  ): void;
  completePhase(phase: ProgressPhase, summary: string): void;
  failPhase(detail?: string): void;
  onStepStart(step: StepProgressInfo): void;
  onRecordingTick(recordingElapsedMs: number, rawFrames: number): void;
  onStepEnd(step: StepProgressInfo, actualDurationMs: number): void;
  onEncodeProgress(info: EncodeProgressInfo): void;
  onInfo(detail: string): void;
  onComplete(summary: string, totalElapsedMs: number): void;
  onFail(errorMessage: string): void;
}

export interface OutputStreamLike {
  isTTY?: boolean;
  columns?: number;
  write(chunk: string): unknown;
}

export interface ProgressManagerOptions {
  totalJobs: number;
  workerCount: number;
  verbosity?: ProgressVerbosity;
  stdout?: OutputStreamLike;
  stderr?: OutputStreamLike;
  isTTY?: boolean;
  useColor?: boolean;
  columns?: number;
  tickIntervalMs?: number;
  now?: () => number;
}

const SPINNER_FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"] as const;

// Matches CSI sequences (\x1b[...letter) and OSC sequences (\x1b]...BEL/ST)
const ANSI_ESCAPE_RE = /\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)|[@-Z\\-_])/g;
// Matches C0 controls (except space) and C1 controls
const CONTROL_CHARS_RE = /[\x00-\x1f\x7f-\x9f]+/g;

/**
 * Strips ANSI escape sequences and control characters from untrusted text
 * (e.g. selectors, expressions, names, or URLs from remote recording.json
 * files) so they cannot inject terminal escape commands or corrupt live lines.
 */
export function sanitizeTerminalText(text: string): string {
  return text
    .replace(ANSI_ESCAPE_RE, "")
    .replace(CONTROL_CHARS_RE, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Formats an elapsed duration in milliseconds for concise CLI progress output.
 */
export function formatElapsed(ms: number): string {
  const safeMs = Number.isFinite(ms) ? Math.max(0, ms) : 0;
  const tenths = Math.round(safeMs / 100);
  if (tenths < 600) {
    return `${(tenths / 10).toFixed(1)}s`;
  }
  const totalSec = Math.floor(tenths / 10);
  const mins = Math.floor(totalSec / 60);
  const remSec = totalSec % 60;
  if (mins < 60) {
    return `${mins}m ${String(remSec).padStart(2, "0")}s`;
  }
  const hrs = Math.floor(mins / 60);
  const remMins = mins % 60;
  return `${hrs}h ${String(remMins).padStart(2, "0")}m`;
}

/**
 * Formats a recording step into a concise, sanitized human-readable description
 * matching Studio's ACTION_CATALOG and summarizeStep().
 */
export function formatStepDescription(step: RecordingStep): {
  action: string;
  actionLabel: string;
  summary: string;
  display: string;
} {
  const action = canonicalizeAction(step.action);
  const meta = ACTION_CATALOG[action];
  const actionLabel = meta?.shortLabel ?? action;
  const rawSummary = summarizeStep(step);
  const summary = sanitizeTerminalText(rawSummary);

  let display: string;
  if (action === "poster") {
    display = "Capture poster";
  } else if (action === "blur") {
    display = "Blur active element";
  } else if (summary) {
    display = `${actionLabel} ${summary}`;
  } else {
    display = actionLabel;
  }

  return { action, actionLabel, summary, display };
}

/**
 * Renders an ASCII/Unicode progress bar of the requested width.
 */
export function renderProgressBar(
  ratio: number,
  width = 16,
  style?: { filled: (s: string) => string; empty: (s: string) => string }
): string {
  const clamped = Number.isFinite(ratio) ? Math.max(0, Math.min(1, ratio)) : 0;
  const filledCount = Math.round(clamped * width);
  const emptyCount = Math.max(0, width - filledCount);
  const filledStr = "█".repeat(filledCount);
  const emptyStr = "░".repeat(emptyCount);
  if (style) {
    return `[${style.filled(filledStr)}${style.empty(emptyStr)}]`;
  }
  return `[${filledStr}${emptyStr}]`;
}

/**
 * Truncates a string that may contain ANSI SGR sequences to at most
 * `maxVisibleChars` visible characters, preserving and cleanly resetting ANSI
 * codes so single-line TTY updates never wrap.
 */
export function truncateAnsiLine(line: string, maxVisibleChars: number): string {
  if (maxVisibleChars <= 0) return "";
  const plainLen = line.replace(ANSI_ESCAPE_RE, "").length;
  if (plainLen <= maxVisibleChars) return line;

  const limit = Math.max(1, maxVisibleChars - 1);
  let visible = 0;
  let out = "";
  let i = 0;
  let hadAnsi = false;

  while (i < line.length && visible < limit) {
    if (line[i] === "\x1b") {
      ANSI_ESCAPE_RE.lastIndex = i;
      const match = ANSI_ESCAPE_RE.exec(line);
      if (match && match.index === i) {
        out += match[0];
        hadAnsi = true;
        i += match[0].length;
        continue;
      }
    }
    const cp = line.codePointAt(i);
    const charLen = cp !== undefined && cp > 0xffff ? 2 : 1;
    out += line.slice(i, i + charLen);
    visible++;
    i += charLen;
  }

  return hadAnsi ? `${out}\x1b[0m…` : `${out}…`;
}

export interface ParsedFfmpegProgress {
  encodedFrames: number;
  speed: string | null;
  finalizing: boolean;
}

/**
 * Incremental parser for `ffmpeg -progress pipe:1` key=value blocks.
 * Emits structured updates whenever a `progress=continue` or `progress=end`
 * sentinel line arrives.
 */
export function createFfmpegProgressParser(
  totalFrames: number,
  onBlock: (update: ParsedFfmpegProgress) => void
): { push(chunk: string): void; flush(): void } {
  let buffer = "";
  let currentFrames = 0;
  let currentSpeed: string | null = null;
  let hasData = false;

  const processLine = (rawLine: string) => {
    const line = rawLine.trim();
    if (!line) return;
    const eqIdx = line.indexOf("=");
    if (eqIdx === -1) return;
    const key = line.slice(0, eqIdx).trim();
    const val = line.slice(eqIdx + 1).trim();

    if (key === "frame") {
      const parsed = Number.parseInt(val, 10);
      if (Number.isFinite(parsed) && parsed >= 0) {
        currentFrames =
          totalFrames > 0 ? Math.min(totalFrames, parsed) : parsed;
        hasData = true;
      }
    } else if (key === "speed") {
      if (/^\d+(?:\.\d+)?x$/i.test(val)) {
        currentSpeed = val.toLowerCase();
      } else {
        currentSpeed = null;
      }
    } else if (key === "progress") {
      const isEnd = val === "end";
      if (hasData || isEnd) {
        onBlock({
          encodedFrames: isEnd && totalFrames > 0 ? Math.max(currentFrames, totalFrames) : currentFrames,
          speed: currentSpeed,
          finalizing: isEnd,
        });
      }
    }
  };

  return {
    push(chunk: string) {
      buffer += chunk;
      let nl = buffer.indexOf("\n");
      while (nl !== -1) {
        const line = buffer.slice(0, nl);
        buffer = buffer.slice(nl + 1);
        processLine(line);
        nl = buffer.indexOf("\n");
      }
    },
    flush() {
      if (buffer.trim()) {
        processLine(buffer);
        buffer = "";
      }
    },
  };
}

interface ColorPalette {
  cyan: (s: string) => string;
  green: (s: string) => string;
  red: (s: string) => string;
  dim: (s: string) => string;
  bold: (s: string) => string;
}

function createPalette(enabled: boolean): ColorPalette {
  if (!enabled) {
    const id = (s: string) => s;
    return { cyan: id, green: id, red: id, dim: id, bold: id };
  }
  return {
    cyan: (s) => `\x1b[36m${s}\x1b[0m`,
    green: (s) => `\x1b[32m${s}\x1b[0m`,
    red: (s) => `\x1b[31m${s}\x1b[0m`,
    dim: (s) => `\x1b[2m${s}\x1b[0m`,
    bold: (s) => `\x1b[1m${s}\x1b[0m`,
  };
}

function computeRecordingRatio(
  step: StepProgressInfo | null,
  recordingElapsedMs: number,
  stepStartedAtMs: number,
  nowMs: number
): number | null {
  if (!step || step.total <= 0) return null;
  if (step.totalEstimatedMs > 0) {
    const stepElapsed = Math.max(0, nowMs - stepStartedAtMs);
    const stepEst = Math.max(50, step.estimatedMs);
    const inStepProgress = Math.min(0.95, stepElapsed / stepEst) * step.estimatedMs;
    const approx = (step.completedEstimatedMs + inStepProgress) / step.totalEstimatedMs;
    return Math.max(0, Math.min(0.99, approx));
  }
  if (recordingElapsedMs > 0) {
    return Math.max(0, Math.min(0.99, (step.index - 0.5) / step.total));
  }
  return Math.max(0, Math.min(0.99, (step.index - 1) / step.total));
}

function formatEncodeDetail(
  info: EncodeProgressInfo,
  palette: ColorPalette,
  barWidth: number
): string {
  const { encoderLabel, pipedFrames, encodedFrames, totalFrames, speed, finalizing } = info;
  const safeTotal = Math.max(1, totalFrames);

  if (finalizing) {
    const bar = renderProgressBar(1, barWidth, {
      filled: palette.cyan,
      empty: palette.dim,
    });
    return `Encoding ${encoderLabel} ${bar} 100% ${palette.dim("(finalizing)")}`;
  }

  if (encodedFrames > 0) {
    const ratio = Math.min(0.99, encodedFrames / safeTotal);
    const pct = Math.min(99, Math.round(ratio * 100));
    const bar = renderProgressBar(ratio, barWidth, {
      filled: palette.cyan,
      empty: palette.dim,
    });
    const speedStr = speed ? ` · ${speed}` : "";
    return `Encoding ${encoderLabel} ${bar} ${pct}% ${palette.dim(`(${encodedFrames}/${safeTotal}f${speedStr})`)}`;
  }

  const bar = renderProgressBar(0, barWidth, {
    filled: palette.cyan,
    empty: palette.dim,
  });
  const bufStr =
    pipedFrames >= safeTotal
      ? `analyzing ${safeTotal}f`
      : pipedFrames > 0
        ? `buffering ${pipedFrames}/${safeTotal}f`
        : "starting";
  return `Encoding ${encoderLabel} ${bar} 0% ${palette.dim(`(${bufStr})`)}`;
}

interface ActiveSlotState {
  jobIndex: number; // 1-based
  label: string;
  phase: ProgressPhase | null;
  phaseStartedAt: number;
  message: string;
  progress: number | null;
  step: StepProgressInfo | null;
  stepStartedAt: number;
  recordingStartedAt: number | null;
  recordingElapsedMs: number;
  rawFrames: number;
  encodeInfo: EncodeProgressInfo | null;
  lastStepDisplay: string | null;
}

/**
 * Coordinates progress rendering across single or multiple concurrent recording
 * jobs. Handles TTY live updates (single-line or multi-line dashboard) and
 * clean plain-text milestones for non-TTY/CI environments.
 */
export class ProgressManager {
  private readonly totalJobs: number;
  private readonly workerCount: number;
  private readonly verbosity: ProgressVerbosity;
  private readonly stdout: OutputStreamLike;
  private readonly stderr: OutputStreamLike;
  private readonly isTTY: boolean;
  private readonly palette: ColorPalette;
  private readonly fixedColumns?: number;
  private readonly tickIntervalMs: number;
  private readonly now: () => number;

  private readonly multiLiveMode: boolean;
  private readonly singleLiveMode: boolean;

  private readonly activeSlots = new Map<number, ActiveSlotState>();
  private renderedLiveLines = 0;
  private spinnerIdx = 0;
  private timer: ReturnType<typeof setInterval> | null = null;
  private sigintHandler: (() => void) | null = null;
  private disposed = false;

  constructor(opts: ProgressManagerOptions) {
    this.totalJobs = Math.max(1, opts.totalJobs);
    this.workerCount = Math.max(1, opts.workerCount);
    this.verbosity = opts.verbosity ?? "normal";
    this.stdout = opts.stdout ?? process.stdout;
    this.stderr = opts.stderr ?? process.stderr;

    const termDumb = process.env.TERM === "dumb";
    const detectedTTY =
      opts.isTTY !== undefined ? opts.isTTY : Boolean(this.stdout.isTTY) && !termDumb;
    this.isTTY = detectedTTY;

    const noColor = "NO_COLOR" in process.env;
    const useColor =
      opts.useColor !== undefined ? opts.useColor : this.isTTY && !noColor;
    this.palette = createPalette(useColor);
    this.fixedColumns = opts.columns;
    this.tickIntervalMs = opts.tickIntervalMs ?? 100;
    this.now = opts.now ?? (() => performance.now());

    this.multiLiveMode =
      this.isTTY && this.workerCount > 1 && this.verbosity === "normal";
    this.singleLiveMode =
      this.isTTY && this.workerCount === 1 && this.verbosity !== "quiet";

    if (this.multiLiveMode && this.totalJobs > 1) {
      this.writeLine(
        `\n${this.palette.cyan("▶")} Recording ${this.totalJobs} demos ${this.palette.dim(`(concurrency: ${this.workerCount})`)}...`
      );
    }

    if (this.singleLiveMode || this.multiLiveMode) {
      this.sigintHandler = () => {
        this.clearLiveBlock();
        this.stopTimer();
        process.exit(130);
      };
      process.once("SIGINT", this.sigintHandler);
    }
  }

  private getColumns(): number {
    if (typeof this.fixedColumns === "number" && this.fixedColumns > 0) {
      return this.fixedColumns;
    }
    if (typeof this.stdout.columns === "number" && this.stdout.columns > 0) {
      return this.stdout.columns;
    }
    const envCols = Number.parseInt(process.env.COLUMNS ?? "", 10);
    if (Number.isFinite(envCols) && envCols > 0) {
      return envCols;
    }
    return 80;
  }

  private writeLine(line: string, target: "stdout" | "stderr" = "stdout"): void {
    const stream = target === "stderr" ? this.stderr : this.stdout;
    stream.write(`${line}\n`);
  }

  private clearLiveBlock(): void {
    if (this.renderedLiveLines <= 0) return;
    if (this.renderedLiveLines === 1) {
      this.stdout.write("\r\x1b[2K");
    } else {
      // Cursor sits at the end of the last rendered live line (no trailing \n).
      // Move up (N - 1) lines to line 0, carriage return, and clear to end of screen.
      this.stdout.write(`\x1b[${this.renderedLiveLines - 1}A\r\x1b[0J`);
    }
    this.renderedLiveLines = 0;
  }

  private printPermanent(line: string, target: "stdout" | "stderr" = "stdout"): void {
    if (this.singleLiveMode || this.multiLiveMode) {
      this.clearLiveBlock();
      this.writeLine(line, target);
      if (this.activeSlots.size > 0) {
        this.renderLiveBlock();
      }
    } else {
      this.writeLine(line, target);
    }
  }

  private ensureTimer(): void {
    if (this.disposed || this.timer) return;
    if (!this.singleLiveMode && !this.multiLiveMode) return;
    if (this.tickIntervalMs <= 0) return;

    this.timer = setInterval(() => {
      if (this.activeSlots.size === 0) {
        this.stopTimer();
        return;
      }
      this.spinnerIdx = (this.spinnerIdx + 1) % SPINNER_FRAMES.length;
      this.renderLiveBlock();
    }, this.tickIntervalMs);
    this.timer.unref?.();
  }

  private stopTimer(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  private formatLiveLine(slot: ActiveSlotState, compact: boolean): string {
    const spinner = this.palette.cyan(SPINNER_FRAMES[this.spinnerIdx]);
    const nowMs = this.now();
    const elapsed = formatElapsed(nowMs - slot.phaseStartedAt);
    const prefix = compact
      ? `  ${spinner} ${this.palette.dim(`[${slot.jobIndex}/${this.totalJobs}]`)} ${this.palette.bold(sanitizeTerminalText(slot.label))} ${this.palette.dim("·")} `
      : `  ${spinner} `;
    const barWidth = compact ? 10 : 16;

    let body: string;
    if (slot.phase === "record" && slot.step) {
      const liveRecElapsed =
        slot.recordingStartedAt !== null
          ? Math.max(slot.recordingElapsedMs, nowMs - slot.recordingStartedAt)
          : slot.recordingElapsedMs;
      const ratio = computeRecordingRatio(
        slot.step,
        liveRecElapsed,
        slot.stepStartedAt,
        nowMs
      );
      const bar =
        ratio !== null
          ? `${renderProgressBar(ratio, barWidth, { filled: paletteFilled(this.palette), empty: this.palette.dim })} `
          : "";
      const stepCount = `${slot.step.index}/${slot.step.total}`;
      const stepDesc = formatStepDisplay(slot.step);
      const recElapsed = formatElapsed(liveRecElapsed);
      const estPart =
        slot.step.totalEstimatedMs > 0
          ? ` / ~${formatDuration(slot.step.totalEstimatedMs)}`
          : "";
      const rawPart = !compact && slot.rawFrames > 0 ? ` · ${slot.rawFrames} raw` : "";
      body = `Recording ${bar}${stepCount} ${this.palette.dim("·")} ${stepDesc} ${this.palette.dim(`(${recElapsed}${estPart}${rawPart})`)}`;
    } else if (
      (slot.phase === "encodeH264" || slot.phase === "encodeAv1") &&
      slot.encodeInfo
    ) {
      body = `${formatEncodeDetail(slot.encodeInfo, this.palette, barWidth)} ${this.palette.dim(`· ${elapsed}`)}`;
    } else if (slot.progress !== null) {
      const pct = Math.max(0, Math.min(100, Math.round(slot.progress * 100)));
      const bar = renderProgressBar(slot.progress, barWidth, {
        filled: paletteFilled(this.palette),
        empty: this.palette.dim,
      });
      body = `${slot.message} ${bar} ${pct}% ${this.palette.dim(`· ${elapsed}`)}`;
    } else {
      body = `${slot.message} ${this.palette.dim(`(${elapsed})`)}`;
    }

    const maxCols = Math.max(20, this.getColumns() - 1);
    return truncateAnsiLine(`${prefix}${body}`, maxCols);
  }

  private renderLiveBlock(): void {
    if (!this.singleLiveMode && !this.multiLiveMode) return;
    if (this.activeSlots.size === 0) {
      this.clearLiveBlock();
      return;
    }

    const slots = [...this.activeSlots.values()].sort((a, b) => a.jobIndex - b.jobIndex);
    const lines = slots.map((slot) => this.formatLiveLine(slot, this.multiLiveMode));

    this.clearLiveBlock();
    this.stdout.write(lines.join("\n"));
    this.renderedLiveLines = lines.length;
  }

  createJobReporter(jobIndex: number, rawLabel: string): JobProgressReporter {
    const safeLabel = sanitizeTerminalText(rawLabel);
    const useJobPrefix = this.workerCount > 1;
    const nonTtyPrefix = useJobPrefix ? `[${jobIndex}/${this.totalJobs} ${safeLabel}] ` : "";

    const slot: ActiveSlotState = {
      jobIndex,
      label: safeLabel,
      phase: null,
      phaseStartedAt: this.now(),
      message: "",
      progress: null,
      step: null,
      stepStartedAt: this.now(),
      recordingStartedAt: null,
      recordingElapsedMs: 0,
      rawFrames: 0,
      encodeInfo: null,
      lastStepDisplay: null,
    };

    const setLiveSlot = (
      phase: ProgressPhase,
      message: string,
      progress: number | null = null,
      resetClock = true
    ) => {
      slot.phase = phase;
      slot.message = sanitizeTerminalText(message);
      slot.progress = progress;
      if (resetClock) {
        slot.phaseStartedAt = this.now();
      }
      if (phase === "record" && resetClock) {
        slot.recordingStartedAt = slot.phaseStartedAt;
      } else if (phase !== "record") {
        slot.step = null;
        slot.recordingStartedAt = null;
      }
      if (phase !== "encodeH264" && phase !== "encodeAv1") {
        slot.encodeInfo = null;
      }
      if (this.singleLiveMode || this.multiLiveMode) {
        this.activeSlots.set(jobIndex, slot);
        this.ensureTimer();
        this.renderLiveBlock();
      }
    };

    const removeLiveSlot = () => {
      slot.phase = null;
      slot.progress = null;
      slot.step = null;
      slot.recordingStartedAt = null;
      slot.encodeInfo = null;
      if (this.activeSlots.has(jobIndex)) {
        this.activeSlots.delete(jobIndex);
        if (this.activeSlots.size === 0) {
          this.clearLiveBlock();
          this.stopTimer();
        } else {
          this.renderLiveBlock();
        }
      }
    };

    let lastNonTtyEncodeBucket = 0;

    return {
      onStart: (detail) => {
        const safeDetail = sanitizeTerminalText(detail);
        setLiveSlot("load", safeDetail, null, true);
        if (this.verbosity === "quiet") return;
        if (!this.singleLiveMode && !this.multiLiveMode && this.verbosity === "verbose") {
          this.printPermanent(`  ${nonTtyPrefix}• ${safeDetail}`);
        }
      },

      onLoadUpdate: (detail) => {
        const safeDetail = sanitizeTerminalText(detail);
        setLiveSlot("load", safeDetail, null, false);
        if (this.verbosity === "quiet") return;
        if (!this.singleLiveMode && !this.multiLiveMode && this.verbosity === "verbose") {
          this.printPermanent(`  ${nonTtyPrefix}• ${safeDetail}`);
        }
      },

      onJobReady: (info) => {
        const displayLabel = sanitizeTerminalText(info.label);
        const displayName = info.name ? sanitizeTerminalText(info.name) : "";
        const namePart =
          displayName && !displayLabel.toLowerCase().includes(displayName.toLowerCase())
            ? ` — ${displayName}`
            : "";
        const stepWord = info.enabledStepsCount === 1 ? "step" : "steps";
        const stepPart =
          info.enabledStepsCount === info.totalStepsCount
            ? `${info.enabledStepsCount} ${stepWord}`
            : `${info.enabledStepsCount}/${info.totalStepsCount} ${stepWord}`;
        const estPart =
          info.estimatedDurationMs > 0
            ? `, ~${formatDuration(info.estimatedDurationMs)}`
            : "";
        const safeUrl = sanitizeTerminalText(info.resolvedUrl);
        const safeNote = info.urlNote ? sanitizeTerminalText(info.urlNote) : "";

        if (this.multiLiveMode) {
          // Compact multi-worker TTY dashboard keeps one live line per job.
          slot.label = displayName || displayLabel;
          this.renderLiveBlock();
          return;
        }

        // Clear the pre-load spinner line cleanly before printing the job header
        removeLiveSlot();

        if (this.verbosity === "quiet") return;

        const batchTag =
          this.totalJobs > 1 ? this.palette.dim(`[${jobIndex}/${this.totalJobs}] `) : "";
        const header = `\n${this.palette.cyan("▶")} ${batchTag}Recording ${this.palette.bold(displayLabel)}${namePart} ${this.palette.dim(`(${info.viewportWidth}×${info.viewportHeight} @ ${info.fps}fps, DPR ${info.dpr}, ${stepPart}${estPart})`)}`;
        const urlLine = `  ${this.palette.dim("URL:")} ${safeUrl}${safeNote ? ` ${this.palette.dim(`(${safeNote})`)}` : ""}`;
        this.printPermanent(header);
        this.printPermanent(urlLine);
      },

      startPhase: (phase, message) => {
        lastNonTtyEncodeBucket = 0;
        const safeMsg = sanitizeTerminalText(message);
        setLiveSlot(phase, safeMsg, null, true);
        if (this.verbosity === "quiet") return;
        if (!this.singleLiveMode && !this.multiLiveMode) {
          this.printPermanent(`  ${nonTtyPrefix}• ${safeMsg}`);
        }
      },

      updatePhase: (phase, message, options) => {
        const safeMsg = sanitizeTerminalText(message);
        const progress = options?.progress ?? null;
        const samePhase = slot.phase === phase;
        setLiveSlot(phase, safeMsg, progress, !samePhase);
        if (this.verbosity === "quiet") return;
        if (!this.singleLiveMode && !this.multiLiveMode && this.verbosity === "verbose") {
          this.printPermanent(`  ${nonTtyPrefix}• ${safeMsg}`);
        }
      },

      completePhase: (phase, summary) => {
        const elapsed = formatElapsed(this.now() - slot.phaseStartedAt);
        const safeSummary = sanitizeTerminalText(summary);

        if (this.multiLiveMode) {
          // In compact multi-worker live mode, keep going without printing per-phase lines
          if (slot.phase === phase) {
            slot.message = safeSummary;
            slot.progress = null;
          }
          return;
        }

        if (slot.phase === phase) {
          removeLiveSlot();
        }

        if (this.verbosity === "quiet") return;

        const showElapsed = phase !== "record"; // record summary already includes duration
        const suffix = showElapsed ? ` ${this.palette.dim(`(${elapsed})`)}` : "";
        this.printPermanent(
          `  ${nonTtyPrefix}${this.palette.green("✓")} ${safeSummary}${suffix}`
        );
      },

      failPhase: (detail) => {
        const elapsed = formatElapsed(this.now() - slot.phaseStartedAt);
        const what =
          detail
            ? sanitizeTerminalText(detail)
            : slot.lastStepDisplay
              ? slot.lastStepDisplay
              : slot.message || "Recording";

        if (this.multiLiveMode) {
          slot.lastStepDisplay = what;
          removeLiveSlot();
          return;
        }

        const hadPhase = slot.phase !== null;
        removeLiveSlot();
        if (this.verbosity === "quiet" || !hadPhase) return;
        this.printPermanent(
          `  ${nonTtyPrefix}${this.palette.red("✗")} ${what} ${this.palette.dim(`(${elapsed})`)}`,
          "stderr"
        );
      },

      onStepStart: (step) => {
        const display = `Step ${step.index}/${step.total}: ${formatStepDisplay(step)}`;
        slot.step = step;
        slot.stepStartedAt = this.now();
        slot.recordingElapsedMs = step.recordingElapsedMs;
        slot.rawFrames = step.rawFrames;
        slot.lastStepDisplay = display;

        if (this.verbosity === "quiet") return;

        if (this.singleLiveMode || this.multiLiveMode) {
          slot.phase = "record";
          this.activeSlots.set(jobIndex, slot);
          this.ensureTimer();
          this.renderLiveBlock();
        } else if (this.verbosity === "verbose") {
          this.printPermanent(`    ${nonTtyPrefix}· [${step.index}/${step.total}] ${formatStepDisplay(step)}`);
        }
      },

      onRecordingTick: (recordingElapsedMs, rawFrames) => {
        // Pure in-memory update; TTY timer renders at tickIntervalMs so frame
        // capture and animation timing incur zero stdout I/O overhead.
        slot.recordingElapsedMs = recordingElapsedMs;
        slot.rawFrames = rawFrames;
      },

      onStepEnd: (step, actualDurationMs) => {
        slot.lastStepDisplay = null;
        if (this.verbosity !== "verbose") return;
        if (this.singleLiveMode) {
          this.printPermanent(
            `    ${this.palette.dim(`· [${step.index}/${step.total}] ${formatStepDisplay(step)} (${formatElapsed(actualDurationMs)})`)}`
          );
        }
      },

      onEncodeProgress: (info) => {
        if (this.verbosity === "quiet") return;
        const phase: ProgressPhase = info.codec === "av1" ? "encodeAv1" : "encodeH264";
        slot.encodeInfo = info;
        if (this.singleLiveMode || this.multiLiveMode) {
          slot.phase = phase;
          this.activeSlots.set(jobIndex, slot);
          this.ensureTimer();
          this.renderLiveBlock();
        } else if (this.verbosity === "verbose" && info.totalFrames > 0 && info.encodedFrames > 0) {
          const pct = Math.round((info.encodedFrames / info.totalFrames) * 100);
          const bucket = Math.floor(pct / 25);
          if (bucket > lastNonTtyEncodeBucket && bucket <= 3) {
            lastNonTtyEncodeBucket = bucket;
            const speedStr = info.speed ? `, ${info.speed}` : "";
            this.printPermanent(
              `    ${nonTtyPrefix}· ${info.encoderLabel}: ${bucket * 25}% (${info.encodedFrames}/${info.totalFrames}f${speedStr})`
            );
          }
        }
      },

      onInfo: (detail) => {
        if (this.verbosity !== "verbose") return;
        this.printPermanent(
          `    ${nonTtyPrefix}${this.palette.dim(`· ${sanitizeTerminalText(detail)}`)}`
        );
      },

      onComplete: (summary, totalElapsedMs) => {
        removeLiveSlot();
        const safeSummary = sanitizeTerminalText(summary);
        const totalStr = formatElapsed(totalElapsedMs);
        const batchTag =
          this.workerCount > 1 && this.totalJobs > 1
            ? `${this.palette.dim(`[${jobIndex}/${this.totalJobs}]`)} `
            : "";
        this.printPermanent(
          `  ${batchTag}${this.palette.green("✓")} ${safeSummary} ${this.palette.dim(`· ${totalStr} total`)}`
        );
      },

      onFail: (errorMessage) => {
        removeLiveSlot();
        const safeErr = sanitizeTerminalText(errorMessage);
        const context =
          this.multiLiveMode && slot.lastStepDisplay
            ? ` (${slot.lastStepDisplay})`
            : "";
        this.printPermanent(
          `  ${this.palette.red("✗")} Failed recording ${safeLabel}${context}: ${safeErr}`,
          "stderr"
        );
      },
    };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.clearLiveBlock();
    this.stopTimer();
    this.activeSlots.clear();
    if (this.sigintHandler) {
      process.off("SIGINT", this.sigintHandler);
      this.sigintHandler = null;
    }
  }
}

function paletteFilled(palette: ColorPalette): (s: string) => string {
  return palette.cyan;
}

function formatStepDisplay(step: StepProgressInfo): string {
  if (step.action === "poster") return "Capture poster";
  if (step.action === "blur") return "Blur active element";
  return step.summary ? `${step.actionLabel} ${step.summary}` : step.actionLabel;
}

/**
 * Silent no-op reporter used when `recordJob` is invoked programmatically
 * without a ProgressManager.
 */
export function createNoopJobProgressReporter(): JobProgressReporter {
  const noop = () => {};
  return {
    onStart: noop,
    onLoadUpdate: noop,
    onJobReady: noop,
    startPhase: noop,
    updatePhase: noop,
    completePhase: noop,
    failPhase: noop,
    onStepStart: noop,
    onRecordingTick: noop,
    onStepEnd: noop,
    onEncodeProgress: noop,
    onInfo: noop,
    onComplete: noop,
    onFail: noop,
  };
}
