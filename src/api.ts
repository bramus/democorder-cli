/**
 * Programmatic Node.js API for `democorder` (used by `democorder-app` and
 * Node automation scripts).
 */

export * from "../lib/index.js";

export {
  assertSupportedChromeVersion,
  findChrome,
  MIN_CHROME_MAJOR_VERSION,
  parseChromeMajorVersion,
  resolveHeadlessMode,
  type BrowserDisplayMode,
} from "./cdp.js";

export {
  detectAv1Encoder,
  findFfmpeg,
  formatBytes,
  type Av1Encoder,
} from "./encode.js";

export {
  createNoopJobProgressReporter,
  formatDisplayPath,
  formatElapsed,
  formatEstimate,
  formatResolvedTarget,
  formatSourceLabel,
  formatStepDescription,
  sanitizeTerminalText,
  type CompletePhaseOptions,
  type CompletePhaseTarget,
  type EncodeProgressInfo,
  type JobLoadedInfo,
  type JobProgressReporter,
  type ProgressPhase,
  type StepProgressInfo,
} from "./progress.js";

export {
  buildPathsInDir,
  DEFAULT_CAPTURE_SPEED,
  loadRecordingJsonFile,
  recordJob,
  resolveCaptureSpeed,
  resolveJobOutputPaths,
  resolveReachableTargetUrl,
  resolveTargetUrl,
  type CaptureSpeedOption,
  type RecordJob,
  type RecordJobResult,
  type RecordRuntimeOptions,
} from "./recorder.js";
