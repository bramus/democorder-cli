import { convertSourceUrl } from "./codepen.js";
import { MAX_INJECTED_CODE_CHARS, SCRIPT_INJECTION_TYPES } from "./injection.js";
import {
  isPreferenceAction,
  normalizePreferenceValue,
  PREFERENCE_ACTIONS,
  PREFERENCE_SPECS,
} from "./preferences.js";
import type {
  CanonicalAction,
  EasingName,
  PointerType,
  RecordingConfig,
  RecordingStep,
  ResolvedScrollIntoViewMode,
  ScrollIntoViewMode,
  ScrollLogicalPosition,
  StepAction,
} from "./types.js";

export const DEFAULT_FPS = 60;
export const DEFAULT_WIDTH = 960;
export const DEFAULT_HEIGHT = 720;
export const DEFAULT_DPR = 2;
export const MAX_IMPORT_BYTES = 2 * 1024 * 1024; // 2 MB guard for JSON imports
export const MAX_PROJECT_NAME_LENGTH = 160;
export const ROOT_SCROLLER_TARGET = "rootScroller";
export const FOCUSED_ELEMENT_SELECTOR = "$0";

export const SCROLL_LOGICAL_POSITIONS: readonly ScrollLogicalPosition[] = [
  "start",
  "center",
  "end",
  "nearest",
] as const;

export const SCROLL_INTO_VIEW_MODES = ["smooth", "instant"] as const;

const SCROLL_LOGICAL_POSITION_SET = new Set<string>(SCROLL_LOGICAL_POSITIONS);
const SCRIPT_INJECTION_TYPE_SET = new Set<string>(SCRIPT_INJECTION_TYPES);

/**
 * Returns true when `val` is a valid `scrollIntoView` option (`"smooth"`, `"instant"`, or boolean).
 */
export function isValidScrollIntoViewOption(val: unknown): val is ScrollIntoViewMode {
  return typeof val === "boolean" || val === "smooth" || val === "instant";
}

function normalizeScrollIntoViewSingle(
  val: ScrollIntoViewMode | undefined
): ResolvedScrollIntoViewMode | undefined {
  if (val === undefined) return undefined;
  if (val === false) return false;
  if (val === "instant") return "instant";
  return "smooth";
}

/**
 * Resolves the effective `scrollIntoView` mode for a step, falling back to the
 * recording-level default and finally `"smooth"`.
 */
export function resolveScrollIntoViewMode(
  stepValue: ScrollIntoViewMode | undefined,
  configValue?: ScrollIntoViewMode
): ResolvedScrollIntoViewMode {
  const fromStep = normalizeScrollIntoViewSingle(stepValue);
  if (fromStep !== undefined) return fromStep;
  const fromConfig = normalizeScrollIntoViewSingle(configValue);
  if (fromConfig !== undefined) return fromConfig;
  return "smooth";
}

/**
 * Computes a distance-scaled duration (300–650 ms) for smooth `scrollIntoView`.
 * Returns `0` when the target is already in view (`distancePx <= 1`).
 */
export function computeSmoothScrollIntoViewDurationMs(distancePx: number): number {
  if (!Number.isFinite(distancePx) || distancePx <= 1) return 0;
  return Math.round(Math.max(300, Math.min(650, 260 + distancePx * 0.45)));
}

const ROOT_SCROLLER_ALIASES = new Set([
  "rootscroller",
  ":root",
  "html",
  "document",
  "window",
]);

/**
 * Returns true when a scroll/scrollbar target explicitly refers to the page's
 * document root scroller (`document.scrollingElement`).
 */
export function isRootScrollerTarget(target: unknown): boolean {
  if (typeof target !== "string") return false;
  return ROOT_SCROLLER_ALIASES.has(target.trim().toLowerCase());
}

/**
 * Returns true when a selector explicitly refers to the currently focused
 * editable element (`$0`).
 */
export function isFocusedElementSelector(selector: unknown): boolean {
  return typeof selector === "string" && selector.trim() === FOCUSED_ELEMENT_SELECTOR;
}

/**
 * Returns true when a step is enabled (steps are enabled by default unless `enabled === false`).
 */
export function isStepEnabled(step: { enabled?: boolean } | null | undefined): boolean {
  return step?.enabled !== false;
}

