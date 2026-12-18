import type { ChildProcess } from "node:child_process";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  assertValidRecordingConfig,
  buildBaseSelectEnforcementCss,
  canonicalizeAction,
  computePreferenceNotificationTiming,
  convertSourceUrl,
  DEFAULT_DPR,
  DEFAULT_FPS,
  DEFAULT_HEIGHT,
  DEFAULT_WIDTH,
  EASINGS,
  emulatedPreferencesToMediaFeatures,
  estimateStepDurationMs,
  estimateTotalDurationMs,
  extractRecordingStemFromUrl,
  formatPreferenceNotificationText,
  getInitialEmulatedPreferences,
  getPreferenceStepDurationMs,
  hasHeadInjection,
  HEAD_INJECTION_ATTR,
  HEAD_INJECTION_PROMISE_KEY,
  injectHeadCodeIntoHtml,
  isFocusedElementSelector,
  isPreferenceAction,
  isRemoteRecordingUrl,
  isStepEnabled,
  MAX_IMPORT_BYTES,
  normalizeHeadInjectionConfig,
  normalizePointerType,
  normalizeScrollbarOption,
  parseCoordinate,
  parseKeySpec,
  parseModifiers,
  parsePercent,
  parseScrollTarget,
  PREFERENCE_SPECS,
  resolvePreferenceValue,
  resolveScrollIntoViewMode,
  stripUnsafeKeys,
  suggestExportFilename,
  validateChromeFlags,
  validateRemoteRecordingUrl,
  type DragStep,
  type EasingName,
  type HeadInjectionConfig,
  type HeadInjectionExecutionResult,
  type MediaFeatureName,
  type PointerType,
  type PreferenceStep,
  type RecordingConfig,
  type ScrollIntoViewMode,
  type SourceUrlKind,
  type Waypoint,
} from "../lib/index.js";
import { buildPageBootstrapScript, type InitialCursorState } from "./bootstrap.js";
import {
  assertSupportedChromeVersion,
  createCdpSession,
  formatBrowserLabel,
  launchChrome,
  MIN_CHROME_MAJOR_VERSION,
  resolveHeadlessMode,
  sleep,
  type BrowserDisplayMode,
  type CdpSession,
} from "./cdp.js";
import {
  encodeMediaOutputs,
  extractFramesFromVideo,
  formatBytes,
  makeEven,
  savePosterImage,
  type Av1Encoder,
} from "./encode.js";
import { patchFragmentedMp4TimestampsFile } from "./mp4-timestamps.js";
import {
  createNoopJobProgressReporter,
  formatDisplayPath,
  formatEstimate,
  formatResolvedTarget,
  formatSourceLabel,
  formatStepDescription,
  sanitizeTerminalText,
  type JobProgressReporter,
} from "./progress.js";

export const DEFAULT_CAPTURE_SPEED = 1;
export const SCREEN_RECORDING_IO_CHUNK_BYTES = 1024 * 1024;
const DEFAULT_INTERP_STEP_MS = 1000 / 60;

export type CaptureSpeedOption = number | "auto";

/**
 * Resolves the effective capture speed factor for a recording.
 * Defaults to real-time `1x` now that native CDP `Page.startScreenRecording`
 * captures 60fps out-of-process; callers may still pass an explicit speed in
 * `[0.1, 1]` for ultra-heavy pages that need extra frame headroom.
 */
export function resolveCaptureSpeed(
  requested: CaptureSpeedOption | undefined,
  _fps?: number
): number {
  if (requested === undefined || requested === "auto") {
    return DEFAULT_CAPTURE_SPEED;
  }
  if (typeof requested === "number" && Number.isFinite(requested) && requested > 0) {
    return Math.max(0.1, Math.min(1, requested));
  }
  return DEFAULT_CAPTURE_SPEED;
}

/**
 * Drains a CDP `IO.StreamHandle` returned by `Page.stopScreenRecording` in
 * bounded chunks directly to disk so large recordings never exceed Node's
 * WebSocket frame size limit or buffer the full capture in memory.
 */
export async function drainScreenRecordingStream(
  send: CdpSession["send"],
  handle: string,
  destPath: string,
  chunkSize = SCREEN_RECORDING_IO_CHUNK_BYTES
): Promise<number> {
  if (!handle) {
    throw new Error("Page.stopScreenRecording did not return a valid stream handle.");
  }
  const safeChunkSize = Math.max(64 * 1024, Math.min(4 * 1024 * 1024, Math.round(chunkSize)));
  const fh = await fsp.open(destPath, "w");
  let totalBytes = 0;
  try {
    while (true) {
      const res = await send<{
        data?: string;
        base64Encoded?: boolean;
        eof?: boolean;
      }>("IO.read", { handle, size: safeChunkSize });
      if (res.data) {
        const chunk = Buffer.from(res.data, res.base64Encoded ? "base64" : "utf8");
        if (chunk.byteLength > 0) {
          await fh.write(chunk);
          totalBytes += chunk.byteLength;
        }
      }
      if (res.eof) break;
    }
  } finally {
    await fh.close().catch(() => {});
    await send("IO.close", { handle }).catch(() => {});
  }
  if (totalBytes <= 0) {
    throw new Error("Chrome produced an empty screen recording stream.");
  }
  return totalBytes;
}

export type ScreenRecordingAbortCause =
  | "shmem-deserialization"
  | "encoding-service-rejected"
  | "no-active-recording";

export interface ScreenRecordingAbortDiagnosis {
  cause: ScreenRecordingAbortCause;
  matchedLines: string[];
}

export interface ScreenRecordingAbortContext {
  outputWidth: number;
  outputHeight: number;
  dpr: number;
  fps: number;
  headless: boolean;
  captureSpeed: number;
  elapsedSec?: number;
  originalError?: string;
}

const DMES_INTERFACE_RE =
  /devtools_media_encoding_service\.mojom\.DevToolsMediaEncodingService/i;
const MOJO_REJECTED_RE = /rejected by interface|VALIDATION_ERROR_/i;
const MOJO_DESER_FAILED_RE = /VALIDATION_ERROR_DESERIALIZATION_FAILED/i;

/**
 * Inspects Chrome `stderr` lines emitted during an active `Page.startScreenRecording`
 * session to detect premature termination of Chrome's `DevToolsMediaEncodingService`
 * utility process (most commonly Mojo `VALIDATION_ERROR_DESERIALIZATION_FAILED`
 * when unbounded `VideoFrame` shared-memory mappings exhaust `vm_map`).
 */
export function detectScreenRecordingServiceFailure(
  stderrLines: readonly string[]
): ScreenRecordingAbortDiagnosis | null {
  const dmesLines = stderrLines.filter(
    (line) => DMES_INTERFACE_RE.test(line) && MOJO_REJECTED_RE.test(line)
  );
  if (dmesLines.length === 0) {
    return null;
  }

  const deserLines = stderrLines.filter((line) => MOJO_DESER_FAILED_RE.test(line));
  if (deserLines.length > 0) {
    return {
      cause: "shmem-deserialization",
      matchedLines: [...deserLines.slice(-2), ...dmesLines.slice(-2)],
    };
  }

  return {
    cause: "encoding-service-rejected",
    matchedLines: dmesLines.slice(-2),
  };
}

function formatSuggestionList(items: readonly string[]): string {
  if (items.length === 0) return "";
  if (items.length === 1) return items[0];
  if (items.length === 2) return `${items[0]} or ${items[1]}`;
  return `${items.slice(0, -1).join(", ")}, or ${items[items.length - 1]}`;
}

/**
 * Formats an actionable error message when Chrome's native screen recorder
 * aborts mid-recording (either detected live from Chrome `stderr` or surfaced
 * later as `CDP -32000: No active screen recording` on `Page.stopScreenRecording`).
 */
export function formatScreenRecordingAbortedError(
  diagnosis: ScreenRecordingAbortDiagnosis,
  ctx: ScreenRecordingAbortContext
): string {
  const dims = `${ctx.outputWidth}×${ctx.outputHeight}`;
  const timing =
    typeof ctx.elapsedSec === "number" && Number.isFinite(ctx.elapsedSec) && ctx.elapsedSec > 0
      ? `~${ctx.elapsedSec.toFixed(1)}s into `
      : "";
  const isHighThroughput =
    ctx.outputWidth * ctx.outputHeight >= 2560 * 1440 || ctx.fps > 60;

  const suggestions: string[] = [];
  if (ctx.dpr > 1) {
    suggestions.push('lowering "dpr" to 1');
  }
  if (ctx.fps > 60) {
    suggestions.push('lowering "fps" to 60');
    if (!ctx.headless) {
      suggestions.push("passing --headless");
    }
  }
  if (ctx.dpr <= 1 && ctx.outputWidth * ctx.outputHeight >= 2560 * 1440) {
    suggestions.push("reducing the viewport size");
  }
  if (suggestions.length === 0) {
    suggestions.push("reducing the recording resolution or frame rate");
  }
  const suggestionText = `Try ${formatSuggestionList(suggestions)}.`;
  const speedNote =
    ctx.captureSpeed < 1 && !ctx.headless && ctx.fps > 60
      ? " (Note: --capture-speed < 1 does not reduce Chrome's capture rate on >60 Hz displays.)"
      : "";

  if (diagnosis.cause === "shmem-deserialization") {
    return (
      `Chrome's screen recording encoder (DevToolsMediaEncodingService) ran out of shared-memory mappings and aborted mid-recording ` +
      `(${timing}${dims} @ ${ctx.fps} fps — known Chrome bug where the AV1 encoder queue grows unboundedly when capture outpaces CPU encoding). ` +
      `${suggestionText}${speedNote}`
    );
  }

  if (diagnosis.cause === "encoding-service-rejected") {
    return (
      `Chrome's screen recording encoder (DevToolsMediaEncodingService) terminated mid-recording ` +
      `(${timing}${dims} @ ${ctx.fps} fps). ${suggestionText}${speedNote}`
    );
  }

  if (isHighThroughput) {
    return (
      `Chrome stopped the screen recording prematurely (CDP -32000: No active screen recording) during ${dims} @ ${ctx.fps} fps capture — ` +
      `Chrome's AV1 encoding service likely fell behind and exhausted shared memory or exited mid-recording. ` +
      `${suggestionText}${speedNote}`
    );
  }

  return (
    `Chrome stopped the screen recording prematurely (CDP -32000: No active screen recording) — ` +
    `Chrome's encoding service exited unexpectedly mid-recording.`
  );
}

interface ResolvedRect {
  left: number;
  top: number;
  width: number;
  height: number;
  cx: number;
  cy: number;
  x: number;
  y: number;
}

interface ResolvedPoint {
  x: number;
  y: number;
  rect: ResolvedRect | null;
}

function createPipelinedDispatcher(maxInFlight = 3) {
  const inFlight: Array<Promise<unknown>> = [];
  let firstError: unknown = null;
  return {
    async dispatch(task: () => Promise<unknown>): Promise<void> {
      if (firstError) throw firstError;
      const p = task().catch((err) => {
        if (!firstError) firstError = err;
      });
      inFlight.push(p);
      void p.finally(() => {
        const idx = inFlight.indexOf(p);
        if (idx >= 0) inFlight.splice(idx, 1);
      });
      if (inFlight.length >= maxInFlight) {
        await inFlight[0];
        if (firstError) throw firstError;
      }
    },
    async flush(): Promise<void> {
      if (inFlight.length > 0) {
        await Promise.allSettled([...inFlight]);
      }
      if (firstError) throw firstError;
    },
  };
}

async function animateOver(
  durationMs: number,
  onTick: (t: number) => Promise<void>,
  stepMs = DEFAULT_INTERP_STEP_MS
): Promise<void> {
  const step = Math.max(4, stepMs);
  const dur = Math.max(step, Number(durationMs) || step);
  const start = performance.now();
  while (true) {
    const elapsed = performance.now() - start;
    const t = Math.min(1, elapsed / dur);
    await onTick(t);
    if (t >= 1) break;
    const nowElapsed = performance.now() - start;
    const targetNext = Math.min(dur, (Math.floor(nowElapsed / step) + 1) * step);
    const wait = targetNext - nowElapsed;
    if (wait > 1) {
      await sleep(wait);
    }
  }
}

function sampleCircleDragPoint(
  startX: number,
  startY: number,
  step: DragStep,
  t: number
): { x: number; y: number } {
  const rx = Number(step.radiusX ?? step.radius ?? 90);
  const ry = Number(step.radiusY ?? step.radius ?? 80);
  const loops = Number(step.loops ?? 1);
  const startAngle = (Number(step.startAngle ?? 0) * Math.PI) / 180;
  const dir = step.clockwise === false ? -1 : 1;
  const jitterAmp = Number(step.jitter ?? 0);

  const angle = startAngle + dir * t * loops * Math.PI * 2;
  const cx = startX - rx * Math.cos(startAngle);
  const cy = startY - ry * Math.sin(startAngle);

  let x = cx + rx * Math.cos(angle);
  let y = cy + ry * Math.sin(angle);

  if (jitterAmp > 0) {
    const freqX = Number(step.jitterFreqX ?? step.jitterFreq ?? 6);
    const freqY = Number(
      step.jitterFreqY ?? (step.jitterFreq ? Number(step.jitterFreq) + 2 : 8)
    );
    const env = Math.sin(t * Math.PI);
    x += Math.sin(t * Math.PI * freqX) * jitterAmp * env;
    y += Math.cos(t * Math.PI * freqY) * jitterAmp * env;
  }

  return { x, y };
}

