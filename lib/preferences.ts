import type {
  ColorScheme,
  ContrastPreference,
  ForcedColors,
  PreferenceAction,
  ReducedMotion,
  ReducedTransparency,
} from "./types.js";

export type MediaFeatureName =
  | "prefers-color-scheme"
  | "prefers-reduced-motion"
  | "forced-colors"
  | "prefers-contrast"
  | "prefers-reduced-transparency";

export type PreferenceValue =
  | ColorScheme
  | ReducedMotion
  | ForcedColors
  | ContrastPreference
  | ReducedTransparency;

export interface PreferenceOptionMeta {
  readonly value: string;
  readonly label: string;
}

export interface EmulatedPreferences {
  colorScheme: ColorScheme;
  reducedMotion: ReducedMotion;
  forcedColors: ForcedColors;
  contrast: ContrastPreference;
  reducedTransparency: ReducedTransparency;
}

export interface PreferenceActionSpec {
  readonly action: PreferenceAction;
  readonly configKey: keyof EmulatedPreferences;
  readonly feature: MediaFeatureName;
  readonly settingLabel: string;
  readonly legend: string;
  readonly fieldLabel: string;
  readonly initialDefaultValue: PreferenceValue;
  readonly defaultValue: PreferenceValue;
  readonly values: readonly string[];
  readonly options: readonly PreferenceOptionMeta[];
}

export const DEFAULT_EMULATED_PREFERENCES: Readonly<EmulatedPreferences> = {
  colorScheme: "light",
  reducedMotion: "no-preference",
  forcedColors: "none",
  contrast: "no-preference",
  reducedTransparency: "no-preference",
};

export const PREFERENCE_NOTIFICATION_TITLE = "Applied user preference";
export const PREFERENCE_NOTIFICATION_HUD_ID = "__record_pref_hud";
export const PREFERENCE_NOTIFICATION_TITLE_ATTR = "data-dc-pref-title";
export const PREFERENCE_NOTIFICATION_VALUE_ATTR = "data-dc-pref-value";

export const DEFAULT_PREFERENCE_DURATION_MS = 400;
export const DEFAULT_PREFERENCE_STEP_DURATION_MS = 600;
export const DEFAULT_PREFERENCE_NOTIFICATION_DURATION_MS = 1500;

export const COLOR_SCHEMES: readonly ColorScheme[] = ["light", "dark"] as const;
export const REDUCED_MOTION_VALUES: readonly ReducedMotion[] = [
  "no-preference",
  "reduce",
] as const;
export const FORCED_COLORS_VALUES: readonly ForcedColors[] = ["none", "active"] as const;
export const CONTRAST_PREFERENCE_VALUES: readonly ContrastPreference[] = [
  "no-preference",
  "more",
  "less",
  "custom",
] as const;
export const REDUCED_TRANSPARENCY_VALUES: readonly ReducedTransparency[] = [
  "no-preference",
  "reduce",
] as const;

export const PREFERENCE_SPECS: Record<PreferenceAction, PreferenceActionSpec> = {
  setColorScheme: {
    action: "setColorScheme",
    configKey: "colorScheme",
    feature: "prefers-color-scheme",
    settingLabel: "Color scheme",
    legend: "Emulated Color Scheme",
    fieldLabel: "Scheme",
    initialDefaultValue: "light",
    defaultValue: "dark",
    values: COLOR_SCHEMES,
    options: [
      { value: "light", label: "Light" },
      { value: "dark", label: "Dark" },
    ],
  },
  setReducedMotion: {
    action: "setReducedMotion",
    configKey: "reducedMotion",
    feature: "prefers-reduced-motion",
    settingLabel: "Reduced motion",
    legend: "Emulated Reduced Motion",
    fieldLabel: "Motion",
    initialDefaultValue: "no-preference",
    defaultValue: "reduce",
    values: REDUCED_MOTION_VALUES,
    options: [
      { value: "no-preference", label: "No preference" },
      { value: "reduce", label: "Reduce" },
    ],
  },
  setForcedColors: {
    action: "setForcedColors",
    configKey: "forcedColors",
    feature: "forced-colors",
    settingLabel: "Forced colors",
    legend: "Emulated Forced Colors",
    fieldLabel: "Forced colors",
    initialDefaultValue: "none",
    defaultValue: "active",
    values: FORCED_COLORS_VALUES,
    options: [
      { value: "none", label: "None" },
      { value: "active", label: "Active" },
    ],
  },
  setContrast: {
    action: "setContrast",
    configKey: "contrast",
    feature: "prefers-contrast",
    settingLabel: "Contrast",
    legend: "Emulated Contrast",
    fieldLabel: "Contrast",
    initialDefaultValue: "no-preference",
    defaultValue: "more",
    values: CONTRAST_PREFERENCE_VALUES,
    options: [
      { value: "no-preference", label: "No preference" },
      { value: "more", label: "More" },
      { value: "less", label: "Less" },
      { value: "custom", label: "Custom" },
    ],
  },
  setReducedTransparency: {
    action: "setReducedTransparency",
    configKey: "reducedTransparency",
    feature: "prefers-reduced-transparency",
    settingLabel: "Reduced transparency",
    legend: "Emulated Reduced Transparency",
    fieldLabel: "Transparency",
    initialDefaultValue: "no-preference",
    defaultValue: "reduce",
    values: REDUCED_TRANSPARENCY_VALUES,
    options: [
      { value: "no-preference", label: "No preference" },
      { value: "reduce", label: "Reduce" },
    ],
  },
};

