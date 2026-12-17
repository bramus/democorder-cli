/**
 * Zero-dependency terminal progress reporting for democorder.
 * Supports animated TTY progress (single-job phase breakdown and multi-worker
 * live status lines) as well as clean plain-text milestones for non-TTY/CI.
 */

import fs from "node:fs";
import path from "node:path";
import {
  ACTION_CATALOG,
  canonicalizeAction,
  summarizeStep,
  type RecordingStep,
  type SourceUrlKind,
} from "../lib/index.js";

export type ProgressPhase =
  | "load"
  | "resolve"
  | "launch"
  | "prepare"
  | "record"
  | "saveFrames"
  | "encodeH264"
  | "encodeAv1"
  | "poster";

export type ProgressVerbosity = "quiet" | "normal" | "verbose";

export interface JobLoadedInfo {
  label: string;
  name?: string;
  enabledStepsCount: number;
  totalStepsCount: number;
  estimatedDurationMs: number;
}

export interface CompletePhaseTarget {
  text: string;
  style?: "file" | "plain";
  labelWidth?: number;
  targetWidth?: number;
  gap?: number;
}

export interface CompletePhaseOptions {
  /** Optional highlighted inline token (e.g. filename) placed after `summary`. */
  highlight?: string;
  /** Optional `→ <target>` column placed after `summary`. */
  target?: CompletePhaseTarget;
  /** Optional muted trailing detail (e.g. `(412 KB)` or `via Page.startScreenRecording`). */
  detail?: string;
  /** Only print a permanent line in `--verbose` mode (still clears the live spinner). */
  verboseOnly?: boolean;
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
  onJobLoaded(info: JobLoadedInfo): void;
  startPhase(phase: ProgressPhase, message: string): void;
  updatePhase(
    phase: ProgressPhase,
    message: string,
    options?: { progress?: number | null }
  ): void;
  completePhase(
    phase: ProgressPhase,
    summary: string,
    options?: CompletePhaseOptions
  ): void;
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
 * Formats an estimated recording duration concisely (e.g. `300ms`, `4.0s`, `12.5s`).
 */
export function formatEstimate(ms: number): string {
  const safeMs = Number.isFinite(ms) ? Math.max(0, ms) : 0;
  if (safeMs < 1000) return `${Math.round(safeMs)}ms`;
  return formatElapsed(safeMs);
}

function resolveExistingAncestors(target: string): string {
  const abs = path.resolve(target);
  const missing: string[] = [];
  let cur = abs;
  while (true) {
    try {
      const real = fs.realpathSync.native(cur);
      return missing.length > 0 ? path.join(real, ...missing.reverse()) : real;
    } catch {
      const parent = path.dirname(cur);
      if (parent === cur) return abs;
      missing.push(path.basename(cur));
      cur = parent;
    }
  }
}

/**
 * Formats a recording source (local path or remote URL) into a compact,
 * sanitized display label without leaking query parameters or share tokens.
 */
export function formatSourceLabel(
  source: string,
  isRemote: boolean,
  cwd = process.cwd()
): string {
  if (isRemote) {
    try {
      const parsed = new URL(source);
      const segments = parsed.pathname.split("/").filter(Boolean);
      if (segments.length > 0) {
        let last = segments[segments.length - 1];
        try {
          last = decodeURIComponent(last);
        } catch {
          // Keep undecoded segment if malformed
        }
        const baseName = last.split(/[/\\]/).pop() ?? "";
        if (/\.json$/i.test(baseName)) {
          return sanitizeTerminalText(baseName);
        }
      }
      const pathPart =
        parsed.pathname === "/" ? "" : parsed.pathname.replace(/\/+$/, "");
      return sanitizeTerminalText(`${parsed.host}${pathPart}`);
    } catch {
      return sanitizeTerminalText(source);
    }
  }

  const rel = path.relative(
    resolveExistingAncestors(cwd),
    resolveExistingAncestors(source)
  );
  if (rel && rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel)) {
    return sanitizeTerminalText(rel);
  }
  return sanitizeTerminalText(path.basename(source) || source);
}

/**
 * Formats an output file or directory path for CLI display, prefixing paths
 * inside `cwd` with `./` (e.g. `./coverflow.mp4`).
 */