export const EASINGS: Record<EasingName, (t: number) => number> = {
  linear: (t) => t,
  easeInOutCubic: (t) =>
    t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2,
  easeInOutQuad: (t) =>
    t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2,
  easeOutCubic: (t) => 1 - Math.pow(1 - t, 3),
  easeInCubic: (t) => t * t * t,
  easeOutQuad: (t) => 1 - (1 - t) * (1 - t),
  easeInQuad: (t) => t * t,
};

export const EASING_NAMES = Object.keys(EASINGS) as EasingName[];

export const POINTER_TYPES: readonly PointerType[] = [
  "default",
  "pointer",
  "grab",
  "grabbing",
  "text",
  "ew-resize",
  "ns-resize",
  "move",
  "none",
] as const;

export const POINTER_ALIASES: Record<string, PointerType> = {
  arrow: "default",
  default: "default",
  pointer: "pointer",
  hand: "pointer",
  grab: "grab",
  "drag-hand": "grab",
  draghand: "grab",
  "open-hand": "grab",
  grabbing: "grabbing",
  dragging: "grabbing",
  "closed-hand": "grabbing",
  text: "text",
  ibeam: "text",
  "i-beam": "text",
  "ew-resize": "ew-resize",
  "col-resize": "ew-resize",
  "resize-x": "ew-resize",
  "ns-resize": "ns-resize",
  "row-resize": "ns-resize",
  "resize-y": "ns-resize",
  move: "move",
  "all-scroll": "move",
  none: "none",
  hidden: "none",
};

export const MODIFIER_BITS: Record<string, number> = {
  alt: 1,
  option: 1,
  control: 2,
  ctrl: 2,
  meta: 4,
  cmd: 4,
  command: 4,
  shift: 8,
};

export interface KeyDefinition {
  key: string;
  code: string;
  keyCode: number;
  text?: string;
  label: string;
  modifiers?: number;
}

export const KEY_DEFINITIONS: Record<string, KeyDefinition> = {
  tab: { key: "Tab", code: "Tab", keyCode: 9, label: "Tab" },
  enter: { key: "Enter", code: "Enter", keyCode: 13, text: "\r", label: "Enter" },
  return: { key: "Enter", code: "Enter", keyCode: 13, text: "\r", label: "Enter" },
  escape: { key: "Escape", code: "Escape", keyCode: 27, label: "Esc" },
  esc: { key: "Escape", code: "Escape", keyCode: 27, label: "Esc" },
  space: { key: " ", code: "Space", keyCode: 32, text: " ", label: "Space" },
  " ": { key: " ", code: "Space", keyCode: 32, text: " ", label: "Space" },
  backspace: { key: "Backspace", code: "Backspace", keyCode: 8, label: "⌫" },
  delete: { key: "Delete", code: "Delete", keyCode: 46, label: "Del" },
  arrowleft: { key: "ArrowLeft", code: "ArrowLeft", keyCode: 37, label: "←" },
  left: { key: "ArrowLeft", code: "ArrowLeft", keyCode: 37, label: "←" },
  arrowup: { key: "ArrowUp", code: "ArrowUp", keyCode: 38, label: "↑" },
  up: { key: "ArrowUp", code: "ArrowUp", keyCode: 38, label: "↑" },
  arrowright: { key: "ArrowRight", code: "ArrowRight", keyCode: 39, label: "→" },
  right: { key: "ArrowRight", code: "ArrowRight", keyCode: 39, label: "→" },
  arrowdown: { key: "ArrowDown", code: "ArrowDown", keyCode: 40, label: "↓" },
  down: { key: "ArrowDown", code: "ArrowDown", keyCode: 40, label: "↓" },
  home: { key: "Home", code: "Home", keyCode: 36, label: "Home" },
  end: { key: "End", code: "End", keyCode: 35, label: "End" },
  pageup: { key: "PageUp", code: "PageUp", keyCode: 33, label: "PgUp" },
  pagedown: { key: "PageDown", code: "PageDown", keyCode: 34, label: "PgDn" },
};

export const VALID_ACTIONS = new Set<string>([
  "wait",
  "setPointer",
  "setCursor",
  "pointer",
  "moveTo",
  "move",
  "hover",
  "click",
  "drag",
  "clickAndDrag",
  "focus",
  "blur",
  "type",
  "changeInput",
  "setValue",
  "select",
  "changeSelect",
  "key",
  "keystroke",
  "pressKey",
  "scroll",
  "wheel",
  "resize",
  "setColorScheme",
  "setReducedMotion",
  "setForcedColors",
  "setContrast",
  "setReducedTransparency",
  "poster",
  "eval",
]);