function sampleWaypointDragPoint(
  startX: number,
  startY: number,
  waypoints: Waypoint[],
  t: number
): { x: number; y: number } {
  const pts: Array<{ x: number; y: number }> = [{ x: startX, y: startY }];
  for (const wp of waypoints) {
    if (Array.isArray(wp)) {
      pts.push({ x: startX + Number(wp[0] || 0), y: startY + Number(wp[1] || 0) });
    } else if (wp && typeof wp === "object") {
      pts.push({
        x: startX + Number(wp.dx ?? wp.deltaX ?? 0),
        y: startY + Number(wp.dy ?? wp.deltaY ?? 0),
      });
    }
  }
  if (pts.length < 2) return pts[0];
  const scaled = t * (pts.length - 1);
  const idx = Math.min(pts.length - 2, Math.floor(scaled));
  const localT = scaled - idx;
  const p0 = pts[idx];
  const p1 = pts[idx + 1];
  return {
    x: p0.x + (p1.x - p0.x) * localT,
    y: p0.y + (p1.y - p0.y) * localT,
  };
}

export interface RecordJob {
  jsonPath: string;
  isRemoteUrl?: boolean;
  deriveStemFromConfig?: boolean;
  mp4Path: string;
  av1Path: string;
  posterPath: string;
  label: string;
}

const MAX_JSON_REDIRECTS = 5;
const JSON_FETCH_TIMEOUT_MS = 15_000;

/**
 * Prepares the actual fetch URL for a remote recording JSON, automatically
 * busting GitHub's CDN cache on `gist.githubusercontent.com` raw URLs when no
 * cache-busting query param is already present.
 */
export function buildRemoteFetchUrl(url: URL, nowMs = Date.now()): string {
  const copy = new URL(url.toString());
  if (
    copy.hostname.toLowerCase() === "gist.githubusercontent.com" &&
    !copy.searchParams.has("_dc") &&
    !copy.searchParams.has("t") &&
    !copy.searchParams.has("v")
  ) {
    copy.searchParams.set("_dc", String(nowMs));
  }
  return copy.toString();
}

export function sanitizeOutputStem(rawStem: string): string {
  const base = path.basename(rawStem.replace(/\\/g, "/"));
  const stripped = base
    .replace(/\.json$/i, "")
    .replace(/\.recording$/i, "");
  const safe = stripped
    .replace(/[^a-zA-Z0-9._-]+/g, "-")
    .replace(/^[.-]+|[.-]+$/g, "")
    .replace(/-+/g, "-")
    .slice(0, 64);
  return safe || "recording";
}

export function buildPathsInDir(
  outDir: string,
  rawStem: string
): { mp4Path: string; av1Path: string; posterPath: string } {
  const resolvedDir = path.resolve(outDir);
  const safeStem = sanitizeOutputStem(rawStem);
  const mp4Path = path.resolve(resolvedDir, `${safeStem}.mp4`);
  const av1Path = path.resolve(resolvedDir, `${safeStem}-av1.mp4`);
  const posterPath = path.resolve(resolvedDir, `${safeStem}.avif`);

  const prefix = resolvedDir.endsWith(path.sep) ? resolvedDir : resolvedDir + path.sep;
  if (
    !mp4Path.startsWith(prefix) ||
    !av1Path.startsWith(prefix) ||
    !posterPath.startsWith(prefix)
  ) {
    throw new Error(`Derived output filename "${safeStem}" escapes target directory.`);
  }
  return { mp4Path, av1Path, posterPath };
}

export function resolveJobOutputPaths(
  job: RecordJob,
  config: RecordingConfig
): { mp4Path: string; av1Path: string; posterPath: string } {
  if (!job.deriveStemFromConfig) {
    return {
      mp4Path: job.mp4Path,
      av1Path: job.av1Path,
      posterPath: job.posterPath,
    };
  }
  const suggested = suggestExportFilename(config.url, config.name);
  return buildPathsInDir(path.dirname(job.mp4Path), suggested);
}

export async function fetchRecordingJsonFromUrl(
  rawUrl: string
): Promise<{ rawText: string; finalUrl: string; label: string }> {
  let current = validateRemoteRecordingUrl(rawUrl);

  for (let hop = 0; hop <= MAX_JSON_REDIRECTS; hop++) {
    const fetchUrl = buildRemoteFetchUrl(current);
    let res: Response;
    try {
      res = await fetch(fetchUrl, {
        method: "GET",
        redirect: "manual",
        signal: AbortSignal.timeout(JSON_FETCH_TIMEOUT_MS),
        headers: {
          Accept: "application/json, text/plain;q=0.9, */*;q=0.1",
          "Cache-Control": "no-cache",
          "User-Agent": "TheDemocorderCLI/0.1",
        },
      });
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      throw new Error(`Failed to download recording JSON from "${rawUrl}": ${reason}`);
    }

    if (res.status >= 300 && res.status < 400) {
      void res.body?.cancel().catch(() => {});
      const loc = res.headers.get("location");
      if (!loc) {
        throw new Error(
          `Remote server returned redirect (${res.status}) without Location header for "${rawUrl}".`
        );
      }
      let nextUrl: URL;
      try {
        nextUrl = new URL(loc, current);
      } catch {
        throw new Error(`Invalid redirect Location "${loc}" while downloading "${rawUrl}".`);
      }
      current = validateRemoteRecordingUrl(nextUrl.toString());
      continue;
    }

    if (!res.ok) {
      void res.body?.cancel().catch(() => {});
      throw new Error(
        `Failed to download recording JSON from "${rawUrl}": HTTP ${res.status}${res.statusText ? ` ${res.statusText}` : ""}.`
      );
    }

    const contentLength = Number(res.headers.get("content-length") || "0");
    if (Number.isFinite(contentLength) && contentLength > MAX_IMPORT_BYTES) {
      void res.body?.cancel().catch(() => {});
      throw new Error(
        `Remote recording JSON "${rawUrl}" exceeds the ${Math.round(MAX_IMPORT_BYTES / (1024 * 1024))} MB size limit.`
      );
    }

    const reader = res.body?.getReader();
    let rawText: string;
    if (!reader) {
      rawText = await res.text();
      if (Buffer.byteLength(rawText, "utf8") > MAX_IMPORT_BYTES) {
        throw new Error(
          `Remote recording JSON "${rawUrl}" exceeds the ${Math.round(MAX_IMPORT_BYTES / (1024 * 1024))} MB size limit.`
        );
      }
    } else {
      const chunks: Uint8Array[] = [];
      let totalBytes = 0;
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          totalBytes += value.byteLength;
          if (totalBytes > MAX_IMPORT_BYTES) {
            await reader.cancel().catch(() => {});
            throw new Error(
              `Remote recording JSON "${rawUrl}" exceeds the ${Math.round(MAX_IMPORT_BYTES / (1024 * 1024))} MB size limit.`
            );
          }
          chunks.push(value);
        }
      }
      const merged = new Uint8Array(totalBytes);
      let offset = 0;
      for (const chunk of chunks) {
        merged.set(chunk, offset);
        offset += chunk.byteLength;
      }
      rawText = new TextDecoder("utf-8").decode(merged);
    }

    const stem = extractRecordingStemFromUrl(current.toString());
    return {
      rawText,
      finalUrl: current.toString(),
      label: stem ? `${stem}.json` : current.toString(),
    };
  }

  throw new Error(`Too many redirects while downloading "${rawUrl}".`);
}

export interface RecordJobResult {
  mp4Path: string;
  av1Path: string | null;
  posterPath: string | null;
  mp4Size: number;
  av1Size: number | null;
  posterSize: number | null;
  elapsedMs: number;
  rawAv1: boolean;
  outputWidth: number;
  outputHeight: number;
  fps: number;
}

export interface RecordRuntimeOptions {
  chromeBin: string;
  ffmpegBin?: string | null;
  av1Encoder: Av1Encoder;
  encodeAv1: boolean;
  rawAv1?: boolean;
  browserMode?: BrowserDisplayMode;
  generatePoster: boolean;
  keepFrames: boolean;
  captureSpeed?: CaptureSpeedOption;
  urlOverride?: string;
  baseUrl?: string;
  progress?: JobProgressReporter;
  signal?: AbortSignal;
}

export function resolveTargetUrl(
  configUrl: string | undefined,
  urlOverride?: string,
  baseUrl?: string
): { url: string; candidates: string[]; kind: SourceUrlKind; note?: string } {
  const chosen = (urlOverride ?? configUrl ?? "").trim();
  if (!chosen) {
    throw new Error(
      'No target URL specified. Add a "url" field to your recording.json or pass --url <url>.'
    );
  }

  if (chosen.startsWith("/") || chosen.startsWith("./")) {
    if (!baseUrl) {
      throw new Error(
        `Recording uses relative URL "${chosen}". Provide --base-url <http://127.0.0.1:PORT> or store a full http(s):// URL in recording.json.`
      );
    }
    const base = convertSourceUrl(baseUrl);
    const joined = new URL(chosen, base.previewUrl).toString();
    return { url: joined, candidates: [joined], kind: "relative" };
  }

  const converted = convertSourceUrl(chosen);
  return {
    url: converted.previewUrl,
    candidates: converted.previewUrls,
    kind: converted.kind,
    note: converted.converted ? converted.note : undefined,
  };
}

/**
 * Resolves the first reachable preview URL from ordered candidates (used for
 * CodePen 2.0 URLs with both `penId` and `secretHash`: tries `<penId>.codepen.dev`
 * first and falls back to `<secretHash>.codepen.dev` when `<penId>` returns 404/403).
 */
export async function resolveReachableTargetUrl(candidates: string[]): Promise<string> {
  if (candidates.length <= 1) {
    return candidates[0] ?? "";
  }
  for (let i = 0; i < candidates.length; i++) {
    const candidate = candidates[i];
    try {
      const res = await fetch(candidate, {
        method: "GET",
        redirect: "manual",
        signal: AbortSignal.timeout(8000),
        headers: {
          Accept: "text/html,application/xhtml+xml;q=0.9,*/*;q=0.1",
          "User-Agent": "TheDemocorderCLI/0.1",
        },
      });
      void res.body?.cancel().catch(() => {});
      if ((res.status === 404 || res.status === 403) && i + 1 < candidates.length) {
        continue;
      }
      return candidate;
    } catch {
      if (i + 1 < candidates.length) {
        continue;
      }
      return candidate;
    }
  }
  return candidates[0];
}

export async function loadRecordingJsonFile(
  jsonPath: string,
  options: { urlOverride?: string; baseUrl?: string } = {}
): Promise<{
  config: RecordingConfig;
  resolvedUrl: string;
  candidates: string[];
  urlKind: SourceUrlKind;
  urlNote?: string;
  sourceUrl?: string;
}> {
  let rawText: string;
  let label: string;
  let sourceUrl: string | undefined;

  if (isRemoteRecordingUrl(jsonPath)) {
    const fetched = await fetchRecordingJsonFromUrl(jsonPath);
    rawText = fetched.rawText;
    label = fetched.label;
    sourceUrl = fetched.finalUrl;
  } else {
    rawText = await fsp.readFile(jsonPath, "utf8");
    if (Buffer.byteLength(rawText, "utf8") > MAX_IMPORT_BYTES) {
      throw new Error(
        `Recording file "${path.basename(jsonPath)}" exceeds the ${Math.round(MAX_IMPORT_BYTES / (1024 * 1024))} MB size limit.`
      );
    }
    label = path.basename(jsonPath);
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch (err) {
    throw new Error(
      `Invalid JSON in "${label}": ${err instanceof Error ? err.message : String(err)}`
    );
  }
  const sanitized = stripUnsafeKeys(parsed);

  assertValidRecordingConfig(sanitized, {
    label,
    requireUrl: !options.urlOverride,
    allowRelativeUrl: Boolean(options.baseUrl),
  });

  const {
    url: resolvedUrl,
    candidates,
    kind: urlKind,
    note: urlNote,
  } = resolveTargetUrl(sanitized.url, options.urlOverride, options.baseUrl);

  return { config: sanitized, resolvedUrl, candidates, urlKind, urlNote, sourceUrl };
}

export interface CdpHeaderEntry {
  name: string;
  value: string;
}

export function extractHtmlCharset(contentType: string | undefined): string {
  if (!contentType) return "utf-8";
  const match = /\bcharset\s*=\s*(?:"([^"]+)"|'([^']+)'|([^;\s]+))/i.exec(contentType);
  const raw = (match?.[1] ?? match?.[2] ?? match?.[3] ?? "").trim();
  return raw || "utf-8";
}

export function decodeHtmlResponseBody(
  data: string,
  base64Encoded: boolean,
  contentType?: string
): string {
  if (!base64Encoded) return data;
  const bytes = Buffer.from(data, "base64");
  const charset = extractHtmlCharset(contentType);
  try {
    return new TextDecoder(charset).decode(bytes);
  } catch {
    return bytes.toString("utf8");
  }
}