export function formatDisplayPath(filePath: string, cwd = process.cwd()): string {
  const rel = path.relative(
    resolveExistingAncestors(cwd),
    resolveExistingAncestors(filePath)
  );
  if (!rel) {
    return `./${path.basename(filePath)}`;
  }
  if (rel === ".." || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
    return rel.length < filePath.length ? rel : filePath;
  }
  return `./${rel}`;
}

/**
 * Formats a resolved target URL into a compact label and display string
 * (e.g. `CodePen 2.0` and `8f3a9c.codepen.dev`).
 */
export function formatResolvedTarget(
  resolvedUrl: string,
  kind: SourceUrlKind
): { label: string; display: string } {
  let parsed: URL | null = null;
  try {
    parsed = new URL(resolvedUrl);
  } catch {
    parsed = null;
  }

  if (kind === "codepen-v2" || kind === "codepen-dev") {
    return {
      label: "CodePen 2.0",
      display: parsed ? parsed.hostname : resolvedUrl,
    };
  }

  if (kind === "codepen-v1") {
    const pathPart =
      parsed && parsed.pathname !== "/"
        ? parsed.pathname.replace(/\/+$/, "")
        : "";
    return {
      label: "CodePen 1.0",
      display: parsed ? `${parsed.host}${pathPart}` : resolvedUrl,
    };
  }

  if (parsed) {
    const pathPart = parsed.pathname === "/" ? "" : parsed.pathname;
    const base = `${parsed.host}${pathPart}`;
    const withSearch = parsed.search ? `${base}${parsed.search}` : base;
    const display =
      withSearch.length <= 64
        ? withSearch
        : base.length <= 64
          ? `${base}?…`
          : `${base.slice(0, 63)}…`;
    return { label: "URL", display };
  }

  return { label: "URL", display: resolvedUrl };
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

export interface ColorPalette {
  cyan: (s: string) => string;
  green: (s: string) => string;
  yellow: (s: string) => string;
  red: (s: string) => string;
  dim: (s: string) => string;
  bold: (s: string) => string;
  done: (s: string) => string;
}

export function shouldUseColor(stream: OutputStreamLike = process.stdout): boolean {
  const termDumb = process.env.TERM === "dumb";
  const isTTY = Boolean(stream.isTTY) && !termDumb;
  return isTTY && !("NO_COLOR" in process.env);
}

export function createPalette(enabled: boolean): ColorPalette {
  if (!enabled) {
    const id = (s: string) => s;
    return { cyan: id, green: id, yellow: id, red: id, dim: id, bold: id, done: id };
  }
  return {
    cyan: (s) => `\x1b[36m${s}\x1b[0m`,
    green: (s) => `\x1b[32m${s}\x1b[0m`,
    yellow: (s) => `\x1b[33m${s}\x1b[0m`,
    red: (s) => `\x1b[31m${s}\x1b[0m`,
    dim: (s) => `\x1b[2m${s}\x1b[0m`,
    bold: (s) => `\x1b[1m${s}\x1b[0m`,
    done: (s) => `\x1b[1;33m${s}\x1b[0m`,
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
        this.palette.dim(
          `Recording ${this.totalJobs} demos (concurrency: ${this.workerCount})...`
        )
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
      ? `${spinner} ${this.palette.dim(`[${slot.jobIndex}/${this.totalJobs}]`)} ${this.palette.bold(sanitizeTerminalText(slot.label))} ${this.palette.dim("·")} `
      : `${spinner} `;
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
          ? ` / ~${formatEstimate(slot.step.totalEstimatedMs)}`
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

    const formatCompletedBody = (
      summary: string,
      options?: CompletePhaseOptions
    ): { styled: string; plain: string } => {
      const safeSummary = sanitizeTerminalText(summary);
      const safeHighlight = options?.highlight
        ? sanitizeTerminalText(options.highlight)
        : "";
      const safeDetail = options?.detail ? sanitizeTerminalText(options.detail) : "";
      const target = options?.target;

      if (target) {
        const safeTarget = sanitizeTerminalText(target.text);
        const gapStr = " ".repeat(Math.max(1, target.gap ?? 1));
        const paddedLabel =
          target.labelWidth && target.labelWidth > safeSummary.length
            ? safeSummary.padEnd(target.labelWidth)
            : safeSummary;
        const styledTarget =
          target.style === "file" ? this.palette.cyan(safeTarget) : safeTarget;
        const targetPad =
          safeDetail && target.targetWidth && target.targetWidth > safeTarget.length
            ? " ".repeat(target.targetWidth - safeTarget.length)
            : "";
        const styledDetail = safeDetail
          ? `${targetPad}${gapStr}${this.palette.dim(safeDetail)}`
          : "";
        const plainDetail = safeDetail ? ` ${safeDetail}` : "";
        return {
          styled: `${paddedLabel}${gapStr}${this.palette.dim("→")} ${styledTarget}${styledDetail}`,
          plain: `${safeSummary} → ${safeTarget}${plainDetail}`,
        };
      }

      const styledParts = [safeSummary];
      const plainParts = [safeSummary];
      if (safeHighlight) {
        styledParts.push(this.palette.cyan(safeHighlight));
        plainParts.push(safeHighlight);
      }
      if (safeDetail) {
        styledParts.push(this.palette.dim(safeDetail));
        plainParts.push(safeDetail);
      }
      return {
        styled: styledParts.join(" "),
        plain: plainParts.join(" "),
      };
    };

    return {
      onStart: (detail) => {
        const safeDetail = sanitizeTerminalText(detail);
        if (
          this.verbosity !== "quiet" &&
          this.workerCount === 1 &&
          this.totalJobs > 1 &&
          jobIndex > 1
        ) {
          this.printPermanent("");
        }
        setLiveSlot("load", safeDetail, null, true);
        if (this.verbosity === "quiet") return;
        if (!this.singleLiveMode && !this.multiLiveMode && this.verbosity === "verbose") {
          this.printPermanent(`${nonTtyPrefix}• ${safeDetail}`);
        }
      },

      onLoadUpdate: (detail) => {
        const safeDetail = sanitizeTerminalText(detail);
        setLiveSlot("load", safeDetail, null, false);
        if (this.verbosity === "quiet") return;
        if (!this.singleLiveMode && !this.multiLiveMode && this.verbosity === "verbose") {
          this.printPermanent(`${nonTtyPrefix}• ${safeDetail}`);
        }
      },

      onJobLoaded: (info) => {
        const displayLabel = sanitizeTerminalText(info.label);
        const displayName = info.name ? sanitizeTerminalText(info.name) : "";
        const stepWord =
          info.enabledStepsCount === 1 && info.totalStepsCount === 1
            ? "step"
            : "steps";
        const stepPart =
          info.enabledStepsCount === info.totalStepsCount
            ? `${info.enabledStepsCount} ${stepWord}`
            : `${info.enabledStepsCount}/${info.totalStepsCount} ${stepWord}`;
        const estPart =
          info.estimatedDurationMs > 0
            ? `, ~${formatEstimate(info.estimatedDurationMs)}`
            : "";

        slot.label = this.multiLiveMode ? displayName || displayLabel : displayLabel;

        if (this.multiLiveMode) {
          // Compact multi-worker TTY dashboard keeps one live line per job.
          this.renderLiveBlock();
          return;
        }

        removeLiveSlot();

        if (this.verbosity === "quiet") return;

        const batchTag =
          this.totalJobs > 1 && this.workerCount === 1
            ? `${this.palette.dim(`[${jobIndex}/${this.totalJobs}]`)} `
            : "";
        const line = `${nonTtyPrefix}${this.palette.green("✔")} ${batchTag}Loaded ${this.palette.cyan(displayLabel)} ${this.palette.dim(`(${stepPart}${estPart})`)}`;
        this.printPermanent(line);
        if (this.verbosity === "verbose" && displayName) {
          this.printPermanent(
            `  ${nonTtyPrefix}${this.palette.dim(`· Name: ${displayName}`)}`
          );
        }
      },

      startPhase: (phase, message) => {
        lastNonTtyEncodeBucket = 0;
        const safeMsg = sanitizeTerminalText(message);
        setLiveSlot(phase, safeMsg, null, true);
        if (this.verbosity === "quiet") return;
        if (!this.singleLiveMode && !this.multiLiveMode && this.verbosity === "verbose") {
          this.printPermanent(`${nonTtyPrefix}• ${safeMsg}`);
        }
      },

      updatePhase: (phase, message, options) => {
        const safeMsg = sanitizeTerminalText(message);
        const progress = options?.progress ?? null;
        const samePhase = slot.phase === phase;
        setLiveSlot(phase, safeMsg, progress, !samePhase);
        if (this.verbosity === "quiet") return;
        if (!this.singleLiveMode && !this.multiLiveMode && this.verbosity === "verbose") {
          this.printPermanent(`${nonTtyPrefix}• ${safeMsg}`);
        }
      },

      completePhase: (phase, summary, options) => {
        const hadMatchingPhase = slot.phase === phase;
        const elapsed = formatElapsed(this.now() - slot.phaseStartedAt);
        const { styled, plain } = formatCompletedBody(summary, options);

        if (this.multiLiveMode) {
          // In compact multi-worker live mode, keep going without printing per-phase lines
          if (hadMatchingPhase) {
            slot.message = plain;
            slot.progress = null;
          }
          return;
        }

        if (hadMatchingPhase) {
          removeLiveSlot();
        }

        if (this.verbosity === "quiet") return;
        if (options?.verboseOnly && this.verbosity !== "verbose") return;

        const suffix =
          this.verbosity === "verbose" && hadMatchingPhase
            ? ` ${this.palette.dim(`· ${elapsed}`)}`
            : "";
        this.printPermanent(
          `${nonTtyPrefix}${this.palette.green("✔")} ${styled}${suffix}`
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
          `${nonTtyPrefix}${this.palette.red("✗")} ${what} ${this.palette.dim(`(${elapsed})`)}`,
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
          this.printPermanent(`  ${nonTtyPrefix}· [${step.index}/${step.total}] ${formatStepDisplay(step)}`);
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
            `  ${this.palette.dim(`· [${step.index}/${step.total}] ${formatStepDisplay(step)} (${formatElapsed(actualDurationMs)})`)}`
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
              `  ${nonTtyPrefix}· ${info.encoderLabel}: ${bucket * 25}% (${info.encodedFrames}/${info.totalFrames}f${speedStr})`
            );
          }
        }
      },

      onInfo: (detail) => {
        if (this.verbosity !== "verbose") return;
        this.printPermanent(
          `  ${nonTtyPrefix}${this.palette.dim(`· ${sanitizeTerminalText(detail)}`)}`
        );
      },

      onComplete: (summary, totalElapsedMs) => {
        removeLiveSlot();
        const safeSummary = sanitizeTerminalText(summary);
        const totalStr = formatElapsed(totalElapsedMs);

        if (this.verbosity === "quiet") {
          this.printPermanent(
            `${this.palette.green("✔")} ${safeSummary} ${this.palette.dim(`· ${totalStr}`)}`
          );
          return;
        }

        if (this.workerCount > 1) {
          const batchTag =
            this.totalJobs > 1
              ? `${this.palette.dim(`[${jobIndex}/${this.totalJobs}]`)} `
              : "";
          this.printPermanent(
            `${this.palette.green("✔")} ${batchTag}${safeSummary} ${this.palette.dim(`· ${totalStr}`)}`
          );
          return;
        }

        if (this.totalJobs === 1) {
          this.printPermanent(`\n${this.palette.done(`Done in ${totalStr}`)}`);
          return;
        }

        if (this.verbosity === "verbose") {
          this.printPermanent(`  ${this.palette.dim(`· Finished in ${totalStr}`)}`);
        }
      },

      onFail: (errorMessage) => {
        removeLiveSlot();
        const safeErr = sanitizeTerminalText(errorMessage);
        const context =
          this.multiLiveMode && slot.lastStepDisplay
            ? ` (${slot.lastStepDisplay})`
            : "";
        this.printPermanent(
          `${this.palette.red("✗")} Failed recording ${slot.label || safeLabel}${context}: ${safeErr}`,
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
    onJobLoaded: noop,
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