export const CANONICAL_ACTION_MAP: Record<StepAction, CanonicalAction> = {
  wait: "wait",
  setPointer: "setPointer",
  setCursor: "setPointer",
  pointer: "setPointer",
  moveTo: "moveTo",
  move: "moveTo",
  hover: "moveTo",
  click: "click",
  drag: "drag",
  clickAndDrag: "drag",
  focus: "focus",
  blur: "blur",
  type: "type",
  changeInput: "changeInput",
  setValue: "changeInput",
  select: "select",
  changeSelect: "select",
  key: "key",
  keystroke: "key",
  pressKey: "key",
  scroll: "scroll",
  wheel: "wheel",
  resize: "resize",
  setColorScheme: "setColorScheme",
  setReducedMotion: "setReducedMotion",
  setForcedColors: "setForcedColors",
  setContrast: "setContrast",
  setReducedTransparency: "setReducedTransparency",
  poster: "poster",
  eval: "eval",
};

export function canonicalizeAction(action: StepAction): CanonicalAction {
  return CANONICAL_ACTION_MAP[action];
}

export function normalizePointerType(raw: unknown): PointerType {
  if (raw === undefined || raw === null) return "default";
  const key = String(raw).trim().toLowerCase();
  const mapped = POINTER_ALIASES[key];
  if (!mapped) {
    throw new Error(
      `Unsupported pointer type "${String(raw)}". Available: ${POINTER_TYPES.join(", ")}.`
    );
  }
  return mapped;
}

export function parsePercent(val: unknown): number {
  if (typeof val === "number" && Number.isFinite(val)) {
    return Math.max(0, Math.min(100, val)) / 100;
  }
  if (typeof val === "string") {
    const num = Number.parseFloat(val.trim().replace(/%$/, ""));
    if (Number.isFinite(num)) {
      return Math.max(0, Math.min(100, num)) / 100;
    }
  }
  throw new Error(`Invalid percentage value: ${JSON.stringify(val)}`);
}

export function parseCoordinate(val: unknown, axisLength: number): number {
  if (typeof val === "number" && Number.isFinite(val)) {
    return val;
  }
  if (typeof val === "string") {
    const trimmed = val.trim();
    if (trimmed.endsWith("%")) {
      return parsePercent(trimmed) * axisLength;
    }
    const stripped = trimmed.replace(/px$/i, "").trim();
    const num = Number.parseFloat(stripped);
    if (Number.isFinite(num)) return num;
  }
  throw new Error(`Invalid coordinate value: ${JSON.stringify(val)}`);
}

/**
 * Resolves a scroll `to` value (number px, "400px", "400", or "50%") into a
 * clamped pixel offset within `[0, maxRange]`.
 */
export function parseScrollTarget(val: unknown, maxRange: number): number {
  const safeMax = Math.max(0, maxRange);
  if (typeof val === "number" && Number.isFinite(val)) {
    return Math.max(0, Math.min(safeMax, val));
  }
  if (typeof val === "string") {
    const trimmed = val.trim();
    if (trimmed.endsWith("%")) {
      return Math.max(0, Math.min(safeMax, parsePercent(trimmed) * safeMax));
    }
    const stripped = trimmed.replace(/px$/i, "").trim();
    const num = Number.parseFloat(stripped);
    if (Number.isFinite(num)) {
      return Math.max(0, Math.min(safeMax, num));
    }
  }
  throw new Error(`Invalid scroll target value: ${JSON.stringify(val)}`);
}

export interface ParsedModifiers {
  mask: number;
  labels: string[];
}

export function parseModifiers(list: unknown): ParsedModifiers {
  let mask = 0;
  const labels: string[] = [];
  if (!Array.isArray(list)) return { mask, labels };
  for (const mod of list) {
    const lower = String(mod).trim().toLowerCase();
    const bit = MODIFIER_BITS[lower];
    if (!bit) {
      throw new Error(`Unknown modifier "${String(mod)}".`);
    }
    if ((mask & bit) === 0) {
      mask |= bit;
      if (bit === 8) labels.push("Shift");
      else if (bit === 4) labels.push("⌘");
      else if (bit === 2) labels.push("Ctrl");
      else if (bit === 1) labels.push("Alt");
    }
  }
  return { mask, labels };
}

export interface ParsedKeySpec {
  key: string;
  code: string;
  keyCode: number;
  text?: string;
  modifiers: number;
  keycapLabels: string[];
}

