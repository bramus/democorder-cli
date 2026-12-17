import {
  DEFAULT_PREFERENCE_STEP_DURATION_MS,
  formatPreferenceNotificationText,
  getPreferenceStepDurationMs,
} from "./preferences.js";
import type { CanonicalAction, RecordingConfig, RecordingStep } from "./types.js";
import { canonicalizeAction, isFocusedElementSelector, isStepEnabled } from "./validation.js";

export type ActionCategory =
  | "pointer"
  | "keyboard"
  | "scroll"
  | "preferences"
  | "timeline";

export interface ActionMeta {
  action: CanonicalAction;
  label: string;
  shortLabel: string;
  category: ActionCategory;
  description: string;
  color: string;
}

export const ACTION_CATEGORIES: readonly { id: ActionCategory; label: string }[] = [
  { id: "pointer", label: "Pointer" },
  { id: "keyboard", label: "Keyboard & Forms" },
  { id: "scroll", label: "Scroll & Layout" },
  { id: "preferences", label: "User Preferences" },
  { id: "timeline", label: "Timeline & Page" },
] as const;

export const ACTION_CATALOG: Record<CanonicalAction, ActionMeta> = {
  click: {
    action: "click",
    label: "Click",
    shortLabel: "Click",
    category: "pointer",
    description: "Move the cursor to an element or coordinates and click.",
    color: "var(--cat-pointer)",
  },
  moveTo: {
    action: "moveTo",
    label: "Move / Hover",
    shortLabel: "Move",
    category: "pointer",
    description: "Glide the cursor to an element or point without clicking.",
    color: "var(--cat-pointer)",
  },
  drag: {
    action: "drag",
    label: "Drag",
    shortLabel: "Drag",
    category: "pointer",
    description: "Press and drag linearly, along waypoints, on a track, or in a circle.",
    color: "var(--cat-pointer)",
  },
  setPointer: {
    action: "setPointer",
    label: "Set Pointer",
    shortLabel: "Pointer",
    category: "pointer",
    description: "Switch the cursor icon or toggle cursor visibility.",
    color: "var(--cat-pointer)",
  },
  type: {
    action: "type",
    label: "Type Text",
    shortLabel: "Type",
    category: "keyboard",
    description: "Focus an input and type characters with natural cadence.",
    color: "var(--cat-keyboard)",
  },
  key: {
    action: "key",
    label: "Press Key",
    shortLabel: "Key",
    category: "keyboard",
    description: "Press a keyboard key or shortcut (optionally showing the keycap HUD).",
    color: "var(--cat-keyboard)",
  },
  changeInput: {
    action: "changeInput",
    label: "Change Input",
    shortLabel: "Input",
    category: "keyboard",
    description: "Animate a range slider smoothly, focus & type a text/number value, or toggle a checkbox.",
    color: "var(--cat-keyboard)",
  },
  select: {
    action: "select",
    label: "Select Option",
    shortLabel: "Select",
    category: "keyboard",
    description: "Pick an option in a <select> (visually opens base-select pickers).",
    color: "var(--cat-keyboard)",
  },
  focus: {
    action: "focus",
    label: "Focus Element",
    shortLabel: "Focus",
    category: "keyboard",
    description: "Programmatically focus an element via CSS selector.",
    color: "var(--cat-keyboard)",
  },
  blur: {
    action: "blur",
    label: "Blur Active",
    shortLabel: "Blur",
    category: "keyboard",
    description: "Remove focus from the currently active element.",
    color: "var(--cat-keyboard)",
  },
  scroll: {
    action: "scroll",
    label: "Scroll",
    shortLabel: "Scroll",
    category: "scroll",
    description: "Smoothly scroll the page or a container to an offset, percentage, or element.",
    color: "var(--cat-scroll)",
  },
  wheel: {
    action: "wheel",
    label: "Mouse Wheel",
    shortLabel: "Wheel",
    category: "scroll",
    description: "Dispatch smooth native wheel events at an element or coordinate.",
    color: "var(--cat-scroll)",
  },
  resize: {
    action: "resize",
    label: "Resize Element",
    shortLabel: "Resize",
    category: "scroll",
    description: "Animate an element's inline/block size while dragging its corner.",
    color: "var(--cat-scroll)",
  },
  setColorScheme: {
    action: "setColorScheme",
    label: "Color Scheme",
    shortLabel: "Theme",
    category: "preferences",
    description: "Switch emulated prefers-color-scheme between light and dark.",
    color: "var(--cat-preferences)",
  },
  setReducedMotion: {
    action: "setReducedMotion",
    label: "Reduced Motion",
    shortLabel: "Motion",
    category: "preferences",
    description: "Switch emulated prefers-reduced-motion between no-preference and reduce.",
    color: "var(--cat-preferences)",
  },
  setForcedColors: {
    action: "setForcedColors",
    label: "Forced Colors",
    shortLabel: "Forced Colors",
    category: "preferences",
    description: "Switch emulated forced-colors between none and active.",
    color: "var(--cat-preferences)",
  },
  setContrast: {
    action: "setContrast",
    label: "Contrast",
    shortLabel: "Contrast",
    category: "preferences",
    description: "Switch emulated prefers-contrast (no-preference, more, less, or custom).",
    color: "var(--cat-preferences)",
  },
  setReducedTransparency: {
    action: "setReducedTransparency",
    label: "Reduced Transparency",
    shortLabel: "Transparency",
    category: "preferences",
    description: "Switch emulated prefers-reduced-transparency between no-preference and reduce.",
    color: "var(--cat-preferences)",
  },
  wait: {
    action: "wait",
    label: "Wait",
    shortLabel: "Wait",
    category: "timeline",
    description: "Hold the recording for a duration to let animations settle.",
    color: "var(--cat-timeline)",
  },
  poster: {
    action: "poster",
    label: "Capture Poster",
    shortLabel: "Poster",
    category: "timeline",
    description: "Capture the current frame as the output .avif poster image.",
    color: "var(--cat-timeline)",
  },
  eval: {
    action: "eval",
    label: "Execute JavaScript",
    shortLabel: "Execute JS",
    category: "timeline",
    description: "Execute JavaScript inside the target demo page.",
    color: "var(--cat-timeline)",
  },
};