export const PREFERENCE_ACTIONS: readonly PreferenceAction[] = Object.keys(
  PREFERENCE_SPECS
) as PreferenceAction[];

const PREFERENCE_ACTION_SET = new Set<string>(PREFERENCE_ACTIONS);

export function isPreferenceAction(action: string): action is PreferenceAction {
  return PREFERENCE_ACTION_SET.has(action);
}

export function normalizePreferenceValue(
  action: PreferenceAction,
  raw: unknown
): PreferenceValue | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim().toLowerCase();
  const spec = PREFERENCE_SPECS[action];
  return spec.values.includes(trimmed) ? (trimmed as PreferenceValue) : null;
}

export function resolvePreferenceValue(
  action: PreferenceAction,
  raw: unknown
): PreferenceValue {
  return normalizePreferenceValue(action, raw) ?? PREFERENCE_SPECS[action].defaultValue;
}

export function normalizeEmulatedPreferences(
  raw?: Partial<Record<keyof EmulatedPreferences, unknown>> | null
): EmulatedPreferences {
  const src = raw && typeof raw === "object" ? raw : {};
  return {
    colorScheme:
      (normalizePreferenceValue("setColorScheme", src.colorScheme) as ColorScheme | null) ??
      DEFAULT_EMULATED_PREFERENCES.colorScheme,
    reducedMotion:
      (normalizePreferenceValue("setReducedMotion", src.reducedMotion) as ReducedMotion | null) ??
      DEFAULT_EMULATED_PREFERENCES.reducedMotion,
    forcedColors:
      (normalizePreferenceValue("setForcedColors", src.forcedColors) as ForcedColors | null) ??
      DEFAULT_EMULATED_PREFERENCES.forcedColors,
    contrast:
      (normalizePreferenceValue("setContrast", src.contrast) as ContrastPreference | null) ??
      DEFAULT_EMULATED_PREFERENCES.contrast,
    reducedTransparency:
      (normalizePreferenceValue(
        "setReducedTransparency",
        src.reducedTransparency
      ) as ReducedTransparency | null) ?? DEFAULT_EMULATED_PREFERENCES.reducedTransparency,
  };
}

export function getInitialEmulatedPreferences(
  config?: Partial<Record<keyof EmulatedPreferences, unknown>> | null
): EmulatedPreferences {
  return normalizeEmulatedPreferences(config);
}

export function applyPreferenceActionToState(
  prefs: EmulatedPreferences,
  action: PreferenceAction,
  rawValue: unknown
): EmulatedPreferences {
  const spec = PREFERENCE_SPECS[action];
  const value = resolvePreferenceValue(action, rawValue);
  return {
    ...prefs,
    [spec.configKey]: value,
  };
}

export function emulatedPreferencesToMediaFeatures(
  prefs: EmulatedPreferences
): Record<MediaFeatureName, string> {
  return {
    "prefers-color-scheme": prefs.colorScheme,
    "prefers-reduced-motion": prefs.reducedMotion,
    "forced-colors": prefs.forcedColors,
    "prefers-contrast": prefs.contrast,
    "prefers-reduced-transparency": prefs.reducedTransparency,
  };
}

export function areEmulatedPreferencesEqual(
  a: EmulatedPreferences,
  b: EmulatedPreferences
): boolean {
  return (
    a.colorScheme === b.colorScheme &&
    a.reducedMotion === b.reducedMotion &&
    a.forcedColors === b.forcedColors &&
    a.contrast === b.contrast &&
    a.reducedTransparency === b.reducedTransparency
  );
}

export function hasNonDefaultEmulatedPreferences(prefs: EmulatedPreferences): boolean {
  return !areEmulatedPreferencesEqual(prefs, DEFAULT_EMULATED_PREFERENCES);
}

export function formatPreferenceNotificationText(
  action: PreferenceAction,
  rawValue: unknown
): string {
  const spec = PREFERENCE_SPECS[action];
  const value = resolvePreferenceValue(action, rawValue);
  return `${spec.feature}: ${value}`;
}

export function getPreferenceStepDurationMs(step: {
  duration?: number;
  showNotification?: boolean;
}): number {
  if (typeof step.duration === "number" && Number.isFinite(step.duration)) {
    return Math.max(0, step.duration);
  }
  return step.showNotification
    ? DEFAULT_PREFERENCE_NOTIFICATION_DURATION_MS
    : DEFAULT_PREFERENCE_DURATION_MS;
}