export function parseKeySpec(
  rawKey: unknown,
  extraModifiers: string[] = []
): ParsedKeySpec {
  if (typeof rawKey !== "string" || rawKey.length === 0) {
    throw new Error(`Invalid key specification: ${JSON.stringify(rawKey)}`);
  }

  let keyPart = rawKey;
  const modNames = Array.isArray(extraModifiers) ? [...extraModifiers] : [];

  if (rawKey.includes("+") && rawKey.length > 1) {
    const parts = rawKey
      .split("+")
      .map((p) => p.trim())
      .filter(Boolean);
    const last = parts.pop();
    if (!last) {
      throw new Error(`Invalid key specification: ${JSON.stringify(rawKey)}`);
    }
    keyPart = last;
    modNames.push(...parts);
  }

  const { mask, labels } = parseModifiers(modNames);
  const lower = keyPart.toLowerCase();
  const known = KEY_DEFINITIONS[lower];

  let def: KeyDefinition;
  if (known) {
    def = { ...known };
  } else if (keyPart.length === 1) {
    const ch = keyPart;
    const isLetter = /^[a-zA-Z]$/.test(ch);
    const isDigit = /^[0-9]$/.test(ch);
    const upper = ch.toUpperCase();
    const shifted = isLetter && ch === upper && ch !== lower;
    const finalMask = shifted ? mask | 8 : mask;
    def = {
      key: ch,
      code: isLetter ? `Key${upper}` : isDigit ? `Digit${ch}` : "",
      keyCode: upper.charCodeAt(0),
      text: (finalMask & (2 | 4 | 1)) === 0 ? ch : undefined,
      label: upper,
      modifiers: finalMask,
    };
  } else {
    throw new Error(`Unsupported key "${rawKey}".`);
  }

  const modifiers = def.modifiers ?? mask;
  const keycapLabels = [...labels, def.label];
  return {
    key: def.key,
    code: def.code,
    keyCode: def.keyCode,
    text: def.text,
    modifiers,
    keycapLabels,
  };
}

export function validateChromeFlags(flags: unknown): string[] {
  if (!Array.isArray(flags)) return [];
  const safe: string[] = [];
  for (const raw of flags) {
    if (typeof raw !== "string") {
      throw new Error(`Invalid chromeFlag entry: ${JSON.stringify(raw)}`);
    }
    const trimmed = raw.trim();
    if (!/^--[a-zA-Z0-9][a-zA-Z0-9_.,:=/-]*$/.test(trimmed)) {
      throw new Error(`Unsafe or malformed Chrome flag: ${JSON.stringify(raw)}`);
    }
    safe.push(trimmed);
  }
  return safe;
}

const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);

/**
 * Deeply clones JSON-compatible data while stripping prototype-pollution keys.
 */
export function stripUnsafeKeys<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map((item) => stripUnsafeKeys(item)) as unknown as T;
  }
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (FORBIDDEN_KEYS.has(k)) continue;
      out[k] = stripUnsafeKeys(v);
    }
    return out as T;
  }
  return value;
}

export interface ValidationResult {
  valid: boolean;
  errors: string[];
  warnings: string[];
}

export interface ValidateOptions {
  label?: string;
  requireUrl?: boolean;
  allowRelativeUrl?: boolean;
  allowEmptySteps?: boolean;
}

export function normalizeScrollbarOption(value: unknown): boolean | undefined {
  if (typeof value === "boolean") return value;
  if (typeof value === "string" && value.trim().length > 0) return true;
  return undefined;
}