export const ACTION_LIST: readonly ActionMeta[] = Object.values(ACTION_CATALOG);

export function createDefaultStep(
  action: CanonicalAction,
  viewport = { width: 960, height: 720 }
): RecordingStep {
  const cx = Math.round(viewport.width / 2);
  const cy = Math.round(viewport.height / 2);

  switch (action) {
    case "wait":
      return { action: "wait", duration: 600 };
    case "click":
      return { action: "click", x: cx, y: cy, pointer: "pointer", duration: 400 };
    case "moveTo":
      return { action: "moveTo", x: cx, y: cy, duration: 350, easing: "easeInOutCubic" };
    case "drag":
      return {
        action: "drag",
        x: Math.round(viewport.width * 0.35),
        y: cy,
        deltaX: Math.round(viewport.width * 0.3),
        deltaY: 0,
        hoverPointer: "grab",
        dragPointer: "grabbing",
        duration: 900,
        easing: "easeInOutCubic",
      };
    case "setPointer":
      return { action: "setPointer", type: "default", visible: true, duration: 150 };
    case "type":
      return { action: "type", selector: "input", text: "Hello CSS", charDelay: 65, duration: 300 };
    case "key":
      return { action: "key", key: "Tab", duration: 450 };
    case "changeInput":
      return { action: "changeInput", selector: 'input[type="range"]', value: 75, animate: true, duration: 900 };
    case "select":
      return { action: "select", selector: "select", index: 1, duration: 450 };
    case "focus":
      return { action: "focus", selector: "button", moveTo: false, duration: 250 };
    case "blur":
      return { action: "blur", duration: 200 };
    case "scroll":
      return { action: "scroll", axis: "auto", to: "100%", duration: 1600, easing: "easeInOutCubic" };
    case "wheel":
      return { action: "wheel", x: cx, y: cy, deltaY: 360, duration: 800, easing: "easeInOutCubic" };
    case "resize":
      return { action: "resize", selector: ".resizable", width: 420, duration: 900, easing: "easeInOutCubic" };
    case "setColorScheme":
      return { action: "setColorScheme", value: "dark", duration: DEFAULT_PREFERENCE_STEP_DURATION_MS };
    case "setReducedMotion":
      return { action: "setReducedMotion", value: "reduce", duration: DEFAULT_PREFERENCE_STEP_DURATION_MS };
    case "setForcedColors":
      return { action: "setForcedColors", value: "active", duration: DEFAULT_PREFERENCE_STEP_DURATION_MS };
    case "setContrast":
      return { action: "setContrast", value: "more", duration: DEFAULT_PREFERENCE_STEP_DURATION_MS };
    case "setReducedTransparency":
      return {
        action: "setReducedTransparency",
        value: "reduce",
        duration: DEFAULT_PREFERENCE_STEP_DURATION_MS,
      };
    case "poster":
      return { action: "poster" };
    case "eval":
      return { action: "eval", expression: "/* custom page JS */" };
  }
}