export function computePreferenceNotificationTiming(holdMs: number): {
  visibleMs: number;
  exitMs: number;
} {
  const safeHold = Number.isFinite(holdMs) ? Math.max(0, holdMs) : 0;
  if (safeHold <= 0) {
    return { visibleMs: 0, exitMs: 0 };
  }
  const exitMs = Math.min(200, Math.round(safeHold * 0.25));
  const visibleMs = Math.max(0, safeHold - exitMs);
  return { visibleMs, exitMs };
}

export interface PreferenceNotificationCssOptions {
  position?: "fixed" | "absolute";
  important?: boolean;
  respectReducedMotion?: boolean;
}

/**
 * Generates consistent CSS for the top-centered user-preference notification bar
 * rendered identically by both `democorder-cli` (`#__record_pref_hud`) and
 * `democorder-studio` (`.sim-pref-hud`).
 */
export function buildPreferenceNotificationCss(
  selector: string,
  options: PreferenceNotificationCssOptions = {}
): string {
  const pos = options.position ?? "fixed";
  const imp = options.important ? " !important" : "";
  const titleSel = `${selector} > [${PREFERENCE_NOTIFICATION_TITLE_ATTR}]`;
  const valueSel = `${selector} > [${PREFERENCE_NOTIFICATION_VALUE_ATTR}]`;

  const lines: string[] = [
    `${selector} {`,
    ...(options.important ? [`  all: initial${imp};`] : []),
    `  position: ${pos}${imp};`,
    `  top: 20px${imp};`,
    `  left: 50%${imp};`,
    `  z-index: 2147483646${imp};`,
    `  display: flex${imp};`,
    `  flex-direction: column${imp};`,
    `  align-items: center${imp};`,
    `  justify-content: center${imp};`,
    `  gap: 4px${imp};`,
    `  box-sizing: border-box${imp};`,
    `  width: max-content${imp};`,
    `  max-width: calc(100% - 32px)${imp};`,
    `  padding: 12px 24px 14px${imp};`,
    `  margin: 0${imp};`,
    `  border-radius: 14px${imp};`,
    `  border: 1px solid rgb(255 255 255 / 0.16)${imp};`,
    `  background: rgb(0 0 0 / 0.78)${imp};`,
    `  backdrop-filter: blur(10px)${imp};`,
    `  -webkit-backdrop-filter: blur(10px)${imp};`,
    `  color: #ffffff${imp};`,
    `  text-align: center${imp};`,
    `  box-shadow: 0 12px 32px rgb(0 0 0 / 0.34), 0 2px 8px rgb(0 0 0 / 0.2)${imp};`,
    `  pointer-events: none${imp};`,
    `  user-select: none${imp};`,
    `  forced-color-adjust: none${imp};`,
    `  opacity: 0${imp};`,
    `  transform: translate3d(-50%, -18px, 0) scale(0.94)${imp};`,
    `  transition: opacity 180ms ease-in, transform 180ms cubic-bezier(0.4, 0, 1, 1)${imp};`,
    `  will-change: transform, opacity${imp};`,
    `}`,
    `${selector}[data-visible="true"] {`,
    `  opacity: 1${imp};`,
    `  transform: translate3d(-50%, 0, 0) scale(1)${imp};`,
    `  transition: opacity 180ms ease-out, transform 220ms cubic-bezier(0.16, 1, 0.3, 1)${imp};`,
    `}`,
    `${titleSel} {`,
    ...(options.important ? [`  all: initial${imp};`] : []),
    `  display: block${imp};`,
    `  font-family: 'Google Sans Flex', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif${imp};`,
    `  font-size: 12px${imp};`,
    `  font-weight: 500${imp};`,
    `  line-height: 1.25${imp};`,
    `  letter-spacing: 0.01em${imp};`,
    `  color: rgb(255 255 255 / 0.76)${imp};`,
    `  text-align: center${imp};`,
    `  forced-color-adjust: none${imp};`,
    `}`,
    `${valueSel} {`,
    ...(options.important ? [`  all: initial${imp};`] : []),
    `  display: block${imp};`,
    `  font-family: 'Google Sans Code', ui-monospace, SFMono-Regular, Menlo, Consolas, monospace${imp};`,
    `  font-size: 22px${imp};`,
    `  font-weight: 700${imp};`,
    `  line-height: 1.25${imp};`,
    `  letter-spacing: -0.01em${imp};`,
    `  color: #ffffff${imp};`,
    `  text-align: center${imp};`,
    `  text-wrap: balance${imp};`,
    `  overflow-wrap: anywhere${imp};`,
    `  forced-color-adjust: none${imp};`,
    `}`,
  ];

  if (options.respectReducedMotion) {
    lines.push(
      `@media (prefers-reduced-motion: reduce) {`,
      `  ${selector} {`,
      `    transform: translate3d(-50%, 0, 0) scale(1)${imp};`,
      `    transition: opacity 100ms ease${imp};`,
      `  }`,
      `  ${selector}[data-visible="true"] {`,
      `    transform: translate3d(-50%, 0, 0) scale(1)${imp};`,
      `    transition: opacity 100ms ease${imp};`,
      `  }`,
      `}`
    );
  }

  return lines.join("\n");
}