export function validateRecordingConfig(
  rawConfig: unknown,
  options: ValidateOptions = {}
): ValidationResult {
  const prefix = options.label ? `${options.label}: ` : "";
  const errors: string[] = [];
  const warnings: string[] = [];

  if (!rawConfig || typeof rawConfig !== "object" || Array.isArray(rawConfig)) {
    return {
      valid: false,
      errors: [`${prefix}recording.json must be a JSON object.`],
      warnings,
    };
  }

  const config = rawConfig as Record<string, unknown>;

  if (config.name !== undefined) {
    if (typeof config.name !== "string") {
      errors.push(`${prefix}"name" must be a string when provided.`);
    } else if (config.name.trim().length > MAX_PROJECT_NAME_LENGTH) {
      errors.push(
        `${prefix}"name" must be at most ${MAX_PROJECT_NAME_LENGTH} characters.`
      );
    }
  }

  if (config.url !== undefined) {
    if (typeof config.url !== "string" || !config.url.trim()) {
      errors.push(`${prefix}"url" must be a non-empty string when provided.`);
    } else {
      try {
        convertSourceUrl(config.url, { allowRelative: Boolean(options.allowRelativeUrl) });
      } catch (err) {
        errors.push(`${prefix}${(err as Error).message}`);
      }
    }
  } else if (options.requireUrl) {
    errors.push(`${prefix}Missing "url" field (or pass --url on the CLI).`);
  }

  if (
    config.fps !== undefined &&
    (typeof config.fps !== "number" || !Number.isFinite(config.fps) || config.fps <= 0 || config.fps > 120)
  ) {
    errors.push(`${prefix}"fps" must be a number between 1 and 120.`);
  }

  if (config.viewport !== undefined) {
    const vp = config.viewport as Record<string, unknown> | null;
    if (!vp || typeof vp !== "object" || Array.isArray(vp)) {
      errors.push(`${prefix}"viewport" must be an object with width and height.`);
    } else {
      if (typeof vp.width !== "number" || !Number.isFinite(vp.width) || vp.width < 100 || vp.width > 3840) {
        errors.push(`${prefix}"viewport.width" must be between 100 and 3840.`);
      }
      if (typeof vp.height !== "number" || !Number.isFinite(vp.height) || vp.height < 100 || vp.height > 2160) {
        errors.push(`${prefix}"viewport.height" must be between 100 and 2160.`);
      }
    }
  }

  if (
    config.dpr !== undefined &&
    (typeof config.dpr !== "number" || !Number.isFinite(config.dpr) || config.dpr <= 0 || config.dpr > 4)
  ) {
    errors.push(`${prefix}"dpr" must be a number between 0.5 and 4.`);
  }

  for (const prefAction of PREFERENCE_ACTIONS) {
    const spec = PREFERENCE_SPECS[prefAction];
    const rawPref = config[spec.configKey];
    if (rawPref !== undefined && !normalizePreferenceValue(prefAction, rawPref)) {
      errors.push(
        `${prefix}"${spec.configKey}" has invalid value ${JSON.stringify(rawPref)} (expected ${spec.values.join(", ")}).`
      );
    }
  }

  if (config.clickEffect !== undefined && typeof config.clickEffect !== "boolean") {
    errors.push(`${prefix}"clickEffect" must be a boolean.`);
  }

  if (config.scrollbar !== undefined) {
    if (typeof config.scrollbar === "string") {
      if (!config.scrollbar.trim()) {
        errors.push(`${prefix}"scrollbar" must be a boolean.`);
      } else {
        warnings.push(
          `${prefix}"scrollbar" selector string is deprecated and treated as true (overlay scrollbars now appear automatically on scrolling containers).`
        );
      }
    } else if (typeof config.scrollbar !== "boolean") {
      errors.push(`${prefix}"scrollbar" must be a boolean.`);
    }
  }

  if (
    config.scrollIntoView !== undefined &&
    !isValidScrollIntoViewOption(config.scrollIntoView)
  ) {
    errors.push(
      `${prefix}"scrollIntoView" must be "smooth", "instant", or a boolean.`
    );
  }

  if (config.cursor !== undefined && typeof config.cursor !== "boolean") {
    if (!config.cursor || typeof config.cursor !== "object" || Array.isArray(config.cursor)) {
      errors.push(`${prefix}"cursor" must be a boolean or an options object.`);
    } else {
      const c = config.cursor as Record<string, unknown>;
      if (c.type !== undefined) {
        try {
          normalizePointerType(c.type);
        } catch (err) {
          errors.push(`${prefix}${(err as Error).message}`);
        }
      }
    }
  }

  if (!Array.isArray(config.steps)) {
    errors.push(`${prefix}must have a "steps" array.`);
  } else {
    if (!options.allowEmptySteps && config.steps.length === 0) {
      errors.push(`${prefix}"steps" array must not be empty.`);
    }

    for (let i = 0; i < config.steps.length; i++) {
      const step = config.steps[i] as Record<string, unknown> | null;
      if (!step || typeof step !== "object" || typeof step.action !== "string") {
        errors.push(`${prefix}step[${i}] is missing a string "action".`);
        continue;
      }
      if (!VALID_ACTIONS.has(step.action)) {
        errors.push(`${prefix}step[${i}] has unsupported action "${step.action}".`);
        continue;
      }
      if (step.enabled !== undefined && typeof step.enabled !== "boolean") {
        errors.push(`${prefix}step[${i}].enabled must be a boolean.`);
      }
      if (step.easing !== undefined && !(String(step.easing) in EASINGS)) {
        errors.push(`${prefix}step[${i}] has unknown easing "${String(step.easing)}".`);
      }
      if (
        step.scrollIntoView !== undefined &&
        !isValidScrollIntoViewOption(step.scrollIntoView)
      ) {
        errors.push(
          `${prefix}step[${i}].scrollIntoView must be "smooth", "instant", or a boolean.`
        );
      }

      const canonical = canonicalizeAction(step.action as StepAction);

      const checkPointerField = (field: string) => {
        const val = step[field];
        if (val !== undefined && val !== false) {
          try {
            normalizePointerType(val);
          } catch (err) {
            errors.push(`${prefix}step[${i}].${field}: ${(err as Error).message}`);
          }
        }
      };

      if (canonical === "setPointer" && step.type !== undefined) {
        checkPointerField("type");
      }
      checkPointerField("pointer");
      checkPointerField("hoverPointer");
      checkPointerField("dragPointer");
      checkPointerField("endPointer");

      if (canonical === "key") {
        try {
          parseKeySpec(step.key, Array.isArray(step.modifiers) ? (step.modifiers as string[]) : []);
        } catch (err) {
          errors.push(`${prefix}step[${i}]: ${(err as Error).message}`);
        }
      }

      if (canonical === "click" || canonical === "moveTo" || canonical === "drag") {
        const hasSel = typeof step.selector === "string" && step.selector.trim().length > 0;
        const hasXY = step.x !== undefined && step.y !== undefined;
        if (!hasSel && !hasXY) {
          warnings.push(
            `${prefix}step[${i}] (${canonical}) needs either a "selector" or both "x" and "y".`
          );
        }
      }

      if (
        (canonical === "focus" ||
          canonical === "type" ||
          canonical === "changeInput" ||
          canonical === "select" ||
          canonical === "resize") &&
        (typeof step.selector !== "string" || !step.selector.trim())
      ) {
        warnings.push(`${prefix}step[${i}] (${canonical}) requires a "selector".`);
      }

      if (canonical === "type" && typeof step.text !== "string") {
        errors.push(`${prefix}step[${i}] (type) requires a string "text".`);
      }

      if (canonical === "scroll") {
        const hasTo = step.to !== undefined;
        const hasBy = step.by !== undefined;
        const hasSel = typeof step.selector === "string" && step.selector.trim().length > 0;
        if (!hasTo && !hasBy && !hasSel) {
          warnings.push(`${prefix}step[${i}] (scroll) requires "to", "by", or a "selector".`);
        }
        if (
          step.block !== undefined &&
          !SCROLL_LOGICAL_POSITION_SET.has(String(step.block))
        ) {
          errors.push(
            `${prefix}step[${i}] (scroll) has invalid "block" value "${String(step.block)}" (expected start, center, end, or nearest).`
          );
        }
        if (
          step.inline !== undefined &&
          !SCROLL_LOGICAL_POSITION_SET.has(String(step.inline))
        ) {
          errors.push(
            `${prefix}step[${i}] (scroll) has invalid "inline" value "${String(step.inline)}" (expected start, center, end, or nearest).`
          );
        }
      }

      if (isPreferenceAction(canonical)) {
        const spec = PREFERENCE_SPECS[canonical];
        if (step.value !== undefined && !normalizePreferenceValue(canonical, step.value)) {
          errors.push(
            `${prefix}step[${i}] (${canonical}) has invalid "value" ${JSON.stringify(step.value)} (expected ${spec.values.join(", ")}).`
          );
        }
        if (
          step.showNotification !== undefined &&
          typeof step.showNotification !== "boolean"
        ) {
          errors.push(
            `${prefix}step[${i}] (${canonical}).showNotification must be a boolean.`
          );
        }
      }

      if (canonical === "eval" && typeof step.expression !== "string") {
        errors.push(`${prefix}step[${i}] (eval) requires a string "expression".`);
      }
    }
  }

  if (config.style !== undefined) {
    if (typeof config.style !== "string") {
      errors.push(`${prefix}"style" must be a string.`);
    } else if (config.style.length > MAX_INJECTED_CODE_CHARS) {
      errors.push(
        `${prefix}"style" exceeds the maximum length of ${MAX_INJECTED_CODE_CHARS} characters.`
      );
    }
  }

  if (config.script !== undefined) {
    if (typeof config.script !== "string") {
      errors.push(`${prefix}"script" must be a string.`);
    } else if (config.script.length > MAX_INJECTED_CODE_CHARS) {
      errors.push(
        `${prefix}"script" exceeds the maximum length of ${MAX_INJECTED_CODE_CHARS} characters.`
      );
    }
  }

  if (config.scriptType !== undefined) {
    if (typeof config.scriptType !== "string" || !SCRIPT_INJECTION_TYPE_SET.has(config.scriptType)) {
      errors.push(
        `${prefix}"scriptType" must be "blocking" or "module".`
      );
    }
  }

  if (config.chromeFlags !== undefined) {
    try {
      validateChromeFlags(config.chromeFlags);
    } catch (err) {
      errors.push(`${prefix}${(err as Error).message}`);
    }
  }

  return {
    valid: errors.length === 0,
    errors,
    warnings,
  };
}