export function estimateStepDurationMs(step: RecordingStep): number {
  const action = canonicalizeAction(step.action);
  switch (action) {
    case "wait":
      return Math.max(16, Number((step as { duration?: number }).duration ?? 500));
    case "poster":
      return 33;
    case "setPointer":
      return Math.max(50, Number((step as { duration?: number }).duration ?? 0));
    case "moveTo": {
      const s = step as { duration?: number; holdDuration?: number };
      return (s.duration ?? 350) + (s.holdDuration ?? 0);
    }
    case "click": {
      const s = step as {
        moveDuration?: number;
        holdBeforePress?: number;
        pressDuration?: number;
        duration?: number;
        waitForNavigation?: boolean;
      };
      return (
        (s.moveDuration ?? 300) +
        (s.holdBeforePress ?? 0) +
        (s.pressDuration ?? 80) +
        (s.duration ?? (s.waitForNavigation ? 900 : 240))
      );
    }
    case "drag": {
      const s = step as {
        moveDuration?: number;
        holdBeforePress?: number;
        duration?: number;
        releaseDuration?: number;
      };
      return (
        (s.moveDuration ?? 320) +
        (s.holdBeforePress ?? 0) +
        60 +
        (s.duration ?? 1000) +
        (s.releaseDuration ?? 160)
      );
    }
    case "focus": {
      const s = step as { moveTo?: boolean; moveDuration?: number; duration?: number };
      return (s.moveTo !== false ? (s.moveDuration ?? 300) : 0) + (s.duration ?? 220);
    }
    case "blur":
      return Number((step as { duration?: number }).duration ?? 180);
    case "type": {
      const s = step as {
        selector?: string;
        click?: boolean;
        moveDuration?: number;
        text?: string;
        charDelay?: number;
        duration?: number;
      };
      const hasTargetSelector =
        typeof s.selector === "string" &&
        s.selector.trim().length > 0 &&
        !isFocusedElementSelector(s.selector);
      const move = hasTargetSelector
        ? (s.moveDuration ?? 300) + (s.click !== false ? 260 : 60)
        : 0;
      const chars = (s.text?.length ?? 0) * (s.charDelay ?? 65);
      return move + chars + (s.duration ?? 250);
    }
    case "changeInput": {
      const s = step as {
        value?: string | number | boolean;
        animate?: boolean;
        moveTo?: boolean;
        moveDuration?: number;
        charDelay?: number;
        duration?: number;
      };
      const move = s.moveTo !== false ? (s.moveDuration ?? 300) : 0;
      const strVal = typeof s.value === "string" ? s.value : null;
      const chars =
        strVal !== null && s.animate !== false
          ? Math.max(1, strVal.length) * (s.charDelay ?? 65) + 180
          : 120;
      return move + chars + (s.duration ?? (s.animate !== false && strVal === null ? 900 : 300));
    }
    case "select": {
      const s = step as { moveDuration?: number; duration?: number };
      return (s.moveDuration ?? 300) + 280 + (s.duration ?? 350);
    }
    case "key": {
      const s = step as { repeat?: number; repeatDelay?: number; duration?: number };
      const repeat = Math.max(1, s.repeat ?? 1);
      const dur = s.duration ?? 360;
      const repDelay = s.repeatDelay ?? dur;
      return (repeat - 1) * repDelay + dur;
    }
    case "scroll": {
      const s = step as { duration?: number; releaseDuration?: number };
      return (s.duration ?? 1200) + (s.releaseDuration ?? 0);
    }
    case "wheel": {
      const s = step as { moveTo?: boolean; moveDuration?: number; duration?: number };
      return (s.moveTo !== false ? (s.moveDuration ?? 240) : 0) + (s.duration ?? 800);
    }
    case "resize": {
      const s = step as { moveDuration?: number; duration?: number; releaseDuration?: number };
      return (s.moveDuration ?? 280) + (s.duration ?? 900) + (s.releaseDuration ?? 180);
    }
    case "setColorScheme":
    case "setReducedMotion":
    case "setForcedColors":
    case "setContrast":
    case "setReducedTransparency":
      return getPreferenceStepDurationMs(
        step as { duration?: number; showNotification?: boolean }
      );
    case "eval":
      return Math.max(50, Number((step as { duration?: number }).duration ?? 0));
  }
}