export function rewriteHtmlResponseHeaders(
  headers: readonly CdpHeaderEntry[]
): CdpHeaderEntry[] {
  const out: CdpHeaderEntry[] = [];
  for (const h of headers) {
    const lower = h.name.toLowerCase();
    if (
      lower === "content-length" ||
      lower === "content-encoding" ||
      lower === "transfer-encoding"
    ) {
      continue;
    }
    if (lower === "content-type") {
      const hasCharset = /\bcharset\s*=/i.test(h.value);
      const updated = hasCharset
        ? h.value.replace(/\bcharset\s*=\s*(?:"[^"]*"|'[^']*'|[^;\s]+)/i, "charset=utf-8")
        : `${h.value}; charset=utf-8`;
      out.push({ name: h.name, value: updated });
      continue;
    }
    out.push({ name: h.name, value: h.value });
  }
  return out;
}

export function isHtmlContentType(contentType: string | undefined): boolean {
  if (!contentType || !contentType.trim()) return true;
  const mime = contentType.split(";", 1)[0].trim().toLowerCase();
  return mime === "text/html" || mime === "application/xhtml+xml";
}

export async function recordJob(
  job: RecordJob,
  options: RecordRuntimeOptions
): Promise<RecordJobResult> {
  const jobStartMs = performance.now();
  const progress = options.progress ?? createNoopJobProgressReporter();
  const throwIfCancelled = (): void => {
    if (options.signal?.aborted) {
      throw new Error("Recording cancelled.");
    }
  };
  throwIfCancelled();

  let config: RecordingConfig;
  let outPaths: { mp4Path: string; av1Path: string; posterPath: string };
  let resolvedUrl: string;
  let enabledSteps: RecordingConfig["steps"];
  let totalEstimatedMs: number;

  try {
    progress.onStart(
      job.isRemoteUrl ? `Downloading ${job.label}...` : `Loading ${job.label}...`
    );
    const loaded = await loadRecordingJsonFile(job.jsonPath, {
      urlOverride: options.urlOverride,
      baseUrl: options.baseUrl,
    });
    config = loaded.config;
    outPaths = resolveJobOutputPaths(job, config);
    enabledSteps = config.steps.filter((s) => isStepEnabled(s));
    totalEstimatedMs = estimateTotalDurationMs(config);

    const displayLabel =
      job.isRemoteUrl && loaded.sourceUrl
        ? formatSourceLabel(loaded.sourceUrl, true)
        : job.label;
    progress.onJobLoaded({
      label: displayLabel,
      name: config.name,
      enabledStepsCount: enabledSteps.length,
      totalStepsCount: config.steps.length,
      estimatedDurationMs: totalEstimatedMs,
    });

    const initialTarget = formatResolvedTarget(loaded.resolvedUrl, loaded.urlKind);
    if (loaded.candidates.length > 1) {
      progress.startPhase("resolve", `Resolving ${initialTarget.label}...`);
    }
    resolvedUrl = await resolveReachableTargetUrl(loaded.candidates);
    const usedFallback =
      loaded.candidates.length > 1 && resolvedUrl !== loaded.candidates[0];
    const resolvedTarget = formatResolvedTarget(resolvedUrl, loaded.urlKind);
    progress.completePhase("resolve", `Resolved ${resolvedTarget.label}`, {
      target: { text: resolvedTarget.display, style: "plain" },
      detail: usedFallback ? "(private)" : undefined,
    });
    progress.onInfo(`URL: ${resolvedUrl}`);
    if (usedFallback) {
      progress.onInfo("Primary preview URL was unreachable; using private fallback");
    }
  } catch (err) {
    progress.failPhase();
    throw err;
  }

  const fps =
    typeof config.fps === "number" && Number.isFinite(config.fps) && config.fps > 0
      ? Math.round(config.fps)
      : DEFAULT_FPS;
  const viewportWidth = makeEven(
    Number.isFinite(config.viewport?.width) ? config.viewport!.width : DEFAULT_WIDTH
  );
  const viewportHeight = makeEven(
    Number.isFinite(config.viewport?.height) ? config.viewport!.height : DEFAULT_HEIGHT
  );
  const dpr =
    typeof config.dpr === "number" && Number.isFinite(config.dpr) && config.dpr > 0
      ? config.dpr
      : DEFAULT_DPR;
  const outputWidth = makeEven(Math.round(viewportWidth * dpr));
  const outputHeight = makeEven(Math.round(viewportHeight * dpr));
  const initialPreferences = getInitialEmulatedPreferences(config);
  const showKeysDefault = Boolean(config.showKeys);

  const cursorCfg =
    typeof config.cursor === "object" && config.cursor !== null
      ? config.cursor
      : { enabled: config.cursor !== false };
  const cursorEnabled = cursorCfg.enabled !== false;
  const clickEffectDefault = config.clickEffect !== false;
  const initialCursor: InitialCursorState = {
    x:
      typeof cursorCfg.startX === "number" && Number.isFinite(cursorCfg.startX)
        ? cursorCfg.startX
        : Math.round(viewportWidth * 0.72),
    y:
      typeof cursorCfg.startY === "number" && Number.isFinite(cursorCfg.startY)
        ? cursorCfg.startY
        : Math.round(viewportHeight * 0.78),
    visible: Boolean(cursorCfg.visible),
    type: normalizePointerType(cursorCfg.type ?? "default"),
    pressed: false,
  };

  const hideSelectors = Array.isArray(config.hide)
    ? config.hide.filter((s): s is string => typeof s === "string" && s.trim().length > 0)
    : [];
  const extraFlags = validateChromeFlags(config.chromeFlags);

  const captureSpeed = resolveCaptureSpeed(options.captureSpeed, fps);
  const rawAv1 = Boolean(options.rawAv1);
  if (rawAv1 && options.keepFrames) {
    throw new Error(
      "--raw-av1 cannot be combined with --keep-frames (frame extraction requires ffmpeg)."
    );
  }
  if (rawAv1 && captureSpeed < 1) {
    throw new Error(
      "--raw-av1 cannot be combined with --capture-speed < 1 (speed scaling requires ffmpeg)."
    );
  }
  if (!rawAv1 && !options.ffmpegBin) {
    throw new Error(
      "ffmpeg is required unless --raw-av1 is specified."
    );
  }

  const { headless, reason: headlessReason } = resolveHeadlessMode(
    options.browserMode ?? "auto",
    fps
  );

  const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), "democorder-"));
  const profileDir = path.join(tmpDir, "chrome-profile");
  await fsp.mkdir(profileDir, { recursive: true });

  let chrome: ChildProcess | null = null;
  let cdp: CdpSession | null = null;
  let unsubscribeStderr: (() => void) | null = null;

  const onAbort = () => {
    if (cdp?.ws && cdp.ws.readyState === WebSocket.OPEN) {
      cdp.ws.close();
    }
    if (chrome && chrome.exitCode === null) {
      chrome.kill("SIGTERM");
    }
  };
  options.signal?.addEventListener("abort", onAbort, { once: true });

  try {
    throwIfCancelled();
    progress.startPhase(
      "launch",
      headless ? "Launching headless Chrome..." : "Launching Chrome (headful)..."
    );
    const launchFlags = [...extraFlags];
    if (!launchFlags.some((f) => f.startsWith("--force-color-profile="))) {
      launchFlags.push("--force-color-profile=srgb");
    }
    if (!launchFlags.some((f) => f.startsWith("--force-device-scale-factor="))) {
      launchFlags.push(`--force-device-scale-factor=${dpr}`);
    }
    if (!launchFlags.some((f) => f.startsWith("--window-size="))) {
      launchFlags.push(`--window-size=${viewportWidth},${viewportHeight}`);
    }

    const launched = await launchChrome(options.chromeBin, profileDir, launchFlags, {
      headless,
    });
    chrome = launched.chrome;
    cdp = await createCdpSession(launched.pageWsUrl);
    const { send, on, once } = cdp;

    const browserVersion = await send<{ product?: string }>("Browser.getVersion").catch(
      () => ({ product: undefined })
    );
    assertSupportedChromeVersion(browserVersion.product);

    on("Page.javascriptDialogOpening", () => {
      void send("Page.handleJavaScriptDialog", { accept: true }).catch(() => {});
    });

    await send("Page.enable");
    await send("Runtime.enable");
    await send("Page.bringToFront").catch(() => {});

    const scaleMs = (ms: number): number => (ms <= 0 ? 0 : ms / captureSpeed);
    const sleepDemo = (ms: number): Promise<void> => sleep(scaleMs(ms));
    const inputStepMs = 1000 / Math.max(30, Math.min(120, fps));

    const applyAnimationPlaybackRate = async () => {
      if (captureSpeed < 1) {
        await send("Animation.enable").catch(() => {});
        await send("Animation.setPlaybackRate", {
          playbackRate: captureSpeed,
        }).catch(() => {});
      }
    };
    await applyAnimationPlaybackRate();

    const emulatedMedia: Record<MediaFeatureName, string> =
      emulatedPreferencesToMediaFeatures(initialPreferences);
    const applyEmulatedMedia = async () => {
      await send("Emulation.setEmulatedMedia", {
        features: Object.entries(emulatedMedia).map(([name, value]) => ({
          name,
          value,
        })),
      });
    };
    await applyEmulatedMedia();
    await send("Emulation.setDeviceMetricsOverride", {
      width: viewportWidth,
      height: viewportHeight,
      deviceScaleFactor: dpr,
      mobile: false,
    });

    const showScrollbars = normalizeScrollbarOption(config.scrollbar) === true;

    const baseSelectCss = buildBaseSelectEnforcementCss(config.steps);
    const headInjection: HeadInjectionConfig | null = normalizeHeadInjectionConfig({
      style: config.style,
      script: config.script,
      scriptType: config.scriptType,
    });
    const hasHeadInject = hasHeadInjection(headInjection);

    const bootstrapScript = buildPageBootstrapScript({
      cursorEnabled,
      initialCursor,
      hideSelectors,
      baseSelectCss,
      interceptAlert: Boolean(config.interceptAlert),
      alertOrigin: config.alertOrigin || new URL(resolvedUrl).hostname || "demo",
      showScrollbars,
      captureSpeed,
    });

    await send("Page.addScriptToEvaluateOnNewDocument", {
      source: bootstrapScript,
    });

    let headInjectionResponseCount = 0;
    if (hasHeadInject && headInjection) {
      const frameTree = await send<{ frameTree?: { frame?: { id?: string } } }>(
        "Page.getFrameTree"
      );
      let mainFrameId = frameTree.frameTree?.frame?.id ?? "";
      on("Page.frameNavigated", (params) => {
        const frame = params.frame as { id?: string; parentId?: string } | undefined;
        if (frame && !frame.parentId && typeof frame.id === "string" && frame.id) {
          mainFrameId = frame.id;
        }
      });

      // Bypass upstream CSP so injected <style> and <script> tags in <head> always execute.
      await send("Page.setBypassCSP", { enabled: true });
      await send("Fetch.enable", {
        patterns: [{ requestStage: "Response", resourceType: "Document" }],
      });

      on("Fetch.requestPaused", (params) => {
        void (async () => {
          const requestId = typeof params.requestId === "string" ? params.requestId : "";
          if (!requestId) return;
          const continueResp = () =>
            send("Fetch.continueResponse", { requestId }).catch(() => {});

          try {
            const frameId = typeof params.frameId === "string" ? params.frameId : "";
            const statusCode =
              typeof params.responseStatusCode === "number"
                ? params.responseStatusCode
                : undefined;
            const statusText =
              typeof params.responseStatusText === "string"
                ? params.responseStatusText
                : undefined;
            const responseErrorReason =
              typeof params.responseErrorReason === "string"
                ? params.responseErrorReason
                : undefined;
            const rawHeaders = Array.isArray(params.responseHeaders)
              ? (params.responseHeaders as CdpHeaderEntry[])
              : [];

            if (
              responseErrorReason ||
              (mainFrameId && frameId && frameId !== mainFrameId) ||
              (statusCode !== undefined &&
                (statusCode < 200 || statusCode === 204 || statusCode === 304 || (statusCode >= 300 && statusCode < 400)))
            ) {
              await continueResp();
              return;
            }

            const ctHeader = rawHeaders.find(
              (h) => typeof h?.name === "string" && h.name.toLowerCase() === "content-type"
            );
            if (!isHtmlContentType(ctHeader?.value)) {
              await continueResp();
              return;
            }

            const bodyRes = await send<{ body?: string; base64Encoded?: boolean }>(
              "Fetch.getResponseBody",
              { requestId }
            );
            const rawHtml = decodeHtmlResponseBody(
              bodyRes.body ?? "",
              Boolean(bodyRes.base64Encoded),
              ctHeader?.value
            );
            const rewrittenHtml = injectHeadCodeIntoHtml(rawHtml, headInjection, {
              trackScriptExecution: true,
            });
            const nextHeaders = rewriteHtmlResponseHeaders(rawHeaders);

            await send("Fetch.fulfillRequest", {
              requestId,
              responseCode: statusCode ?? 200,
              ...(statusText ? { responsePhrase: statusText } : {}),
              responseHeaders: nextHeaders,
              body: Buffer.from(rewrittenHtml, "utf8").toString("base64"),
            });
            headInjectionResponseCount += 1;
          } catch {
            await continueResp();
          }
        })();
      });
    }

    const browserLabel = formatBrowserLabel(browserVersion.product);
    const modeDetail = headless
      ? "headless"
      : headlessReason === "high-fps"
        ? "headful, >60fps"
        : "headful";
    progress.completePhase("launch", `Launched ${browserLabel}`, {
      detail: `(${modeDetail}, ${viewportWidth}×${viewportHeight} @ ${dpr}×, ${fps} fps)`,
    });
    if (headlessReason === "no-gui-fallback") {
      progress.onInfo(
        `Recording requested ${fps} fps (>60 fps), but no GUI display was detected; falling back to headless (~60 Hz).`
      );
    }

    progress.startPhase("prepare", "Loading page...");
    const loadPromise = once("Page.loadEventFired", 30000);
    await send("Page.navigate", { url: resolvedUrl });
    await loadPromise;
    await applyAnimationPlaybackRate();

    const evalVal = async <T = unknown>(
      expression: string,
      awaitPromise = false
    ): Promise<T> => {
      const res = await send<{
        result?: { value?: T };
        exceptionDetails?: { text?: string; exception?: { description?: string } };
      }>("Runtime.evaluate", {
        expression,
        returnByValue: true,
        awaitPromise,
      });
      if (res.exceptionDetails) {
        const desc =
          res.exceptionDetails.exception?.description ||
          res.exceptionDetails.text ||
          "Evaluation error";
        throw new Error(desc);
      }
      return res.result?.value as T;
    };

    if (hasHeadInject && headInjection) {
      if (headInjection.style) {
        const hasInjectedStyle = await evalVal<boolean>(
          `Boolean(document.querySelector('style[${HEAD_INJECTION_ATTR}="style"]'))`
        );
        if (!hasInjectedStyle || headInjectionResponseCount === 0) {
          throw new Error(
            "Failed to inject custom style into page <head> before recording start."
          );
        }
      }
      if (headInjection.script) {
        progress.updatePhase("prepare", "Waiting for injected JavaScript...");
        const scriptResult = await evalVal<
          | HeadInjectionExecutionResult
          | { missing: true }
          | { timedOut: true }
        >(
          `(async () => {
            const p = window[${JSON.stringify(HEAD_INJECTION_PROMISE_KEY)}];
            if (!p || typeof p.then !== "function") {
              return { missing: true };
            }
            return await Promise.race([
              Promise.resolve(p),
              new Promise((resolve) => setTimeout(() => resolve({ timedOut: true }), 20000)),
            ]);
          })()`,
          true
        );
        if (!scriptResult || "missing" in scriptResult) {
          throw new Error(
            "Injected head JavaScript did not execute before recording start."
          );
        }
        if ("timedOut" in scriptResult) {
          throw new Error(
            "Timed out waiting for injected head JavaScript to finish executing."
          );
        }
        if (scriptResult.status !== "ok") {
          throw new Error(
            `Injected head JavaScript failed: ${scriptResult.error || "Unknown error"}`
          );
        }
      }
      await evalVal(
        "new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))",
        true
      ).catch(() => {});
      await evalVal(
        "window.__democorderOverlayScrollbars && window.__democorderOverlayScrollbars.clear()"
      ).catch(() => {});
    }

    progress.updatePhase(
      "prepare",
      config.waitFor ? `Waiting for "${config.waitFor}"...` : "Waiting for page ready..."
    );
    await evalVal(
      `window.__recordHelpers.waitReady(${JSON.stringify(config.waitFor ?? null)})`,
      true
    );
    const waitBeforeStartMs =
      typeof config.waitBeforeStart === "number" && Number.isFinite(config.waitBeforeStart)
        ? config.waitBeforeStart
        : 300;
    if (waitBeforeStartMs > 0) {
      progress.updatePhase("prepare", `Settling before start (${waitBeforeStartMs}ms)...`);
      await sleep(waitBeforeStartMs);
    }

    const capturePosterPng = async (): Promise<Buffer> => {
      const shot = await send<{ data: string }>("Page.captureScreenshot", {
        format: "png",
      });
      return Buffer.from(shot.data, "base64");
    };

    const initialPosterBuf: Buffer | null = options.generatePoster
      ? await capturePosterPng()
      : null;

    if (showScrollbars) {
      await evalVal(
        "window.__democorderOverlayScrollbars && window.__democorderOverlayScrollbars.ensureDom()"
      ).catch(() => {});
      await evalVal(
        "new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))",
        true
      ).catch(() => {});
    }

    progress.updatePhase("prepare", "Starting screen recording...");
    const recordingStderrLines: string[] = [];
    let recordingAbortDiagnosis: ScreenRecordingAbortDiagnosis | null = null;
    let recordingAbortElapsedSec: number | undefined;
    let tStartPerf = performance.now();
    unsubscribeStderr = launched.onStderrLine((line) => {
      recordingStderrLines.push(line);
      if (recordingStderrLines.length > 200) {
        recordingStderrLines.shift();
      }
      if (!recordingAbortDiagnosis) {
        const detected = detectScreenRecordingServiceFailure(recordingStderrLines);
        if (detected) {
          recordingAbortDiagnosis = detected;
          recordingAbortElapsedSec = Math.max(0.1, (performance.now() - tStartPerf) / 1000);
        }
      }
    });
    const throwIfRecordingAborted = (): void => {
      throwIfCancelled();
      if (!recordingAbortDiagnosis) return;
      for (const line of recordingAbortDiagnosis.matchedLines) {
        progress.onInfo(`Chrome stderr: ${line}`);
      }
      throw new Error(
        formatScreenRecordingAbortedError(recordingAbortDiagnosis, {
          outputWidth,
          outputHeight,
          dpr,
          fps,
          headless,
          captureSpeed,
          elapsedSec: recordingAbortElapsedSec,
        })
      );
    };

    try {
      await send("Page.startScreenRecording", {
        frameRate: fps,
        maxWidth: outputWidth,
        maxHeight: outputHeight,
        audio: false,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (/wasn't found|-32601/i.test(msg)) {
        throw new Error(
          `Connected browser (${browserVersion.product ?? "unknown version"}) does not support CDP Page.startScreenRecording. Google Chrome ${MIN_CHROME_MAJOR_VERSION}+ is required.`
        );
      }
      throw err;
    }

    await evalVal("window.__recordHelpers.nudgeRepaint()").catch(() => {});
    tStartPerf = performance.now();
    await evalVal("window.__recordHelpers.startHeartbeat()").catch(() => {});
    progress.completePhase("prepare", "Page ready", { verboseOnly: true });

    const cursorMirror: InitialCursorState = { ...initialCursor };
    let explicitPosterBuf: Buffer | null = null;

    const syncCursorToPage = async () => {
      await evalVal(
        `window.__recordHelpers && (window.__recordHelpers.syncOverlay(${JSON.stringify(cursorMirror)}), window.__recordHelpers.startHeartbeat())`
      ).catch(() => {});
    };

    const promoteOverlay = async () => {
      await evalVal(
        "window.__recordHelpers && window.__recordHelpers.promoteOverlay()"
      ).catch(() => {});
    };

    const resolveStepPoint = async (step: {
      action: string;
      selector?: string;
      frame?: string;
      pseudo?: string;
      anchor?: string;
      offsetX?: number;
      offsetY?: number;
      scrollIntoView?: ScrollIntoViewMode;
      x?: number | string;
      y?: number | string;
    }): Promise<ResolvedPoint> => {
      if (typeof step.selector === "string" && step.selector.trim()) {
        const sivMode = resolveScrollIntoViewMode(step.scrollIntoView, config.scrollIntoView);
        if (sivMode !== false) {
          await evalVal(
            `window.__recordHelpers.scrollTargetIntoView(${JSON.stringify(step.selector)}, ${JSON.stringify(step.frame ?? null)}, ${JSON.stringify(sivMode)})`,
            true
          );
        }
        const rect = await evalVal<ResolvedRect | null>(
          `window.__recordHelpers.getRect(${JSON.stringify(step.selector)}, ${JSON.stringify({
            frame: step.frame ?? null,
            pseudo: step.pseudo ?? null,
            anchor: step.anchor ?? "center",
            offsetX: step.offsetX ?? 0,
            offsetY: step.offsetY ?? 0,
            scrollIntoView: false,
          })})`
        );
        if (!rect) {
          throw new Error(
            `Could not find target element "${step.selector}"${step.frame ? ` in frame "${step.frame}"` : ""}.`
          );
        }
        return { x: rect.x, y: rect.y, rect };
      }

      if (step.x !== undefined && step.y !== undefined) {
        const x = parseCoordinate(step.x, viewportWidth);
        const y = parseCoordinate(step.y, viewportHeight);
        return { x, y, rect: null };
      }

      throw new Error(
        `Step action "${step.action}" requires either "selector" or both "x" and "y".`
      );
    };

    const setPointerState = async (type: PointerType | string, visible?: boolean) => {
      const normalized = normalizePointerType(type);
      cursorMirror.type = normalized;
      if (typeof visible === "boolean") {
        cursorMirror.visible = visible;
      }
      if (cursorEnabled) {
        await evalVal(
          `window.__recordHelpers.setPointerType(${JSON.stringify(normalized)}, ${
            typeof visible === "boolean" ? JSON.stringify(visible) : "undefined"
          })`
        );
      }
    };

    const moveCursorTo = async (
      targetX: number,
      targetY: number,
      durationMs = 320,
      easingName: EasingName = "easeInOutCubic",
      dispatchMove = true
    ) => {
      const easingFn = EASINGS[easingName] ?? EASINGS.easeInOutCubic;
      const startX = cursorMirror.x;
      const startY = cursorMirror.y;
      const dist = Math.hypot(targetX - startX, targetY - startY);

      if (dist < 1 && cursorMirror.visible) {
        cursorMirror.x = targetX;
        cursorMirror.y = targetY;
        if (cursorEnabled) {
          await evalVal(`window.__recordHelpers.setCursor(${targetX}, ${targetY}, true)`);
        }
        return;
      }

      if (durationMs <= 0) {
        cursorMirror.x = targetX;
        cursorMirror.y = targetY;
        cursorMirror.visible = cursorMirror.type !== "none";
        await Promise.all([
          dispatchMove
            ? send("Input.dispatchMouseEvent", {
                type: "mouseMoved",
                x: targetX,
                y: targetY,
              })
            : Promise.resolve(),
          cursorEnabled
            ? evalVal(`window.__recordHelpers.setCursor(${targetX}, ${targetY}, true)`)
            : Promise.resolve(),
        ]);
        return;
      }

      const scaledDur = scaleMs(durationMs);

      if (!dispatchMove) {
        if (cursorEnabled) {
          await evalVal(
            `window.__recordHelpers.animateCursor(${startX}, ${startY}, ${targetX}, ${targetY}, ${scaledDur}, ${JSON.stringify(easingName)})`,
            true
          );
        } else {
          await sleep(scaledDur);
        }
        cursorMirror.x = targetX;
        cursorMirror.y = targetY;
        cursorMirror.visible = cursorMirror.type !== "none";
        return;
      }

      const canAutoTrack =
        cursorEnabled &&
        startX >= 0 &&
        startX <= viewportWidth &&
        startY >= 0 &&
        startY <= viewportHeight &&
        targetX >= 0 &&
        targetX <= viewportWidth &&
        targetY >= 0 &&
        targetY <= viewportHeight &&
        !(await evalVal<boolean>("window.__recordHelpers.hasIframes()").catch(() => true));

      if (canAutoTrack) {
        await evalVal("window.__recordHelpers.setAutoTrackPointer(true)").catch(() => {});
      }

      const pipeline = createPipelinedDispatcher(3);
      try {
        await animateOver(
          scaledDur,
          async (rawT) => {
            const t = easingFn(rawT);
            const x = startX + (targetX - startX) * t;
            const y = startY + (targetY - startY) * t;
            cursorMirror.x = x;
            cursorMirror.y = y;
            cursorMirror.visible = cursorMirror.type !== "none";
            if (canAutoTrack) {
              await pipeline.dispatch(() =>
                send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y })
              );
            } else {
              await pipeline.dispatch(() =>
                Promise.all([
                  send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y }),
                  cursorEnabled
                    ? evalVal(`window.__recordHelpers.setCursor(${x}, ${y}, true)`)
                    : Promise.resolve(),
                ])
              );
            }
          },
          inputStepMs
        );
        await pipeline.flush();
      } finally {
        await pipeline.flush().catch(() => {});
        if (canAutoTrack) {
          await evalVal(
            `window.__recordHelpers.setAutoTrackPointer(false); window.__recordHelpers.setCursor(${targetX}, ${targetY}, true);`
          ).catch(() => {});
        }
      }
    };

    const playClickRing = async (
      x: number,
      y: number,
      durationMs = 260,
      enabled = clickEffectDefault
    ) => {
      const scaledDur = scaleMs(durationMs);
      if (!cursorEnabled || !enabled) {
        await sleep(scaledDur);
        return;
      }
      await evalVal(
        `window.__recordHelpers.animateClickRing(${x}, ${y}, ${scaledDur})`,
        true
      );
    };

    const dispatchKeyPress = async (
      keySpec: ReturnType<typeof parseKeySpec>,
      showHud = false,
      hudLabels: string[] | null = null
    ) => {
      if (showHud) {
        await evalVal(
          `window.__recordHelpers.setKeyHud(${JSON.stringify(hudLabels || keySpec.keycapLabels)})`
        );
      }

      await send("Input.dispatchKeyEvent", {
        type: keySpec.text ? "keyDown" : "rawKeyDown",
        key: keySpec.key,
        code: keySpec.code || undefined,
        windowsVirtualKeyCode: keySpec.keyCode,
        nativeVirtualKeyCode: keySpec.keyCode,
        text: keySpec.text,
        unmodifiedText: keySpec.text,
        modifiers: keySpec.modifiers,
      });

      await send("Input.dispatchKeyEvent", {
        type: "keyUp",
        key: keySpec.key,
        code: keySpec.code || undefined,
        windowsVirtualKeyCode: keySpec.keyCode,
        nativeVirtualKeyCode: keySpec.keyCode,
        modifiers: keySpec.modifiers,
      });
    };

    const typeCharacters = async (text: string, charDelayMs: number) => {
      for (const ch of text) {
        if (ch === "\n") {
          const enterSpec = parseKeySpec("Enter");
          await dispatchKeyPress(enterSpec, false);
        } else if (
          ch.length === 1 &&
          ch.charCodeAt(0) >= 32 &&
          ch.charCodeAt(0) <= 126
        ) {
          const isLetter = /^[a-zA-Z]$/.test(ch);
          const isDigit = /^[0-9]$/.test(ch);
          const upper = ch.toUpperCase();
          const code = isLetter
            ? `Key${upper}`
            : isDigit
              ? `Digit${ch}`
              : ch === " "
                ? "Space"
                : undefined;
          const keyCode = ch === " " ? 32 : upper.charCodeAt(0);
          await send("Input.dispatchKeyEvent", {
            type: "keyDown",
            key: ch,
            code,
            windowsVirtualKeyCode: keyCode,
            nativeVirtualKeyCode: keyCode,
            text: ch,
            unmodifiedText: ch,
          });
          await send("Input.dispatchKeyEvent", {
            type: "keyUp",
            key: ch,
            code,
            windowsVirtualKeyCode: keyCode,
            nativeVirtualKeyCode: keyCode,
          });
        } else {
          await send("Input.insertText", { text: ch });
        }
        await sleepDemo(charDelayMs);
      }
    };

    const defaultScroller = config.scroller ?? null;
    const defaultAxis = config.axis ?? "auto";
    const stepWord = enabledSteps.length === 1 ? "step" : "steps";
    const estSuffix =
      totalEstimatedMs > 0 ? ` (~${formatEstimate(totalEstimatedMs)})` : "";
    const speedSuffix = captureSpeed < 1 ? ` @ ${captureSpeed}×` : "";
    progress.startPhase(
      "record",
      `Recording ${enabledSteps.length} ${stepWord}${estSuffix}${speedSuffix}...`
    );

    let completedEstimatedMs = 0;
    for (let stepIdx = 0; stepIdx < enabledSteps.length; stepIdx++) {
      throwIfRecordingAborted();
      const rawStep = enabledSteps[stepIdx];
      const action = canonicalizeAction(rawStep.action);
      const stepDesc = formatStepDescription(rawStep);
      const stepEstMs = estimateStepDurationMs(rawStep);
      const stepInfo = {
        index: stepIdx + 1,
        total: enabledSteps.length,
        action: stepDesc.action,
        actionLabel: stepDesc.actionLabel,
        summary: stepDesc.summary,
        estimatedMs: stepEstMs,
        completedEstimatedMs,
        totalEstimatedMs,
        recordingElapsedMs: Math.max(0, (performance.now() - tStartPerf) * captureSpeed),
        rawFrames: 0,
      };
      const stepWallStart = performance.now();
      const finishStep = () => {
        completedEstimatedMs += stepEstMs;
        progress.onStepEnd(stepInfo, performance.now() - stepWallStart);
      };
      progress.onStepStart(stepInfo);

      if (action === "wait") {
        const s = rawStep as { duration?: number };
        await sleepDemo(Math.max(16, Number(s.duration ?? 500)));
      } else if (action === "poster") {
        if (options.generatePoster) {
          explicitPosterBuf = await capturePosterPng();
        }
      } else if (action === "setPointer") {
        const s = rawStep as { type?: PointerType; visible?: boolean; duration?: number };
        await setPointerState(
          s.type ?? cursorMirror.type,
          s.visible !== undefined ? Boolean(s.visible) : undefined
        );
        if (s.duration && s.duration > 0) {
          await sleepDemo(s.duration);
        }
      } else if (action === "moveTo") {
        const s = rawStep as Extract<typeof rawStep, { action: "moveTo" | "move" | "hover" }>;
        if (s.pointer) {
          await setPointerState(s.pointer, true);
        }
        const pt = await resolveStepPoint(s);
        await moveCursorTo(
          pt.x,
          pt.y,
          s.duration ?? 350,
          s.easing ?? "easeInOutCubic"
        );
        if (s.holdDuration && s.holdDuration > 0) {
          await sleepDemo(s.holdDuration);
        }
      } else if (action === "click") {
        const s = rawStep as Extract<typeof rawStep, { action: "click" }>;
        const pt = await resolveStepPoint(s);
        const prevPointer = cursorMirror.type;
        if (s.pointer) {
          await setPointerState(s.pointer, true);
        }
        await moveCursorTo(
          pt.x,
          pt.y,
          s.moveDuration ?? 300,
          s.easing ?? "easeInOutCubic"
        );
        if (s.holdBeforePress && s.holdBeforePress > 0) {
          await sleepDemo(s.holdBeforePress);
        }

        const { mask: modMask } = parseModifiers(s.modifiers);
        const button = s.button ?? "left";
        const clickCount = s.clickCount ?? 1;

        cursorMirror.pressed = true;
        if (cursorEnabled) {
          await evalVal("window.__recordHelpers.setCursorPressed(true)");
        }

        const navPromise = s.waitForNavigation
          ? once("Page.loadEventFired", 12000).catch(() => null)
          : null;

        await send("Input.dispatchMouseEvent", {
          type: "mousePressed",
          x: pt.x,
          y: pt.y,
          button,
          buttons: 1,
          clickCount,
          modifiers: modMask,
        });

        await sleepDemo(s.pressDuration ?? 80);

        await send("Input.dispatchMouseEvent", {
          type: "mouseReleased",
          x: pt.x,
          y: pt.y,
          button,
          buttons: 0,
          clickCount,
          modifiers: modMask,
        });

        cursorMirror.pressed = false;

        if (s.waitForNavigation) {
          const navStart = performance.now();
          await navPromise;
          await applyAnimationPlaybackRate();
          await evalVal(
            "window.__recordHelpers && window.__recordHelpers.waitReady(null)",
            true
          ).catch(() => {});
          await syncCursorToPage();
          const remaining = scaleMs(s.duration ?? 900) - (performance.now() - navStart);
          if (remaining > 0) await sleep(remaining);
        } else {
          if (cursorEnabled) {
            await evalVal("window.__recordHelpers.setCursorPressed(false)");
          }
          const settleMs = s.duration ?? 240;
          const ringMs = Math.min(260, settleMs);
          await playClickRing(pt.x, pt.y, ringMs, clickEffectDefault);
          if (settleMs > ringMs) {
            await sleepDemo(settleMs - ringMs);
          }
        }

        if (s.pointer && s.restorePointer !== false) {
          await setPointerState(prevPointer);
        }
      } else if (action === "drag") {
        const s = rawStep as DragStep;
        const startPt = await resolveStepPoint(s);
        const easingFn = EASINGS[s.easing ?? "easeInOutCubic"];
        const pattern = s.pattern ?? null;
        const hasWaypoints = Array.isArray(s.waypoints) && s.waypoints.length > 0;

        let endX = startPt.x;
        let endY = startPt.y;

        if (!pattern && !hasWaypoints) {
          if (typeof s.track === "string" && s.track.trim()) {
            const trackRect = await evalVal<ResolvedRect | null>(
              `window.__recordHelpers.getRect(${JSON.stringify(s.track)}, ${JSON.stringify({
                frame: s.frame ?? null,
              })})`
            );
            if (!trackRect) {
              throw new Error(`Could not find track element "${s.track}" for drag.`);
            }
            const targetProgress = parsePercent(s.to);
            const axis =
              s.axis ?? (trackRect.width > trackRect.height ? "horizontal" : "vertical");
            const handleW = startPt.rect?.width ?? 0;
            const handleH = startPt.rect?.height ?? 0;
            if (axis === "horizontal" || axis === "inline") {
              endX =
                trackRect.left +
                handleW / 2 +
                targetProgress * Math.max(0, trackRect.width - handleW);
            } else {
              endY =
                trackRect.top +
                handleH / 2 +
                targetProgress * Math.max(0, trackRect.height - handleH);
            }
          } else if (typeof s.toSelector === "string" && s.toSelector.trim()) {
            const endPt = await resolveStepPoint({
              action: "drag",
              selector: s.toSelector,
              frame: s.toFrame ?? s.frame,
              anchor: s.toAnchor ?? "center",
              offsetX: s.toOffsetX ?? 0,
              offsetY: s.toOffsetY ?? 0,
              scrollIntoView: s.scrollIntoView,
            });
            endX = endPt.x;
            endY = endPt.y;
          } else if (s.toX !== undefined || s.toY !== undefined) {
            endX =
              s.toX !== undefined ? parseCoordinate(s.toX, viewportWidth) : startPt.x;
            endY =
              s.toY !== undefined ? parseCoordinate(s.toY, viewportHeight) : startPt.y;
          } else {
            endX = startPt.x + (Number(s.deltaX) || 0);
            endY = startPt.y + (Number(s.deltaY) || 0);
          }
        }

        const prevPointer = cursorMirror.type;
        const hoverPointer = s.hoverPointer ?? (cursorEnabled ? "grab" : prevPointer);
        const dragPointer = s.dragPointer ?? (cursorEnabled ? "grabbing" : prevPointer);
        const endPointer = s.endPointer ?? prevPointer;

        if (hoverPointer !== false) {
          await setPointerState(hoverPointer, true);
        }
        await moveCursorTo(startPt.x, startPt.y, s.moveDuration ?? 320);
        if (s.holdBeforePress && s.holdBeforePress > 0) {
          await sleepDemo(s.holdBeforePress);
        }

        const useTouch = s.input === "touch";
        const keepSnap = Boolean(s.keepSnap);
        let snapHandle: number | null = null;
        if (!keepSnap) {
          snapHandle = await evalVal<number | null>(
            `window.__recordHelpers.suspendScrollSnap(${JSON.stringify(s.selector ?? null)}, ${JSON.stringify(s.frame ?? null)}, ${startPt.x}, ${startPt.y})`
          ).catch(() => null);
        }

        if (useTouch) {
          await send("Emulation.setTouchEmulationEnabled", {
            enabled: true,
            maxTouchPoints: 5,
          });
        }

        cursorMirror.pressed = true;
        if (dragPointer !== false) {
          await setPointerState(dragPointer, true);
        }
        if (cursorEnabled) {
          await evalVal("window.__recordHelpers.setCursorPressed(true)");
        }

        let lastX = startPt.x;
        let lastY = startPt.y;
        const canAutoTrackDrag =
          cursorEnabled &&
          !useTouch &&
          !s.frame &&
          !(await evalVal<boolean>("window.__recordHelpers.hasIframes()").catch(() => true));

        if (canAutoTrackDrag) {
          await evalVal("window.__recordHelpers.setAutoTrackPointer(true)").catch(() => {});
        }

        const dragPipeline = createPipelinedDispatcher(3);
        try {
          if (useTouch) {
            await send("Input.dispatchTouchEvent", {
              type: "touchStart",
              touchPoints: [
                { x: Math.round(startPt.x), y: Math.round(startPt.y), id: 1 },
              ],
            });
          } else {
            await send("Input.dispatchMouseEvent", {
              type: "mousePressed",
              x: startPt.x,
              y: startPt.y,
              button: "left",
              buttons: 1,
              clickCount: 1,
            });
          }
          await sleepDemo(60);

          await animateOver(
            scaleMs(s.duration ?? 1000),
            async (rawT) => {
              const t = easingFn(rawT);
              let x: number;
              let y: number;
              if (pattern === "circle") {
                const pt = sampleCircleDragPoint(startPt.x, startPt.y, s, t);
                x = pt.x;
                y = pt.y;
              } else if (hasWaypoints && s.waypoints) {
                const pt = sampleWaypointDragPoint(startPt.x, startPt.y, s.waypoints, t);
                x = pt.x;
                y = pt.y;
              } else {
                x = startPt.x + (endX - startPt.x) * t;
                y = startPt.y + (endY - startPt.y) * t;
              }
              lastX = x;
              lastY = y;
              cursorMirror.x = x;
              cursorMirror.y = y;

              const inBounds =
                x >= 0 && x <= viewportWidth && y >= 0 && y <= viewportHeight;

              if (useTouch) {
                await dragPipeline.dispatch(() =>
                  Promise.all([
                    send("Input.dispatchTouchEvent", {
                      type: "touchMove",
                      touchPoints: [{ x: Math.round(x), y: Math.round(y), id: 1 }],
                    }),
                    cursorEnabled
                      ? evalVal(`window.__recordHelpers.setCursor(${x}, ${y}, true)`)
                      : Promise.resolve(),
                  ])
                );
              } else if (canAutoTrackDrag && inBounds) {
                await dragPipeline.dispatch(() =>
                  send("Input.dispatchMouseEvent", {
                    type: "mouseMoved",
                    x,
                    y,
                    button: "left",
                    buttons: 1,
                  })
                );
              } else {
                await dragPipeline.dispatch(() =>
                  Promise.all([
                    send("Input.dispatchMouseEvent", {
                      type: "mouseMoved",
                      x,
                      y,
                      button: "left",
                      buttons: 1,
                    }),
                    cursorEnabled
                      ? evalVal(`window.__recordHelpers.setCursor(${x}, ${y}, true)`)
                      : Promise.resolve(),
                  ])
                );
              }
            },
            inputStepMs
          );
          await dragPipeline.flush();
        } finally {
          await dragPipeline.flush().catch(() => {});
          if (canAutoTrackDrag) {
            await evalVal(
              `window.__recordHelpers.setAutoTrackPointer(false); window.__recordHelpers.setCursor(${lastX}, ${lastY}, true);`
            ).catch(() => {});
          }
          if (useTouch) {
            await send("Input.dispatchTouchEvent", {
              type: "touchEnd",
              touchPoints: [],
            }).catch(() => {});
            await send("Emulation.setTouchEmulationEnabled", {
              enabled: false,
            }).catch(() => {});
          } else {
            await send("Input.dispatchMouseEvent", {
              type: "mouseReleased",
              x: lastX,
              y: lastY,
              button: "left",
              buttons: 0,
              clickCount: 1,
            }).catch(() => {});
          }
          if (snapHandle !== null) {
            await evalVal(
              `window.__recordHelpers.restoreScrollSnap(${snapHandle})`
            ).catch(() => {});
          }
        }

        cursorMirror.pressed = false;
        if (cursorEnabled) {
          await evalVal("window.__recordHelpers.setCursorPressed(false)");
        }
        if (endPointer !== false) {
          await setPointerState(endPointer);
        }
        await sleepDemo(s.releaseDuration ?? 160);
      } else if (action === "focus") {
        const s = rawStep as Extract<typeof rawStep, { action: "focus" }>;
        if (typeof s.selector !== "string" || !s.selector.trim()) {
          throw new Error('Step action "focus" requires a "selector".');
        }
        const pt = await resolveStepPoint(s);
        if (s.moveTo !== false && cursorEnabled) {
          const prevPointer = cursorMirror.type;
          if (s.pointer) await setPointerState(s.pointer, true);
          await moveCursorTo(pt.x, pt.y, s.moveDuration ?? 300, s.easing ?? "easeInOutCubic");
          if (s.pointer && s.restorePointer) await setPointerState(prevPointer);
        }
        const ok = await evalVal<boolean>(
          `window.__recordHelpers.focusElement(${JSON.stringify(s.selector)}, ${JSON.stringify(s.frame ?? null)})`
        );
        if (!ok) throw new Error(`Could not focus "${s.selector}".`);
        await sleepDemo(s.duration ?? 220);
      } else if (action === "blur") {
        const s = rawStep as Extract<typeof rawStep, { action: "blur" }>;
        await evalVal("window.__recordHelpers.blurActive()");
        await sleepDemo(s.duration ?? 180);
      } else if (action === "type") {
        const s = rawStep as Extract<typeof rawStep, { action: "type" }>;
        if (typeof s.text !== "string") {
          throw new Error('Step action "type" requires a string "text".');
        }
        const trimmedSelector = typeof s.selector === "string" ? s.selector.trim() : "";
        const useFocused = isFocusedElementSelector(trimmedSelector);
        if (!trimmedSelector) {
          finishStep();
          continue;
        }

        const prevPointer = cursorMirror.type;
        let changedPointer = false;

        if (useFocused) {
          const hasFocus = await evalVal<boolean>(
            "window.__recordHelpers.hasEditableFocus()"
          );
          if (!hasFocus) {
            finishStep();
            continue;
          }
          if (s.clear) {
            await evalVal("window.__recordHelpers.clearActiveEditable()");
          }
        } else {
          const pt = await resolveStepPoint(s);
          if (cursorEnabled) {
            await setPointerState(s.pointer ?? "text", true);
            changedPointer = true;
            await moveCursorTo(pt.x, pt.y, s.moveDuration ?? 300, s.easing ?? "easeInOutCubic");
          }
          if (s.click !== false) {
            cursorMirror.pressed = true;
            if (cursorEnabled) {
              await evalVal("window.__recordHelpers.setCursorPressed(true)");
            }
            await send("Input.dispatchMouseEvent", {
              type: "mousePressed",
              x: pt.x,
              y: pt.y,
              button: "left",
              buttons: 1,
              clickCount: 1,
            });
            await sleepDemo(60);
            await send("Input.dispatchMouseEvent", {
              type: "mouseReleased",
              x: pt.x,
              y: pt.y,
              button: "left",
              buttons: 0,
              clickCount: 1,
            });
            cursorMirror.pressed = false;
            if (cursorEnabled) {
              await evalVal("window.__recordHelpers.setCursorPressed(false)");
            }
          }
          await evalVal(
            `window.__recordHelpers.focusElement(${JSON.stringify(trimmedSelector)}, ${JSON.stringify(s.frame ?? null)})`
          );
          if (s.clear) {
            await evalVal(
              `window.__recordHelpers.clearInput(${JSON.stringify(trimmedSelector)}, ${JSON.stringify(s.frame ?? null)})`
            );
          }
          if (s.click !== false) {
            await playClickRing(pt.x, pt.y, 200, clickEffectDefault);
          } else {
            await sleepDemo(60);
          }
        }

        const charDelay =
          typeof s.charDelay === "number" && Number.isFinite(s.charDelay)
            ? s.charDelay
            : 65;

        await typeCharacters(s.text, charDelay);

        if (changedPointer && cursorEnabled && s.restorePointer !== false) {
          await setPointerState(prevPointer);
        }
        await sleepDemo(s.duration ?? 250);
      } else if (action === "changeInput") {
        const s = rawStep as Extract<
          typeof rawStep,
          { action: "changeInput" | "setValue" }
        >;
        if (typeof s.selector !== "string" || !s.selector.trim()) {
          throw new Error(`Step action "${action}" requires a "selector".`);
        }
        const pt = await resolveStepPoint(s);
        const info = await evalVal<{
          tagName: string;
          type: string | null;
          value: string | null;
          min: number | null;
          max: number | null;
          step: number | null;
          isContentEditable?: boolean;
          isTextTypeable?: boolean;
          isFocused?: boolean;
        } | null>(
          `window.__recordHelpers.getElementInfo(${JSON.stringify(s.selector)}, ${JSON.stringify(s.frame ?? null)})`
        );
        if (!info) {
          throw new Error(`Could not find input "${s.selector}".`);
        }

        const isRange = info.tagName === "INPUT" && info.type === "range";
        const isAnimatedNumber =
          s.animate !== false &&
          isRange &&
          typeof s.value === "number" &&
          Number.isFinite(s.value);

        if (isAnimatedNumber && pt.rect) {
          const min = info.min !== null && Number.isFinite(info.min) ? info.min : 0;
          const max = info.max !== null && Number.isFinite(info.max) ? info.max : 100;
          const stepInc =
            info.step !== null && Number.isFinite(info.step) && info.step > 0
              ? info.step
              : 1;
          const startVal = Number.parseFloat(info.value ?? String(min));
          const targetVal = s.value as number;
          const easingName = s.easing ?? "easeInOutCubic";

          const trackLeft = pt.rect.left + 10;
          const trackWidth = Math.max(1, pt.rect.width - 20);
          const valueToX = (v: number) =>
            trackLeft + ((v - min) / Math.max(1e-6, max - min)) * trackWidth;

          const prevPointer = cursorMirror.type;
          await setPointerState(s.hoverPointer ?? "grab", true);
          await moveCursorTo(valueToX(startVal), pt.rect.cy, s.moveDuration ?? 300, easingName);
          await setPointerState(s.dragPointer ?? "grabbing", true);
          cursorMirror.pressed = true;
          if (cursorEnabled) {
            await evalVal("window.__recordHelpers.setCursorPressed(true)");
          }

          const endPos = await evalVal<{ x: number; y: number } | null>(
            `window.__recordHelpers.animateRangeInput(${JSON.stringify(s.selector)}, ${JSON.stringify(s.frame ?? null)}, ${startVal}, ${targetVal}, ${min}, ${max}, ${stepInc}, ${trackLeft}, ${trackWidth}, ${pt.rect.cy}, ${scaleMs(s.duration ?? 900)}, ${JSON.stringify(easingName)}, ${JSON.stringify(cursorEnabled)})`,
            true
          );
          if (endPos) {
            cursorMirror.x = endPos.x;
            cursorMirror.y = endPos.y;
          }
          cursorMirror.pressed = false;
          if (cursorEnabled) {
            await evalVal("window.__recordHelpers.setCursorPressed(false)");
          }
          await setPointerState(s.endPointer ?? prevPointer);
          await sleepDemo(120);
        } else if (info.isTextTypeable) {
          const targetText = String(s.value ?? "");
          const existingText = String(info.value ?? "");
          const alreadyFocused = Boolean(info.isFocused);
          const shouldMoveAndClick = !alreadyFocused && s.moveTo !== false;
          const prevPointer = cursorMirror.type;
          let changedPointer = false;

          if (shouldMoveAndClick) {
            if (cursorEnabled) {
              await setPointerState(s.hoverPointer ?? "text", true);
              changedPointer = true;
              await moveCursorTo(
                pt.x,
                pt.y,
                s.moveDuration ?? 300,
                s.easing ?? "easeInOutCubic"
              );
            }
            cursorMirror.pressed = true;
            if (cursorEnabled) {
              await evalVal("window.__recordHelpers.setCursorPressed(true)");
            }
            await send("Input.dispatchMouseEvent", {
              type: "mousePressed",
              x: pt.x,
              y: pt.y,
              button: "left",
              buttons: 1,
              clickCount: 1,
            });
            await sleepDemo(60);
            await send("Input.dispatchMouseEvent", {
              type: "mouseReleased",
              x: pt.x,
              y: pt.y,
              button: "left",
              buttons: 0,
              clickCount: 1,
            });
            cursorMirror.pressed = false;
            if (cursorEnabled) {
              await evalVal("window.__recordHelpers.setCursorPressed(false)");
            }
            if (existingText.length > 0) {
              await evalVal(
                `window.__recordHelpers.selectAllInput(${JSON.stringify(s.selector)}, ${JSON.stringify(s.frame ?? null)})`
              );
            } else {
              await evalVal(
                `window.__recordHelpers.focusElement(${JSON.stringify(s.selector)}, ${JSON.stringify(s.frame ?? null)})`
              );
            }
            await playClickRing(pt.x, pt.y, 200, clickEffectDefault);
          } else if (!alreadyFocused) {
            if (existingText.length > 0) {
              await evalVal(
                `window.__recordHelpers.selectAllInput(${JSON.stringify(s.selector)}, ${JSON.stringify(s.frame ?? null)})`
              );
              await sleepDemo(180);
            } else {
              await evalVal(
                `window.__recordHelpers.focusElement(${JSON.stringify(s.selector)}, ${JSON.stringify(s.frame ?? null)})`
              );
              await sleepDemo(60);
            }
          } else if (existingText.length > 0) {
            await evalVal(
              `window.__recordHelpers.selectAllInput(${JSON.stringify(s.selector)}, ${JSON.stringify(s.frame ?? null)})`
            );
            await sleepDemo(180);
          }

          const charDelay =
            typeof s.charDelay === "number" && Number.isFinite(s.charDelay)
              ? Math.max(0, s.charDelay)
              : 65;

          if (s.animate === false) {
            const ok = await evalVal<boolean>(
              `window.__recordHelpers.setValue(${JSON.stringify(s.selector)}, ${JSON.stringify(s.frame ?? null)}, ${JSON.stringify(targetText)}, true)`
            );
            if (!ok) throw new Error(`Could not set value on "${s.selector}".`);
          } else if (targetText.length === 0) {
            if (existingText.length > 0) {
              await send("Input.dispatchKeyEvent", {
                type: "rawKeyDown",
                key: "Backspace",
                code: "Backspace",
                windowsVirtualKeyCode: 8,
                nativeVirtualKeyCode: 8,
              });
              await send("Input.dispatchKeyEvent", {
                type: "keyUp",
                key: "Backspace",
                code: "Backspace",
                windowsVirtualKeyCode: 8,
                nativeVirtualKeyCode: 8,
              });
              const afterClear = await evalVal<string | null>(
                `window.__recordHelpers.getElementInfo(${JSON.stringify(s.selector)}, ${JSON.stringify(s.frame ?? null)})?.value ?? null`
              );
              if (afterClear && afterClear.length > 0) {
                await evalVal(
                  `window.__recordHelpers.setValue(${JSON.stringify(s.selector)}, ${JSON.stringify(s.frame ?? null)}, "", true)`
                );
              } else {
                await evalVal(
                  `window.__recordHelpers.dispatchChangeEvent(${JSON.stringify(s.selector)}, ${JSON.stringify(s.frame ?? null)})`
                );
              }
              await sleepDemo(charDelay);
            } else {
              await evalVal(
                `window.__recordHelpers.dispatchChangeEvent(${JSON.stringify(s.selector)}, ${JSON.stringify(s.frame ?? null)})`
              );
            }
          } else {
            await typeCharacters(targetText, charDelay);
            const afterType = await evalVal<string | null>(
              `window.__recordHelpers.getElementInfo(${JSON.stringify(s.selector)}, ${JSON.stringify(s.frame ?? null)})?.value ?? null`
            );
            if (afterType !== targetText) {
              await evalVal(
                `window.__recordHelpers.setValue(${JSON.stringify(s.selector)}, ${JSON.stringify(s.frame ?? null)}, ${JSON.stringify(targetText)}, true)`
              );
            } else {
              await evalVal(
                `window.__recordHelpers.dispatchChangeEvent(${JSON.stringify(s.selector)}, ${JSON.stringify(s.frame ?? null)})`
              );
            }
          }

          if (changedPointer && cursorEnabled) {
            await setPointerState(s.endPointer ?? prevPointer);
          }
          await sleepDemo(s.duration ?? 300);
          if (s.blur) {
            await evalVal("window.__recordHelpers.blurActive()");
          }
        } else {
          const alreadyFocused = Boolean(info.isFocused);
          const shouldMoveAndClick = !alreadyFocused && s.moveTo !== false;
          const prevPointer = cursorMirror.type;
          let changedPointer = false;

          if (shouldMoveAndClick && cursorEnabled) {
            await setPointerState(s.hoverPointer ?? "pointer", true);
            changedPointer = true;
            await moveCursorTo(
              pt.x,
              pt.y,
              s.moveDuration ?? 300,
              s.easing ?? "easeInOutCubic"
            );
            cursorMirror.pressed = true;
            await evalVal("window.__recordHelpers.setCursorPressed(true)");
            await sleepDemo(60);
          }
          if (!alreadyFocused) {
            await evalVal(
              `window.__recordHelpers.focusElement(${JSON.stringify(s.selector)}, ${JSON.stringify(s.frame ?? null)})`
            );
          }
          const ok = await evalVal<boolean>(
            `window.__recordHelpers.setValue(${JSON.stringify(s.selector)}, ${JSON.stringify(s.frame ?? null)}, ${JSON.stringify(s.value)}, true)`
          );
          if (!ok) throw new Error(`Could not set value on "${s.selector}".`);
          if (shouldMoveAndClick && cursorEnabled) {
            cursorMirror.pressed = false;
            await evalVal("window.__recordHelpers.setCursorPressed(false)");
            await playClickRing(pt.x, pt.y, 200, clickEffectDefault);
          }
          if (changedPointer && cursorEnabled) {
            await setPointerState(s.endPointer ?? prevPointer);
          }
          await sleepDemo(s.duration ?? 300);
          if (s.blur) {
            await evalVal("window.__recordHelpers.blurActive()");
          }
        }
      } else if (action === "select") {
        const s = rawStep as Extract<
          typeof rawStep,
          { action: "select" | "changeSelect" }
        >;
        if (typeof s.selector !== "string" || !s.selector.trim()) {
          throw new Error(`Step action "${action}" requires a "selector".`);
        }
        const pt = await resolveStepPoint(s);
        const selMeta = await evalVal<{
          appearance: string;
          pickerAppearance: string;
          isBaseSelect: boolean;
          multiple: boolean;
          size: number;
        } | null>(
          `window.__recordHelpers.getSelectMeta(${JSON.stringify(s.selector)}, ${JSON.stringify(s.frame ?? null)}, ${JSON.stringify(s.enforceBaseSelect !== false)})`
        );
        const prevPointer = cursorMirror.type;

        if (cursorEnabled) {
          await setPointerState(s.pointer ?? "pointer", true);
          await moveCursorTo(pt.x, pt.y, s.moveDuration ?? 300, s.easing ?? "easeInOutCubic");
        }

        const useInteractivePicker =
          Boolean(selMeta?.isBaseSelect) &&
          !selMeta?.multiple &&
          !((selMeta?.size ?? 0) > 1) &&
          !Array.isArray(s.values) &&
          s.interactive !== false;

        let pickedVisually = false;
        if (useInteractivePicker) {
          cursorMirror.pressed = true;
          if (cursorEnabled) await evalVal("window.__recordHelpers.setCursorPressed(true)");
          await send("Input.dispatchMouseEvent", {
            type: "mousePressed",
            x: pt.x,
            y: pt.y,
            button: "left",
            buttons: 1,
            clickCount: 1,
          });
          await sleepDemo(60);
          await send("Input.dispatchMouseEvent", {
            type: "mouseReleased",
            x: pt.x,
            y: pt.y,
            button: "left",
            buttons: 0,
            clickCount: 1,
          });
          cursorMirror.pressed = false;
          if (cursorEnabled) await evalVal("window.__recordHelpers.setCursorPressed(false)");
          await sleepDemo(90);
          await promoteOverlay();
          await sleepDemo(s.openDuration ?? 240);

          const optRect = await evalVal<ResolvedRect | null>(
            `window.__recordHelpers.getOptionRect(${JSON.stringify(s.selector)}, ${JSON.stringify(s.frame ?? null)}, ${JSON.stringify({
              value: s.value,
              index: s.index,
            })})`
          );

          if (optRect) {
            await moveCursorTo(
              optRect.x,
              optRect.y,
              s.optionMoveDuration ?? 320,
              s.easing ?? "easeInOutCubic"
            );
            await sleepDemo(s.optionHoverDuration ?? 180);

            cursorMirror.pressed = true;
            if (cursorEnabled) {
              await evalVal("window.__recordHelpers.setCursorPressed(true)");
            }
            await send("Input.dispatchMouseEvent", {
              type: "mousePressed",
              x: optRect.x,
              y: optRect.y,
              button: "left",
              buttons: 1,
              clickCount: 1,
            });
            await sleepDemo(60);
            await send("Input.dispatchMouseEvent", {
              type: "mouseReleased",
              x: optRect.x,
              y: optRect.y,
              button: "left",
              buttons: 0,
              clickCount: 1,
            });
            cursorMirror.pressed = false;
            if (cursorEnabled) {
              await evalVal("window.__recordHelpers.setCursorPressed(false)");
              await playClickRing(optRect.x, optRect.y, 200, clickEffectDefault);
            }
            pickedVisually = true;
          } else {
            await dispatchKeyPress(parseKeySpec("Escape"), false);
          }
        }

        if (!pickedVisually) {
          if (cursorEnabled) {
            cursorMirror.pressed = true;
            await evalVal("window.__recordHelpers.setCursorPressed(true)");
            await sleepDemo(80);
          }
          const ok = await evalVal<boolean>(
            `window.__recordHelpers.selectOption(${JSON.stringify(s.selector)}, ${JSON.stringify(s.frame ?? null)}, ${JSON.stringify({
              value: s.value,
              index: s.index,
              values: s.values,
            })})`
          );
          if (!ok) {
            throw new Error(`Could not change <select> "${s.selector}".`);
          }
          if (cursorEnabled) {
            cursorMirror.pressed = false;
            await evalVal("window.__recordHelpers.setCursorPressed(false)");
            await playClickRing(pt.x, pt.y, 200, clickEffectDefault);
          }
        }

        if (cursorEnabled) {
          await setPointerState(prevPointer);
        }
        await sleepDemo(s.duration ?? 350);
      } else if (action === "key") {
        const s = rawStep as Extract<
          typeof rawStep,
          { action: "key" | "keystroke" | "pressKey" }
        >;
        const keySpec = parseKeySpec(s.key, s.modifiers);
        const displayLabels = s.label ? [String(s.label)] : keySpec.keycapLabels;
        const showHud = s.showKey !== undefined ? Boolean(s.showKey) : showKeysDefault;
        const repeat = Math.max(1, Number.isInteger(s.repeat) ? s.repeat! : 1);
        const repeatDelay = s.repeatDelay ?? s.duration ?? 360;

        for (let r = 0; r < repeat; r++) {
          await dispatchKeyPress(keySpec, showHud, displayLabels);
          const holdMs = r < repeat - 1 ? repeatDelay : (s.duration ?? 360);
          if (showHud) {
            const hudVisibleMs = Math.max(140, Math.round(holdMs * 0.78));
            await sleepDemo(hudVisibleMs);
            await evalVal("window.__recordHelpers.setKeyHud(null)");
            if (holdMs > hudVisibleMs) {
              await sleepDemo(holdMs - hudVisibleMs);
            }
          } else {
            await sleepDemo(holdMs);
          }
        }
      } else if (action === "scroll") {
        const s = rawStep as Extract<typeof rawStep, { action: "scroll" }>;
        const target = s.target ?? defaultScroller;
        const frame = s.frame ?? null;
        const axis = s.axis ?? defaultAxis;
        const keepSnap = Boolean(s.keepSnap);
        const easingName = s.easing ?? "easeInOutCubic";

        if (typeof s.selector === "string" && s.selector.trim()) {
          const elSelector = s.selector.trim();
          const elTarget = await evalVal<{
            startX: number;
            startY: number;
            endX: number;
            endY: number;
            maxRangeX: number;
            maxRangeY: number;
          } | null>(
            `window.__recordHelpers.getScrollElementTarget(${JSON.stringify(target)}, ${JSON.stringify(frame)}, ${JSON.stringify(axis)}, ${JSON.stringify(elSelector)}, ${JSON.stringify(s.block ?? "center")}, ${JSON.stringify(s.inline ?? "center")})`
          );
          if (!elTarget) {
            throw new Error(`Could not find scroll target element "${elSelector}".`);
          }

          let snapHandle: number | null = null;
          if (!keepSnap) {
            snapHandle = await evalVal<number | null>(
              `window.__recordHelpers.suspendScrollSnap(${JSON.stringify(target)}, ${JSON.stringify(frame)}, null, null, ${JSON.stringify(elSelector)})`
            ).catch(() => null);
          }

          try {
            await evalVal(
              `window.__recordHelpers.animateScrollOffsets(${JSON.stringify(target)}, ${JSON.stringify(frame)}, ${JSON.stringify(elSelector)}, ${elTarget.startX}, ${elTarget.startY}, ${elTarget.endX}, ${elTarget.endY}, ${scaleMs(s.duration ?? 1200)}, ${JSON.stringify(easingName)})`,
              true
            );
          } finally {
            if (snapHandle !== null) {
              await evalVal(
                `window.__recordHelpers.restoreScrollSnap(${snapHandle})`
              ).catch(() => {});
            }
          }
        } else {
          const state = await evalVal<{
            currentPos: number;
            maxRange: number;
          } | null>(
            `window.__recordHelpers.getScrollState(${JSON.stringify(target)}, ${JSON.stringify(frame)}, ${JSON.stringify(axis)})`
          );
          if (!state) {
            throw new Error(`Could not find scroll container "${target || "auto"}".`);
          }

          const startPos = state.currentPos;
          let endPos = startPos;
          if (s.by !== undefined) {
            endPos = Math.max(0, Math.min(state.maxRange, startPos + Number(s.by)));
          } else if (s.to !== undefined) {
            endPos = parseScrollTarget(s.to, state.maxRange);
          } else {
            throw new Error('Step action "scroll" requires "to", "by", or "selector".');
          }

          let snapHandle: number | null = null;
          if (!keepSnap) {
            snapHandle = await evalVal<number | null>(
              `window.__recordHelpers.suspendScrollSnap(${JSON.stringify(target)}, ${JSON.stringify(frame)}, null, null)`
            ).catch(() => null);
          }

          try {
            await evalVal(
              `window.__recordHelpers.animateScrollPosition(${JSON.stringify(target)}, ${JSON.stringify(frame)}, ${JSON.stringify(axis)}, ${startPos}, ${endPos}, ${scaleMs(s.duration ?? 1200)}, ${JSON.stringify(easingName)})`,
              true
            );
          } finally {
            if (snapHandle !== null) {
              await evalVal(
                `window.__recordHelpers.restoreScrollSnap(${snapHandle})`
              ).catch(() => {});
            }
          }
        }
        if (s.releaseDuration && s.releaseDuration > 0) {
          await sleepDemo(s.releaseDuration);
        }
      } else if (action === "wheel") {
        const s = rawStep as Extract<typeof rawStep, { action: "wheel" }>;
        const pt =
          s.selector || (s.x !== undefined && s.y !== undefined)
            ? await resolveStepPoint(s)
            : {
                x: Math.round(viewportWidth / 2),
                y: Math.round(viewportHeight / 2),
                rect: null,
              };

        if (s.pointer) {
          await setPointerState(s.pointer, true);
        }
        if (s.moveTo !== false) {
          await moveCursorTo(pt.x, pt.y, s.moveDuration ?? 240);
        }

        const totalDx = Number(s.deltaX) || 0;
        const totalDy = Number(s.deltaY) || 0;
        const easingFn = EASINGS[s.easing ?? "easeInOutCubic"];
        let prevT = 0;

        const wheelPipeline = createPipelinedDispatcher(3);
        try {
          await animateOver(
            scaleMs(s.duration ?? 800),
            async (rawT) => {
              const curT = easingFn(rawT);
              const stepDx = (curT - prevT) * totalDx;
              const stepDy = (curT - prevT) * totalDy;
              prevT = curT;

              await wheelPipeline.dispatch(() =>
                send("Input.dispatchMouseEvent", {
                  type: "mouseWheel",
                  x: pt.x,
                  y: pt.y,
                  deltaX: stepDx,
                  deltaY: stepDy,
                })
              );
            },
            inputStepMs
          );
          await wheelPipeline.flush();
        } finally {
          await wheelPipeline.flush().catch(() => {});
        }
      } else if (action === "resize") {
        const s = rawStep as Extract<typeof rawStep, { action: "resize" }>;
        if (typeof s.selector !== "string" || !s.selector.trim()) {
          throw new Error('Step action "resize" requires a "selector".');
        }
        const startPt = await resolveStepPoint({
          action: "resize",
          selector: s.selector,
          frame: s.frame,
          anchor: "bottom-right",
          offsetX: -6,
          offsetY: -6,
          scrollIntoView: s.scrollIntoView,
        });
        const startW = startPt.rect!.width;
        const startH = startPt.rect!.height;
        const hasTargetW = s.width !== undefined;
        const hasTargetH = s.height !== undefined;
        const targetW = hasTargetW ? Number(s.width) : null;
        const targetH = hasTargetH ? Number(s.height) : null;
        const easingName = s.easing ?? "easeInOutCubic";

        const prevPointer = cursorMirror.type;
        if (cursorEnabled) {
          await setPointerState(!hasTargetW && hasTargetH ? "ns-resize" : "ew-resize", true);
          await moveCursorTo(startPt.x, startPt.y, s.moveDuration ?? 280);
          cursorMirror.pressed = true;
          await evalVal("window.__recordHelpers.setCursorPressed(true)");
        }

        const endPos = await evalVal<{ x: number; y: number } | null>(
          `window.__recordHelpers.animateElementSize(${JSON.stringify(s.selector)}, ${JSON.stringify(s.frame ?? null)}, ${startW}, ${JSON.stringify(targetW)}, ${startH}, ${JSON.stringify(targetH)}, ${scaleMs(s.duration ?? 900)}, ${JSON.stringify(easingName)}, ${JSON.stringify(cursorEnabled)})`,
          true
        );
        if (endPos) {
          cursorMirror.x = endPos.x;
          cursorMirror.y = endPos.y;
        }

        cursorMirror.pressed = false;
        if (cursorEnabled) {
          await evalVal("window.__recordHelpers.setCursorPressed(false)");
          await setPointerState(prevPointer);
        }
        await sleepDemo(s.releaseDuration ?? 180);
      } else if (isPreferenceAction(action)) {
        const s = rawStep as PreferenceStep;
        const spec = PREFERENCE_SPECS[action];
        const value = resolvePreferenceValue(action, s.value);
        emulatedMedia[spec.feature] = value;
        await applyEmulatedMedia();

        const holdMs = getPreferenceStepDurationMs(s);
        if (s.showNotification && holdMs > 0) {
          const text = formatPreferenceNotificationText(action, value);
          const { visibleMs, exitMs } = computePreferenceNotificationTiming(holdMs);
          await evalVal(
            `window.__recordHelpers.setPreferenceNotification(${JSON.stringify(text)})`
          );
          if (visibleMs > 0) {
            await sleepDemo(visibleMs);
          }
          await evalVal("window.__recordHelpers.setPreferenceNotification(null)");
          if (exitMs > 0) {
            await sleepDemo(exitMs);
          }
        } else if (holdMs > 0) {
          await sleepDemo(holdMs);
        }
      } else if (action === "eval") {
        const s = rawStep as Extract<typeof rawStep, { action: "eval" }>;
        if (typeof s.expression !== "string") {
          throw new Error('Step action "eval" requires a string "expression".');
        }
        await evalVal(s.expression, Boolean(s.awaitPromise));
        await evalVal(
          "new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))",
          true
        ).catch(() => {});
        if (s.duration && s.duration > 0) {
          await sleepDemo(s.duration);
        }
      }
      finishStep();
      throwIfRecordingAborted();
    }

    await sleepDemo(80);
    throwIfRecordingAborted();
    await evalVal(
      "window.__recordHelpers && window.__recordHelpers.stopHeartbeat()"
    ).catch(() => {});
    const totalDurationSec = Math.max(
      0.5,
      ((performance.now() - tStartPerf) / 1000) * captureSpeed
    );

    let stopResult: { stream?: string };
    try {
      stopResult = await send<{ stream?: string }>("Page.stopScreenRecording");
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (/No active screen recording/i.test(msg)) {
        if (!recordingAbortDiagnosis) {
          await sleep(50);
        }
        const diagnosis: ScreenRecordingAbortDiagnosis =
          recordingAbortDiagnosis ??
          detectScreenRecordingServiceFailure(recordingStderrLines) ??
          detectScreenRecordingServiceFailure(launched.getStderrLines()) ?? {
            cause: "no-active-recording",
            matchedLines: [],
          };
        for (const line of diagnosis.matchedLines) {
          progress.onInfo(`Chrome stderr: ${line}`);
        }
        throw new Error(
          formatScreenRecordingAbortedError(diagnosis, {
            outputWidth,
            outputHeight,
            dpr,
            fps,
            headless,
            captureSpeed,
            elapsedSec: recordingAbortElapsedSec,
            originalError: msg,
          })
        );
      }
      throw err;
    }
    unsubscribeStderr?.();
    unsubscribeStderr = null;
    const rawCapturePath = path.join(tmpDir, "capture.mp4");
    const rawCaptureBytes = await drainScreenRecordingStream(
      send,
      stopResult.stream ?? "",
      rawCapturePath
    );

    cdp.ws.close();
    chrome.kill("SIGTERM");

    const patchStats = await patchFragmentedMp4TimestampsFile(rawCapturePath, fps).catch(
      () => null
    );
    if (patchStats?.patched) {
      progress.onInfo(
        `Normalized MP4 timestamps (${patchStats.modifiedDurations} sample durations, ${patchStats.modifiedFragments} fragments)`
      );
    }

    const totalOutputFrames = Math.max(1, Math.round(totalDurationSec * fps));
    const durationSec = (totalOutputFrames / fps).toFixed(1);
    const disabledCount = config.steps.length - enabledSteps.length;
    const recordedCountLabel =
      disabledCount === 0
        ? `${enabledSteps.length}/${enabledSteps.length} ${stepWord}`
        : `${enabledSteps.length}/${config.steps.length} steps`;
    const recordExtras: string[] = [];
    if (disabledCount > 0) recordExtras.push(`${disabledCount} disabled`);
    if (captureSpeed < 1) recordExtras.push(`${captureSpeed}× capture`);
    const recordDetail =
      recordExtras.length > 0
        ? `via Page.startScreenRecording (${recordExtras.join(", ")})`
        : "via Page.startScreenRecording";
    progress.completePhase("record", `Recorded ${recordedCountLabel}`, {
      detail: recordDetail,
    });
    progress.onInfo(
      `Captured ${durationSec}s (${totalOutputFrames} frames, ${formatBytes(rawCaptureBytes)} native AV1)`
    );

    const posterSourceBuf = explicitPosterBuf ?? initialPosterBuf;
    const parsedOut = path.parse(outPaths.mp4Path);
    const framesDir = path.join(parsedOut.dir, `${parsedOut.name}-frames`);
    const framesDisplay = `${formatDisplayPath(framesDir)}/`;
    const willEncodeAv1 = !rawAv1 && options.encodeAv1 && Boolean(options.av1Encoder);
    const willSavePoster = options.generatePoster && Boolean(posterSourceBuf);

    const plannedOutputs: Array<{ label: string; displayPath: string }> = [];
    if (options.keepFrames) {
      plannedOutputs.push({ label: "Saved frames", displayPath: framesDisplay });
    }
    if (rawAv1) {
      plannedOutputs.push({
        label: "Saved raw AV1",
        displayPath: formatDisplayPath(outPaths.mp4Path),
      });
    } else {
      plannedOutputs.push({
        label: "Encoded H.264",
        displayPath: formatDisplayPath(outPaths.mp4Path),
      });
      if (willEncodeAv1) {
        plannedOutputs.push({
          label: "Encoded AV1",
          displayPath: formatDisplayPath(outPaths.av1Path),
        });
      }
    }
    if (willSavePoster) {
      plannedOutputs.push({
        label: "Saved poster",
        displayPath: formatDisplayPath(outPaths.posterPath),
      });
    }
    const outputLabelWidth = Math.max(
      ...plannedOutputs.map((o) => sanitizeTerminalText(o.label).length)
    );
    const outputPathWidth = Math.max(
      ...plannedOutputs.map((o) => sanitizeTerminalText(o.displayPath).length)
    );
    const outputGap = plannedOutputs.length > 1 ? 2 : 1;

    if (rawAv1) {
      progress.startPhase("encodeAv1", "Saving raw AV1...");
      await fsp.mkdir(path.dirname(outPaths.mp4Path), { recursive: true });
      await fsp.copyFile(rawCapturePath, outPaths.mp4Path);
      const mp4Size = (await fsp.stat(outPaths.mp4Path)).size;
      progress.completePhase("encodeAv1", "Saved raw AV1", {
        target: {
          text: formatDisplayPath(outPaths.mp4Path),
          style: "file",
          labelWidth: outputLabelWidth,
          targetWidth: outputPathWidth,
          gap: outputGap,
        },
        detail: `(${formatBytes(mp4Size)})`,
      });

      let posterSize: number | null = null;
      if (willSavePoster && posterSourceBuf) {
        posterSize = await savePosterImage({
          posterSourceBuf,
          outputWidth,
          outputHeight,
          posterPath: outPaths.posterPath,
          onStageStart: (stage, msg) => progress.startPhase(stage, msg),
          onStageComplete: (stage, info) =>
            progress.completePhase(stage, info.label, {
              target: {
                text: formatDisplayPath(info.outputPath),
                style: "file",
                labelWidth: outputLabelWidth,
                targetWidth: outputPathWidth,
                gap: outputGap,
              },
              detail: `(${formatBytes(info.sizeBytes)})`,
            }),
        });
      }

      const sizeParts = [`AV1 (raw) ${formatBytes(mp4Size)}`];
      if (posterSize !== null) sizeParts.push(`poster ${formatBytes(posterSize)}`);
      const displayOut = formatDisplayPath(outPaths.mp4Path);
      const elapsedMs = performance.now() - jobStartMs;
      progress.onComplete(`${displayOut} (${sizeParts.join(", ")})`, elapsedMs);
      return {
        mp4Path: outPaths.mp4Path,
        av1Path: null,
        posterPath: posterSize !== null ? outPaths.posterPath : null,
        mp4Size,
        av1Size: null,
        posterSize,
        elapsedMs,
        rawAv1: true,
        outputWidth,
        outputHeight,
        fps,
      };
    }

    throwIfCancelled();
    const ffmpegBin = options.ffmpegBin!;

    if (options.keepFrames) {
      progress.startPhase("saveFrames", `Extracting ${totalOutputFrames} frames...`);
      const savedCount = await extractFramesFromVideo({
        ffmpegBin,
        captureMp4Path: rawCapturePath,
        framesDir,
        fps,
        outputWidth,
        outputHeight,
        captureSpeed,
        totalFrames: totalOutputFrames,
        onProgress: (extracted, total) => {
          progress.updatePhase(
            "saveFrames",
            `Extracting frames (${extracted}/${total})`,
            { progress: extracted / total }
          );
        },
      });
      progress.completePhase("saveFrames", "Saved frames", {
        target: {
          text: framesDisplay,
          style: "file",
          labelWidth: outputLabelWidth,
          targetWidth: outputPathWidth,
          gap: outputGap,
        },
        detail: `(${savedCount} ${savedCount === 1 ? "PNG" : "PNGs"})`,
      });
    }

    const { mp4Size, av1Size, posterSize } = await encodeMediaOutputs({
      ffmpegBin,
      av1Encoder: options.av1Encoder,
      encodeAv1: options.encodeAv1,
      generatePoster: options.generatePoster,
      fps,
      outputWidth,
      outputHeight,
      captureMp4Path: rawCapturePath,
      captureSpeed,
      totalFrames: totalOutputFrames,
      posterSourceBuf,
      tmpDir,
      mp4Path: outPaths.mp4Path,
      av1Path: outPaths.av1Path,
      posterPath: outPaths.posterPath,
      onStageStart: (stage, msg) => progress.startPhase(stage, msg),
      onEncodeProgress: (info) => progress.onEncodeProgress(info),
      onStageComplete: (stage, info) =>
        progress.completePhase(stage, info.label, {
          target: {
            text: formatDisplayPath(info.outputPath),
            style: "file",
            labelWidth: outputLabelWidth,
            targetWidth: outputPathWidth,
            gap: outputGap,
          },
          detail: `(${formatBytes(info.sizeBytes)})`,
        }),
    });

    const sizeParts = [`H.264 ${formatBytes(mp4Size)}`];
    if (av1Size !== null) sizeParts.push(`AV1 ${formatBytes(av1Size)}`);
    if (posterSize !== null) sizeParts.push(`poster ${formatBytes(posterSize)}`);
    const displayOut = formatDisplayPath(outPaths.mp4Path);
    const elapsedMs = performance.now() - jobStartMs;
    progress.onComplete(`${displayOut} (${sizeParts.join(", ")})`, elapsedMs);
    return {
      mp4Path: outPaths.mp4Path,
      av1Path: av1Size !== null ? outPaths.av1Path : null,
      posterPath: posterSize !== null ? outPaths.posterPath : null,
      mp4Size,
      av1Size,
      posterSize,
      elapsedMs,
      rawAv1: false,
      outputWidth,
      outputHeight,
      fps,
    };
  } catch (err) {
    progress.failPhase();
    throw err;
  } finally {
    options.signal?.removeEventListener("abort", onAbort);
    unsubscribeStderr?.();
    unsubscribeStderr = null;
    if (cdp?.ws && cdp.ws.readyState === WebSocket.OPEN) {
      cdp.ws.close();
    }
    if (chrome && chrome.exitCode === null) {
      chrome.kill("SIGTERM");
      await sleep(150);
      if (chrome.exitCode === null) chrome.kill("SIGKILL");
    }
    await fsp.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}