export function assertValidRecordingConfig(
  config: unknown,
  options: ValidateOptions = {}
): asserts config is RecordingConfig {
  const result = validateRecordingConfig(config, options);
  if (!result.valid) {
    throw new Error(result.errors.join("\n"));
  }
}

function pruneUndefined<T>(obj: T): T {
  if (Array.isArray(obj)) {
    return obj.map((item) => pruneUndefined(item)) as unknown as T;
  }
  if (obj !== null && typeof obj === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
      if (v === undefined) continue;
      if (typeof v === "string" && v === "" && k !== "text" && k !== "value" && k !== "expression") {
        continue;
      }
      if (Array.isArray(v) && v.length === 0 && k !== "steps") {
        continue;
      }
      out[k] = pruneUndefined(v);
    }
    return out as T;
  }
  return obj;
}

/**
 * Produces a clean, deterministic, portable recording.json object with `name` and `url` first.
 */
export function buildPortableRecordingObject(config: RecordingConfig): RecordingConfig {
  const ordered: Record<string, unknown> = {};

  if (typeof config.$schema === "string" && config.$schema.trim()) {
    ordered.$schema = config.$schema.trim();
  }
  if (config.name && config.name.trim()) {
    ordered.name = config.name.trim();
  }
  if (config.url && config.url.trim()) {
    ordered.url = config.url.trim();
  }
  if (config.fps !== undefined) ordered.fps = config.fps;
  if (config.viewport) {
    ordered.viewport = {
      width: Math.round(config.viewport.width),
      height: Math.round(config.viewport.height),
    };
  }
  if (config.dpr !== undefined && config.dpr !== DEFAULT_DPR) {
    ordered.dpr = config.dpr;
  }
  for (const prefAction of PREFERENCE_ACTIONS) {
    const spec = PREFERENCE_SPECS[prefAction];
    const rawVal = config[spec.configKey];
    const normalizedVal = normalizePreferenceValue(prefAction, rawVal);
    if (normalizedVal && normalizedVal !== spec.initialDefaultValue) {
      ordered[spec.configKey] = normalizedVal;
    }
  }
  if (config.cursor !== undefined) {
    if (typeof config.cursor === "boolean") {
      ordered.cursor = config.cursor;
    } else {
      const c = pruneUndefined({ ...config.cursor });
      const keys = Object.keys(c);
      if (keys.length === 1 && keys[0] === "enabled") {
        ordered.cursor = Boolean(c.enabled);
      } else {
        ordered.cursor = c;
      }
    }
  }
  if (config.clickEffect !== undefined) ordered.clickEffect = config.clickEffect;
  if (config.showKeys) ordered.showKeys = true;
  if (normalizeScrollbarOption(config.scrollbar) === true) ordered.scrollbar = true;
  if (config.scroller?.trim()) ordered.scroller = config.scroller.trim();
  if (config.axis && config.axis !== "auto") ordered.axis = config.axis;
  const resolvedConfigSiv = resolveScrollIntoViewMode(undefined, config.scrollIntoView);
  if (resolvedConfigSiv !== "smooth") {
    ordered.scrollIntoView = resolvedConfigSiv;
  }
  if (config.hide && config.hide.length > 0) {
    ordered.hide = config.hide.map((s) => s.trim()).filter(Boolean);
  }
  if (config.waitFor?.trim()) ordered.waitFor = config.waitFor.trim();
  if (config.waitBeforeStart !== undefined && config.waitBeforeStart !== 300) {
    ordered.waitBeforeStart = config.waitBeforeStart;
  }
  if (typeof config.style === "string" && config.style.trim()) {
    ordered.style = config.style;
  }
  if (typeof config.script === "string" && config.script.trim()) {
    ordered.script = config.script;
    if (config.scriptType === "module") {
      ordered.scriptType = "module";
    }
  }
  if (config.interceptAlert) ordered.interceptAlert = true;
  if (config.interceptAlert && config.alertOrigin?.trim()) {
    ordered.alertOrigin = config.alertOrigin.trim();
  }
  if (config.chromeFlags && config.chromeFlags.length > 0) {
    ordered.chromeFlags = config.chromeFlags.map((f) => f.trim()).filter(Boolean);
  }

  ordered.steps = config.steps.map((step) => {
    const copy = { ...step } as Record<string, unknown>;
    delete copy.clickEffect;
    if (copy.enabled === true) {
      delete copy.enabled;
    }
    if (copy.showNotification === false) {
      delete copy.showNotification;
    }
    return pruneUndefined(copy);
  }) as unknown as RecordingStep[];

  return pruneUndefined(ordered) as unknown as RecordingConfig;
}