export function estimateTotalDurationMs(config: RecordingConfig): number {
  return config.steps.reduce(
    (acc, step) => (isStepEnabled(step) ? acc + estimateStepDurationMs(step) : acc),
    0
  );
}

export function formatDuration(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)}ms`;
  return `${(ms / 1000).toFixed(ms >= 10000 ? 1 : 2)}s`;
}

function formatTarget(step: {
  selector?: string;
  x?: number | string;
  y?: number | string;
}): string {
  if (step.selector?.trim()) return step.selector.trim();
  if (step.x !== undefined && step.y !== undefined) {
    return `(${step.x}, ${step.y})`;
  }
  return "unset target";
}

export function summarizeStep(step: RecordingStep): string {
  const action = canonicalizeAction(step.action);
  switch (action) {
    case "wait":
      return `${(step as { duration?: number }).duration ?? 500}ms`;
    case "poster":
      return "Save frame as .avif poster";
    case "setPointer": {
      const s = step as { type?: string; visible?: boolean };
      const vis = s.visible === false ? " (hidden)" : "";
      return `${s.type ?? "default"}${vis}`;
    }
    case "moveTo":
      return formatTarget(step as { selector?: string; x?: number | string; y?: number | string });
    case "click":
      return formatTarget(step as { selector?: string; x?: number | string; y?: number | string });
    case "drag": {
      const s = step as {
        selector?: string;
        x?: number | string;
        y?: number | string;
        pattern?: string;
        radiusX?: number;
        radiusY?: number;
        radius?: number;
        waypoints?: unknown[];
        deltaX?: number;
        deltaY?: number;
        toX?: number | string;
        toY?: number | string;
        toSelector?: string;
        track?: string;
        to?: number | string;
      };
      if (s.pattern === "circle") {
        const rx = s.radiusX ?? s.radius ?? 90;
        const ry = s.radiusY ?? s.radius ?? 80;
        return `Circle ${rx}×${ry} @ ${formatTarget(s)}`;
      }
      if (Array.isArray(s.waypoints) && s.waypoints.length > 0) {
        return `${s.waypoints.length} waypoints @ ${formatTarget(s)}`;
      }
      if (s.track) {
        return `${s.track} → ${s.to ?? "50%"}`;
      }
      if (s.toSelector) {
        return `${formatTarget(s)} → ${s.toSelector}`;
      }
      if (s.toX !== undefined || s.toY !== undefined) {
        return `${formatTarget(s)} → (${s.toX ?? "·"}, ${s.toY ?? "·"})`;
      }
      return `${formatTarget(s)} Δ(${s.deltaX ?? 0}, ${s.deltaY ?? 0})`;
    }
    case "focus":
      return (step as { selector?: string }).selector || "selector";
    case "blur":
      return "Active element";
    case "type": {
      const s = step as { text?: string; selector?: string };
      const preview = s.text && s.text.length > 24 ? `${s.text.slice(0, 24)}…` : (s.text ?? "");
      const sel = typeof s.selector === "string" ? s.selector.trim() : "";
      return `"${preview}"${sel ? ` → ${sel}` : ""}`;
    }
    case "changeInput": {
      const s = step as { selector?: string; value?: unknown };
      return `${s.selector || "input"} = ${String(s.value ?? "")}`;
    }
    case "select": {
      const s = step as { selector?: string; value?: string; index?: number; values?: string[] };
      const chosen =
        s.values?.join(", ") ?? (s.value !== undefined ? s.value : `#${s.index ?? 0}`);
      return `${s.selector || "select"} → ${chosen}`;
    }
    case "key": {
      const s = step as { key?: string; modifiers?: string[]; repeat?: number };
      const mods = s.modifiers?.length ? `${s.modifiers.join("+")}+` : "";
      const rep = s.repeat && s.repeat > 1 ? ` ×${s.repeat}` : "";
      return `${mods}${s.key ?? ""}${rep}`;
    }
    case "scroll": {
      const s = step as {
        target?: string;
        axis?: string;
        to?: number | string;
        by?: number;
        selector?: string;
      };
      const container = s.target ? `${s.target} ` : "";
      const axisPrefix = s.axis && s.axis !== "auto" ? `${s.axis} ` : "";
      if (typeof s.selector === "string") {
        return `${container}${axisPrefix}to ${s.selector.trim() || "element"}`;
      }
      const toDisplay =
        typeof s.to === "number" ? `${s.to}px` : (s.to ?? "100%");
      const dest = s.by !== undefined ? `by ${s.by}px` : `to ${toDisplay}`;
      return `${container}${axisPrefix}${dest}`;
    }
    case "wheel": {
      const s = step as { deltaX?: number; deltaY?: number };
      return `Δ(${s.deltaX ?? 0}, ${s.deltaY ?? 0})`;
    }
    case "resize": {
      const s = step as { selector?: string; width?: number; height?: number };
      const dims = [
        s.width !== undefined ? `w:${s.width}` : "",
        s.height !== undefined ? `h:${s.height}` : "",
      ]
        .filter(Boolean)
        .join(" ");
      return `${s.selector || "element"} ${dims}`;
    }
    case "setColorScheme":
    case "setReducedMotion":
    case "setForcedColors":
    case "setContrast":
    case "setReducedTransparency":
      return formatPreferenceNotificationText(
        action,
        (step as { value?: unknown }).value
      );
    case "eval": {
      const expr = ((step as { expression?: string }).expression ?? "")
        .replace(/\s+/g, " ")
        .trim();
      return expr.length > 36 ? `${expr.slice(0, 36)}…` : expr || "JavaScript";
    }
  }
}