export function serializeRecordingConfig(config: RecordingConfig): string {
  return JSON.stringify(buildPortableRecordingObject(config), null, 2) + "\n";
}

export interface ParsedImportResult {
  config: RecordingConfig;
  warnings: string[];
  urlConvertedNote?: string;
}

export function parseImportedRecordingJson(rawText: string): ParsedImportResult {
  if (rawText.length > MAX_IMPORT_BYTES) {
    throw new Error("JSON file exceeds the 2 MB size limit.");
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch (err) {
    throw new Error(`Invalid JSON syntax: ${(err as Error).message}`);
  }

  const sanitized = stripUnsafeKeys(parsed);
  const validation = validateRecordingConfig(sanitized, {
    allowEmptySteps: true,
    allowRelativeUrl: true,
  });

  if (!validation.valid) {
    throw new Error(validation.errors.join("\n"));
  }

  const cfg = sanitized as RecordingConfig;
  let urlConvertedNote: string | undefined;

  if (typeof cfg.name === "string") {
    const trimmedName = cfg.name.trim();
    if (trimmedName) {
      cfg.name = trimmedName;
    } else {
      delete cfg.name;
    }
  }

  if (cfg.url) {
    const conv = convertSourceUrl(cfg.url, { allowRelative: true });
    cfg.url = conv.url;
  }

  const cfgRecord = cfg as unknown as Record<string, unknown>;
  for (const prefAction of PREFERENCE_ACTIONS) {
    const spec = PREFERENCE_SPECS[prefAction];
    if (cfgRecord[spec.configKey] !== undefined) {
      const normalizedVal = normalizePreferenceValue(prefAction, cfgRecord[spec.configKey]);
      if (normalizedVal) {
        cfgRecord[spec.configKey] = normalizedVal;
      } else {
        delete cfgRecord[spec.configKey];
      }
    }
  }

  const normalizedScrollbar = normalizeScrollbarOption(cfg.scrollbar);
  if (normalizedScrollbar === true) {
    cfg.scrollbar = true;
  } else {
    delete cfg.scrollbar;
  }

  if (cfg.scrollIntoView !== undefined) {
    const resolvedConfigSiv = resolveScrollIntoViewMode(undefined, cfg.scrollIntoView);
    if (resolvedConfigSiv === "smooth") {
      delete cfg.scrollIntoView;
    } else {
      cfg.scrollIntoView = resolvedConfigSiv;
    }
  }

  if (typeof cfg.style === "string" && !cfg.style.trim()) {
    delete cfg.style;
  }
  if (typeof cfg.script === "string" && !cfg.script.trim()) {
    delete cfg.script;
  }
  if (!cfg.script || cfg.scriptType === "blocking") {
    delete cfg.scriptType;
  }

  // Canonicalize step action aliases on import so the editor shows consistent action types
  // and strip legacy per-step clickEffect overrides (clickEffect is a global recording setting).
  cfg.steps = cfg.steps.map((step) => {
    const copy = {
      ...step,
      action: canonicalizeAction(step.action),
    } as Record<string, unknown>;
    delete copy.clickEffect;
    if (copy.enabled === true) {
      delete copy.enabled;
    }
    if (copy.showNotification === false) {
      delete copy.showNotification;
    }
    return copy;
  }) as unknown as RecordingStep[];

  return {
    config: {
      fps: DEFAULT_FPS,
      viewport: { width: DEFAULT_WIDTH, height: DEFAULT_HEIGHT },
      cursor: true,
      clickEffect: true,
      ...cfg,
    },
    warnings: validation.warnings,
    urlConvertedNote,
  };
}