const UNSAFE_CSS_SELECTOR_RE = /[{}<>;"\n\r]/;

/**
 * Builds the `@supports (appearance: base-select)` CSS rule needed so `<select>`
 * controls and their `::picker(select)` popups render in-page instead of as an
 * OS-native popup window.
 *
 * - Returns `""` when no `select` steps exist or all of them set `enforceBaseSelect: false`.
 * - Enforces globally on `select, select::picker(select)` when all `select` steps opt in
 *   (the default, since `enforceBaseSelect` defaults to `true`).
 * - When some `select` steps opt in and others opt out (`enforceBaseSelect: false`),
 *   scopes enforcement to the opted-in steps' selectors.
 */
export function buildBaseSelectEnforcementCss(
  steps: readonly RecordingStep[]
): string {
  const selectSteps = steps.filter(
    (step) => isStepEnabled(step) && canonicalizeAction(step.action) === "select"
  ) as Array<{ selector?: string; enforceBaseSelect?: boolean }>;

  if (selectSteps.length === 0) return "";

  const enforced = selectSteps.filter((s) => s.enforceBaseSelect !== false);
  if (enforced.length === 0) return "";

  const hasOptOut = selectSteps.some((s) => s.enforceBaseSelect === false);
  if (!hasOptOut) {
    return (
      "@supports (appearance: base-select) {\n" +
      "  select,\n" +
      "  select::picker(select) {\n" +
      "    appearance: base-select !important;\n" +
      "  }\n" +
      "}"
    );
  }

  const scopedSelectors: string[] = [];
  const seen = new Set<string>();
  for (const step of enforced) {
    const raw = typeof step.selector === "string" ? step.selector.trim() : "";
    if (!raw || raw.toLowerCase() === "select") {
      return (
        "@supports (appearance: base-select) {\n" +
        "  select,\n" +
        "  select::picker(select) {\n" +
        "    appearance: base-select !important;\n" +
        "  }\n" +
        "}"
      );
    }
    if (UNSAFE_CSS_SELECTOR_RE.test(raw)) continue;
    if (seen.has(raw)) continue;
    seen.add(raw);
    scopedSelectors.push(raw, `${raw}::picker(select)`);
  }

  if (scopedSelectors.length === 0) return "";

  return (
    "@supports (appearance: base-select) {\n" +
    `  ${scopedSelectors.join(",\n  ")} {\n` +
    "    appearance: base-select !important;\n" +
    "  }\n" +
    "}"
  );
}
