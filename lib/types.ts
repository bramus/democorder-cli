/**
 * Virtual cursor icon shape rendered on the top-layer overlay.
 */
export type PointerType =
  | "default"
  | "pointer"
  | "grab"
  | "grabbing"
  | "text"
  | "ew-resize"
  | "ns-resize"
  | "move"
  | "none";

/**
 * Timing easing curve used for pointer glides, drags, scrolls, sliders, and resizes.
 */
export type EasingName =
  | "linear"
  | "easeInOutCubic"
  | "easeInOutQuad"
  | "easeOutCubic"
  | "easeInCubic"
  | "easeOutQuad"
  | "easeInQuad";

/**
 * Reference point on a target element's bounding box when targeting by CSS selector.
 */
export type AnchorPoint =
  | "center"
  | "top-left"
  | "top"
  | "top-right"
  | "left"
  | "right"
  | "bottom-left"
  | "bottom"
  | "bottom-right";

/**
 * Scroll or drag-track axis. `"auto"` detects whether the container scrolls horizontally or vertically.
 */
export type ScrollAxis = "auto" | "vertical" | "horizontal" | "inline" | "block";

/**
 * Logical alignment used when scrolling an element into view (`scroll` with `selector`).
 */
export type ScrollLogicalPosition = "start" | "center" | "end" | "nearest";

/**
 * Controls how an out-of-view target element is scrolled into view before interacting with it.
 * - `"smooth"` (or `true`): smoothly scroll ancestor containers when out of view (no-op when already visible).
 * - `"instant"`: jump immediately into view without animation.
 * - `false`: do not scroll the element into view.
 */
export type ScrollIntoViewMode = "smooth" | "instant" | boolean;

/** Normalized `scrollIntoView` mode after applying recording/step defaults. */
export type ResolvedScrollIntoViewMode = "smooth" | "instant" | false;

/** Emulated `prefers-color-scheme` media feature value. */
export type ColorScheme = "light" | "dark";

/** Emulated `prefers-reduced-motion` media feature value. */
export type ReducedMotion = "no-preference" | "reduce";

/** Emulated `forced-colors` media feature value. */
export type ForcedColors = "none" | "active";

/** Emulated `prefers-contrast` media feature value. */
export type ContrastPreference = "no-preference" | "more" | "less" | "custom";

/** Emulated `prefers-reduced-transparency` media feature value. */
export type ReducedTransparency = "no-preference" | "reduce";

/** Execution mode for head-injected `<script>` code. */
export type ScriptInjectionType = "blocking" | "module";

/** Mouse button used for click steps. */
export type MouseButton = "left" | "middle" | "right";

/** Input modality used for drag steps (`"mouse"` or `"touch"`). */
export type DragInputMode = "mouse" | "touch";

/**
 * Viewport coordinate in pixels (e.g. `420` or `"420px"`) or percentage of the viewport axis (e.g. `"50%"`).
 */
export type CoordinateValue = number | string;

/**
 * Relative drag waypoint delta, as a `[dx, dy]` tuple or `{ dx, dy }` / `{ deltaX, deltaY }` object.
 */
export type Waypoint =
  | [number, number]
  | {
      dx?: number;
      dy?: number;
      deltaX?: number;
      deltaY?: number;
    };

/**
 * Browser viewport dimensions in CSS pixels.
 */
export interface ViewportConfig {
  /**
   * Viewport width in CSS pixels.
   * @default 960
   * @minimum 100
   * @maximum 3840
   */
  width: number;
  /**
   * Viewport height in CSS pixels.
   * @default 720
   * @minimum 100
   * @maximum 2160
   */
  height: number;
}

/**
 * Virtual cursor configuration object.
 */
export interface CursorObjectConfig {
  /**
   * Enable the virtual cursor overlay.
   * @default true
   */
  enabled?: boolean;
  /** Initial cursor X coordinate in CSS pixels. */
  startX?: number;
  /** Initial cursor Y coordinate in CSS pixels. */
  startY?: number;
  /**
   * Whether the cursor starts visible on frame 0.
   * @default true
   */
  visible?: boolean;
  /**
   * Initial cursor shape.
   * @default "default"
   */
  type?: PointerType;
}

/**
 * Enable/disable the virtual cursor (`boolean`) or configure its initial position, visibility, and shape.
 */
export type CursorConfig = boolean | CursorObjectConfig;

/** Canonical action names that emulate CSS user-preference media features. */
export type PreferenceAction =
  | "setColorScheme"
  | "setReducedMotion"
  | "setForcedColors"
  | "setContrast"
  | "setReducedTransparency";

/** Canonical timeline step action names. */
export type CanonicalAction =
  | "wait"
  | "click"
  | "moveTo"
  | "drag"
  | "setPointer"
  | "type"
  | "key"
  | "changeInput"
  | "select"
  | "focus"
  | "blur"
  | "scroll"
  | "wheel"
  | "resize"
  | PreferenceAction
  | "poster"
  | "eval";

/** Supported legacy/shorthand action aliases accepted by the validator and CLI. */
export type ActionAlias =
  | "setCursor"
  | "pointer"
  | "move"
  | "hover"
  | "clickAndDrag"
  | "setValue"
  | "changeSelect"
  | "keystroke"
  | "pressKey";

/** Any valid step action name (canonical or alias). */
export type StepAction = CanonicalAction | ActionAlias;

export interface StepCommonFields {
  /**
   * Whether this step executes during playback and recording. Set to `false` to temporarily skip a step without deleting it.
   * @default true
   */
  enabled?: boolean;
}

export interface PointTargetFields extends StepCommonFields {
  /** CSS selector of the target element (supports deep Shadow DOM / iframe `>>>` combinators). */
  selector?: string;
  /** Optional CSS selector for an `<iframe>` containing the target element. */
  frame?: string;
  /** Optional CSS pseudo-element to target on the matched element (e.g. `"::scroll-button(right)"`). */
  pseudo?: string;
  /**
   * Reference point on the target element's bounding box.
   * @default "center"
   */
  anchor?: AnchorPoint;
  /**
   * Horizontal pixel offset applied after resolving `anchor`.
   * @default 0
   */
  offsetX?: number;
  /**
   * Vertical pixel offset applied after resolving `anchor`.
   * @default 0
   */
  offsetY?: number;
  /**
   * Scroll the matched element into view before resolving its coordinates.
   * `"smooth"` (or `true`) smoothly scrolls out-of-view targets; `"instant"` jumps immediately; `false` disables scrolling.
   * Inherits the recording's top-level `scrollIntoView` setting when omitted (default `"smooth"`).
   */
  scrollIntoView?: ScrollIntoViewMode;
  /** Explicit viewport X coordinate (pixels or `"50%"`) when not targeting by `selector`. */
  x?: CoordinateValue;
  /** Explicit viewport Y coordinate (pixels or `"50%"`) when not targeting by `selector`. */
  y?: CoordinateValue;
}

/** Pause the timeline for a fixed duration. */
export interface WaitStep extends StepCommonFields {
  action: "wait";
  /**
   * Duration to wait in milliseconds.
   * @default 1000
   * @minimum 0
   */
  duration?: number;
}

/** Capture the lossless poster frame (`.avif`) at this exact point in the timeline. */
export interface PosterStep extends StepCommonFields {
  action: "poster";
}

/** Change the virtual cursor shape or toggle its visibility. */
export interface SetPointerStep extends StepCommonFields {
  action: "setPointer" | "setCursor" | "pointer";
  /** Cursor icon shape to display. */
  type?: PointerType;
  /** Show (`true`) or hide (`false`) the virtual cursor. */
  visible?: boolean;
  /**
   * Optional settle duration after updating the pointer in milliseconds.
   * @default 0
   * @minimum 0
   */
  duration?: number;
}

/** Smoothly move the virtual cursor to an element or viewport coordinate without clicking. */
export interface MoveToStep extends PointTargetFields {
  action: "moveTo" | "move" | "hover";
  /** Cursor shape to use while moving and hovering. */
  pointer?: PointerType;
  /**
   * Movement duration in milliseconds.
   * @default 600
   * @minimum 0
   */
  duration?: number;
  /**
   * Easing curve for cursor motion.
   * @default "easeInOutCubic"
   */
  easing?: EasingName;
  /**
   * Optional hover pause after arriving in milliseconds.
   * @default 0
   * @minimum 0
   */
  holdDuration?: number;
}

/** Move the virtual cursor to an element or coordinate and click it. */
export interface ClickStep extends PointTargetFields {
  action: "click";
  /**
   * Cursor shape shown when arriving at the click target.
   * @default "pointer"
   */
  pointer?: PointerType;
  /**
   * Restore the previous cursor shape after clicking.
   * @default true
   */
  restorePointer?: boolean;
  /**
   * Duration of the cursor glide to the target in milliseconds.
   * @default 500
   * @minimum 0
   */
  moveDuration?: number;
  /**
   * Easing curve for the cursor glide.
   * @default "easeInOutCubic"
   */
  easing?: EasingName;
  /**
   * Pause after arriving before pressing the mouse button in milliseconds.
   * @default 80
   * @minimum 0
   */
  holdBeforePress?: number;
  /**
   * Mouse button to click.
   * @default "left"
   */
  button?: MouseButton;
  /**
   * Number of clicks (`2` for double-click).
   * @default 1
   * @minimum 1
   */
  clickCount?: number;
  /** Optional modifier keys held during the click (e.g. `["Shift"]`, `["Meta"]`). */
  modifiers?: string[];
  /**
   * Duration the mouse button stays pressed in milliseconds.
   * @default 90
   * @minimum 0
   */
  pressDuration?: number;
  /**
   * Post-click settle duration in milliseconds.
   * @default 400
   * @minimum 0
   */
  duration?: number;
  /**
   * Wait for a cross-document navigation to finish after clicking.
   * @default false
   */
  waitForNavigation?: boolean;
}

/** Press and drag linearly, to a target element, along waypoints, along a track, or in a circle. */
export interface DragStep extends PointTargetFields {
  action: "drag" | "clickAndDrag";
  /** Horizontal drag distance in pixels (relative drag mode). */
  deltaX?: number;
  /** Vertical drag distance in pixels (relative drag mode). */
  deltaY?: number;
  /** Destination viewport X coordinate (pixels or `"50%"`). */
  toX?: CoordinateValue;
  /** Destination viewport Y coordinate (pixels or `"50%"`). */
  toY?: CoordinateValue;
  /** CSS selector of the drop-target element. */
  toSelector?: string;
  /** Optional CSS selector for an `<iframe>` containing `toSelector`. */
  toFrame?: string;
  /**
   * Anchor point on `toSelector`.
   * @default "center"
   */
  toAnchor?: AnchorPoint;
  /** Horizontal pixel offset on `toSelector`. */
  toOffsetX?: number;
  /** Vertical pixel offset on `toSelector`. */
  toOffsetY?: number;
  /** CSS selector of a track/slider element to drag along. */
  track?: string;
  /** Position along `track` (percentage string like `"75%"` or numeric pixel offset). */
  to?: number | string;
  /**
   * Axis for `track` drags.
   * @default "auto"
   */
  axis?: ScrollAxis;
  /** Set to `"circle"` to drag along a circular or elliptical path. */
  pattern?: "circle";
  /** Circle radius in pixels when `pattern` is `"circle"`. */
  radius?: number;
  /** Horizontal ellipse radius in pixels when `pattern` is `"circle"`. */
  radiusX?: number;
  /** Vertical ellipse radius in pixels when `pattern` is `"circle"`. */
  radiusY?: number;
  /**
   * Number of revolutions when `pattern` is `"circle"`.
   * @default 1
   */
  loops?: number;
  /**
   * Starting angle in degrees when `pattern` is `"circle"`.
   * @default 0
   */
  startAngle?: number;
  /**
   * Direction of rotation when `pattern` is `"circle"`.
   * @default true
   */
  clockwise?: boolean;
  /** Optional organic pointer jitter amplitude in pixels during circular drags. */
  jitter?: number;
  /** Optional jitter frequency for circular drags. */
  jitterFreq?: number;
  /** Optional horizontal jitter frequency for circular drags. */
  jitterFreqX?: number;
  /** Optional vertical jitter frequency for circular drags. */
  jitterFreqY?: number;
  /** Ordered list of relative `[dx, dy]` or `{ dx, dy }` segments for multi-segment drags. */
  waypoints?: Waypoint[];
  /**
   * Input modality (`"mouse"` or `"touch"`).
   * @default "mouse"
   */
  input?: DragInputMode;
  /**
   * Preserve CSS `scroll-snap` during touch/mouse drags instead of temporarily disabling it.
   * @default false
   */
  keepSnap?: boolean;
  /** Cursor shape while hovering before pressing (`false` keeps current cursor). */
  hoverPointer?: PointerType | false;
  /** Cursor shape while dragging (`false` keeps current cursor). */
  dragPointer?: PointerType | false;
  /** Cursor shape after releasing (`false` keeps current cursor). */
  endPointer?: PointerType | false;
  /**
   * Duration to move the cursor to the drag start point in milliseconds.
   * @default 450
   * @minimum 0
   */
  moveDuration?: number;
  /**
   * Pause before pressing down at the start point in milliseconds.
   * @default 90
   * @minimum 0
   */
  holdBeforePress?: number;
  /**
   * Active drag duration in milliseconds.
   * @default 900
   * @minimum 0
   */
  duration?: number;
  /**
   * Easing curve for the drag motion.
   * @default "easeInOutCubic"
   */
  easing?: EasingName;
  /**
   * Settle duration after releasing the drag in milliseconds.
   * @default 300
   * @minimum 0
   */
  releaseDuration?: number;
}

/** Focus an element via CSS selector (optionally gliding the cursor to it). */
export interface FocusStep extends PointTargetFields {
  action: "focus";
  /** CSS selector of the element to focus. */
  selector: string;
  /**
   * Glide the virtual cursor to the element before focusing.
   * @default false
   */
  moveTo?: boolean;
  /** Cursor shape while moving to the element. */
  pointer?: PointerType;
  /** Restore previous cursor shape after focusing. */
  restorePointer?: boolean;
  /**
   * Cursor glide duration in milliseconds when `moveTo` is `true`.
   * @default 300
   * @minimum 0
   */
  moveDuration?: number;
  /**
   * Easing curve for the cursor glide.
   * @default "easeInOutCubic"
   */
  easing?: EasingName;
  /**
   * Settle duration after focusing in milliseconds.
   * @default 250
   * @minimum 0
   */
  duration?: number;
}

/** Remove focus from whichever element is currently active. */
export interface BlurStep extends StepCommonFields {
  action: "blur";
  /**
   * Settle duration after blurring in milliseconds.
   * @default 200
   * @minimum 0
   */
  duration?: number;
}

/** Type text character-by-character into an input or editable element. */
export interface TypeStep extends PointTargetFields {
  action: "type";
  /** Text to type into the element. */
  text: string;
  /**
   * Click the element to focus it before typing (skipped when `selector` is `"$0"`).
   * @default true
   */
  click?: boolean;
  /**
   * Clear any existing value before typing.
   * @default false
   */
  clear?: boolean;
  /**
   * Delay between keystrokes in milliseconds.
   * @default 55
   * @minimum 0
   */
  charDelay?: number;
  /**
   * Cursor shape when moving to the input.
   * @default "text"
   */
  pointer?: PointerType;
  /**
   * Restore previous cursor shape after typing.
   * @default true
   */
  restorePointer?: boolean;
  /**
   * Cursor glide duration in milliseconds.
   * @default 300
   * @minimum 0
   */
  moveDuration?: number;
  /**
   * Easing curve for the cursor glide.
   * @default "easeInOutCubic"
   */
  easing?: EasingName;
  /**
   * Post-typing settle duration in milliseconds.
   * @default 300
   * @minimum 0
   */
  duration?: number;
}

/** Animate a range slider, type into a text/number input, or toggle a checkbox/radio. */
export interface ChangeInputStep extends PointTargetFields {
  action: "changeInput" | "setValue";
  /** CSS selector of the target `<input>` or `<textarea>` element. */
  selector: string;
  /** New value to set (string, number for sliders/numeric inputs, or boolean for checkboxes). */
  value: string | number | boolean;
  /**
   * Smoothly animate numeric/range transitions instead of jumping immediately.
   * @default true
   */
  animate?: boolean;
  /**
   * Per-character typing delay in milliseconds for text inputs.
   * @default 55
   * @minimum 0
   */
  charDelay?: number;
  /**
   * Easing curve for range slider animations and cursor glides.
   * @default "easeInOutCubic"
   */
  easing?: EasingName;
  /**
   * Move the virtual cursor to the input before changing it.
   * @default true
   */
  moveTo?: boolean;
  /**
   * Cursor glide duration in milliseconds.
   * @default 300
   * @minimum 0
   */
  moveDuration?: number;
  /** Cursor shape while hovering the input. */
  hoverPointer?: PointerType;
  /** Cursor shape while dragging a range slider thumb. */
  dragPointer?: PointerType;
  /** Cursor shape after finishing the change. */
  endPointer?: PointerType;
  /**
   * Animation or settle duration in milliseconds.
   * @default 700
   * @minimum 0
   */
  duration?: number;
  /**
   * Blur the input after updating its value.
   * @default false
   */
  blur?: boolean;
}

/** Select an option in a `<select>` element (visually opening `appearance: base-select` pickers). */
export interface SelectStep extends PointTargetFields {
  action: "select" | "changeSelect";
  /** CSS selector of the target `<select>` element. */
  selector: string;
  /** Option `value` attribute or visible label text to select. */
  value?: string;
  /** Zero-based option index to select. */
  index?: number;
  /** Array of option values for `<select multiple>`. */
  values?: string[];
  /**
   * Visually open the picker, hover the target option, and click it (rather than setting `.value` silently).
   * @default true
   */
  interactive?: boolean;
  /**
   * Inject `appearance: base-select` so the native dropdown renders inside the captured viewport.
   * @default true
   */
  enforceBaseSelect?: boolean;
  /**
   * Cursor shape used while interacting with the select.
   * @default "pointer"
   */
  pointer?: PointerType;
  /**
   * Cursor glide duration in milliseconds.
   * @default 300
   * @minimum 0
   */
  moveDuration?: number;
  /**
   * Easing curve for cursor movement.
   * @default "easeInOutCubic"
   */
  easing?: EasingName;
  /**
   * Pause after opening the picker in milliseconds.
   * @default 350
   * @minimum 0
   */
  openDuration?: number;
  /**
   * Duration to move the cursor to the chosen `<option>` in milliseconds.
   * @default 350
   * @minimum 0
   */
  optionMoveDuration?: number;
  /**
   * Pause while hovering the chosen `<option>` before clicking in milliseconds.
   * @default 250
   * @minimum 0
   */
  optionHoverDuration?: number;
  /**
   * Post-selection settle duration in milliseconds.
   * @default 350
   * @minimum 0
   */
  duration?: number;
}

/** Dispatch a keyboard key or shortcut (optionally showing the keycap HUD). */
export interface KeyStep extends StepCommonFields {
  action: "key" | "keystroke" | "pressKey";
  /** Key name or shortcut string (e.g. `"Enter"`, `"ArrowRight"`, `"Tab"`, `"Cmd+K"`). */
  key: string;
  /** Optional modifier keys held with `key` (e.g. `["Shift"]`, `["Meta"]`, `["Control"]`, `["Alt"]`). */
  modifiers?: string[];
  /** Custom label to display on the keycap HUD instead of the inferred keycap text. */
  label?: string;
  /** Override top-level `showKeys` to show (`true`) or hide (`false`) the keycap HUD for this step. */
  showKey?: boolean;
  /**
   * Number of times to press the key.
   * @default 1
   * @minimum 1
   */
  repeat?: number;
  /**
   * Delay between repeated key presses in milliseconds.
   * @default 150
   * @minimum 0
   */
  repeatDelay?: number;
  /**
   * Post-keystroke settle duration in milliseconds.
   * @default 350
   * @minimum 0
   */
  duration?: number;
}

/** Smoothly scroll the document or a scrollable container to an offset, by a delta, or to an element. */
export interface ScrollStep extends StepCommonFields {
  action: "scroll";
  /** CSS selector of the scroll container, or `"rootScroller"` for the document root scroller. */
  target?: string;
  /** Optional CSS selector for an `<iframe>` containing `target` or `selector`. */
  frame?: string;
  /**
   * Scroll axis (`"auto"` picks the scrollable axis automatically).
   * @default "auto"
   */
  axis?: ScrollAxis;
  /** Absolute scroll offset in pixels (e.g. `600`, `"600px"`) or percentage of max scroll (e.g. `"50%"`). */
  to?: number | string;
  /** Relative scroll delta in pixels (positive scrolls forward, negative scrolls backward). */
  by?: number;
  /** CSS selector of a target element to scroll into view. */
  selector?: string;
  /**
   * Block-axis alignment when scrolling to `selector`.
   * @default "center"
   */
  block?: ScrollLogicalPosition;
  /**
   * Inline-axis alignment when scrolling to `selector`.
   * @default "center"
   */
  inline?: ScrollLogicalPosition;
  /**
   * Keep CSS `scroll-snap` active during programmatic scrolling.
   * @default false
   */
  keepSnap?: boolean;
  /**
   * Scroll animation duration in milliseconds.
   * @default 1200
   * @minimum 0
   */
  duration?: number;
  /**
   * Easing curve for the scroll animation.
   * @default "easeInOutCubic"
   */
  easing?: EasingName;
  /**
   * Post-scroll settle duration in milliseconds (lets snap/momentum settle).
   * @default 300
   * @minimum 0
   */
  releaseDuration?: number;
}

/** Dispatch real mouse-wheel events at an element or viewport coordinate. */
export interface WheelStep extends PointTargetFields {
  action: "wheel";
  /**
   * Total horizontal wheel delta in pixels.
   * @default 0
   */
  deltaX?: number;
  /**
   * Total vertical wheel delta in pixels.
   * @default 0
   */
  deltaY?: number;
  /** Cursor shape while wheeling. */
  pointer?: PointerType;
  /**
   * Move the virtual cursor to the target point before dispatching wheel events.
   * @default true
   */
  moveTo?: boolean;
  /**
   * Cursor glide duration in milliseconds.
   * @default 300
   * @minimum 0
   */
  moveDuration?: number;
  /**
   * Total duration over which wheel events are streamed in milliseconds.
   * @default 800
   * @minimum 0
   */
  duration?: number;
  /**
   * Easing curve distributing the wheel delta over `duration`.
   * @default "easeInOutCubic"
   */
  easing?: EasingName;
}

/** Smoothly drag-resize an element's width and/or height. */
export interface ResizeStep extends StepCommonFields {
  action: "resize";
  /** CSS selector of the resizable element. */
  selector: string;
  /** Optional CSS selector for an `<iframe>` containing `selector`. */
  frame?: string;
  /**
   * Scroll the matched element into view before resolving its coordinates.
   * Inherits the recording's top-level `scrollIntoView` setting when omitted (default `"smooth"`).
   */
  scrollIntoView?: ScrollIntoViewMode;
  /** Target width in CSS pixels. */
  width?: number;
  /** Target height in CSS pixels. */
  height?: number;
  /**
   * Duration to move the cursor to the resize handle in milliseconds.
   * @default 450
   * @minimum 0
   */
  moveDuration?: number;
  /**
   * Resize animation duration in milliseconds.
   * @default 900
   * @minimum 0
   */
  duration?: number;
  /**
   * Easing curve for the resize animation.
   * @default "easeInOutCubic"
   */
  easing?: EasingName;
  /**
   * Settle duration after releasing the resize handle in milliseconds.
   * @default 300
   * @minimum 0
   */
  releaseDuration?: number;
}

/** Switch the emulated `prefers-color-scheme` media feature mid-recording. */
export interface SetColorSchemeStep extends StepCommonFields {
  action: "setColorScheme";
  /** Target color scheme (`"light"` or `"dark"`). */
  value: ColorScheme;
  /**
   * Display a brief top notification banner showing the media-feature change.
   * @default false
   */
  showNotification?: boolean;
  /**
   * Settle duration after switching preference in milliseconds (defaults to `2000` when `showNotification` is `true`, otherwise `500`).
   * @minimum 0
   */
  duration?: number;
}

/** Switch the emulated `prefers-reduced-motion` media feature mid-recording. */
export interface SetReducedMotionStep extends StepCommonFields {
  action: "setReducedMotion";
  /** Target reduced-motion setting (`"no-preference"` or `"reduce"`). */
  value: ReducedMotion;
  /**
   * Display a brief top notification banner showing the media-feature change.
   * @default false
   */
  showNotification?: boolean;
  /**
   * Settle duration after switching preference in milliseconds (defaults to `2000` when `showNotification` is `true`, otherwise `500`).
   * @minimum 0
   */
  duration?: number;
}

/** Switch the emulated `forced-colors` media feature mid-recording. */
export interface SetForcedColorsStep extends StepCommonFields {
  action: "setForcedColors";
  /** Target forced-colors setting (`"none"` or `"active"`). */
  value: ForcedColors;
  /**
   * Display a brief top notification banner showing the media-feature change.
   * @default false
   */
  showNotification?: boolean;
  /**
   * Settle duration after switching preference in milliseconds (defaults to `2000` when `showNotification` is `true`, otherwise `500`).
   * @minimum 0
   */
  duration?: number;
}

/** Switch the emulated `prefers-contrast` media feature mid-recording. */
export interface SetContrastStep extends StepCommonFields {
  action: "setContrast";
  /** Target contrast setting (`"no-preference"`, `"more"`, `"less"`, or `"custom"`). */
  value: ContrastPreference;
  /**
   * Display a brief top notification banner showing the media-feature change.
   * @default false
   */
  showNotification?: boolean;
  /**
   * Settle duration after switching preference in milliseconds (defaults to `2000` when `showNotification` is `true`, otherwise `500`).
   * @minimum 0
   */
  duration?: number;
}

/** Switch the emulated `prefers-reduced-transparency` media feature mid-recording. */
export interface SetReducedTransparencyStep extends StepCommonFields {
  action: "setReducedTransparency";
  /** Target reduced-transparency setting (`"no-preference"` or `"reduce"`). */
  value: ReducedTransparency;
  /**
   * Display a brief top notification banner showing the media-feature change.
   * @default false
   */
  showNotification?: boolean;
  /**
   * Settle duration after switching preference in milliseconds (defaults to `2000` when `showNotification` is `true`, otherwise `500`).
   * @minimum 0
   */
  duration?: number;
}

export type PreferenceStep =
  | SetColorSchemeStep
  | SetReducedMotionStep
  | SetForcedColorsStep
  | SetContrastStep
  | SetReducedTransparencyStep;

/** Evaluate arbitrary JavaScript inside the demo page (awaited by two animation frames). */
export interface EvalStep extends StepCommonFields {
  action: "eval";
  /** JavaScript expression or statement body to evaluate in the page context. */
  expression: string;
  /**
   * Await the returned Promise if `expression` resolves asynchronously.
   * @default true
   */
  awaitPromise?: boolean;
  /**
   * Post-evaluation settle duration in milliseconds.
   * @default 0
   * @minimum 0
   */
  duration?: number;
}

export type RecordingStep =
  | WaitStep
  | PosterStep
  | SetPointerStep
  | MoveToStep
  | ClickStep
  | DragStep
  | FocusStep
  | BlurStep
  | TypeStep
  | ChangeInputStep
  | SelectStep
  | KeyStep
  | ScrollStep
  | WheelStep
  | ResizeStep
  | PreferenceStep
  | EvalStep;

/**
 * Root configuration object for a Democorder `recording.json` file.
 */
export interface RecordingConfig {
  /** Optional JSON Schema URL for editor autocomplete and validation (e.g. `"https://democorder.app/schema/recording.schema.json"`). */
  $schema?: string;
  /** Human-readable recording name (also used to derive default output filenames). */
  name?: string;
  /** Target demo URL to load and record (CodePen 2.0 URLs are automatically resolved to `*.codepen.dev` behind the scenes). */
  url?: string;
  /**
   * Output video frame rate in frames per second.
   * @default 60
   * @minimum 1
   * @maximum 120
   */
  fps?: number;
  /** Browser viewport dimensions in CSS pixels (defaults to `960 × 720`). */
  viewport?: ViewportConfig;
  /**
   * Device pixel ratio for Retina/HiDPI capture.
   * @default 2
   * @minimum 0.5
   * @maximum 4
   */
  dpr?: number;
  /**
   * Initial emulated `prefers-color-scheme` media feature.
   * @default "light"
   */
  colorScheme?: ColorScheme;
  /**
   * Initial emulated `prefers-reduced-motion` media feature.
   * @default "no-preference"
   */
  reducedMotion?: ReducedMotion;
  /**
   * Initial emulated `forced-colors` media feature.
   * @default "none"
   */
  forcedColors?: ForcedColors;
  /**
   * Initial emulated `prefers-contrast` media feature.
   * @default "no-preference"
   */
  contrast?: ContrastPreference;
  /**
   * Initial emulated `prefers-reduced-transparency` media feature.
   * @default "no-preference"
   */
  reducedTransparency?: ReducedTransparency;
  /** Virtual cursor toggle or initial cursor options (`enabled`, `startX`, `startY`, `visible`, `type`). */
  cursor?: CursorConfig;
  /**
   * Render animated ripple rings on click steps.
   * @default true
   */
  clickEffect?: boolean;
  /**
   * Show the floating keycap HUD for `key` steps by default.
   * @default false
   */
  showKeys?: boolean;
  /**
   * Show floating overlay scrollbar pills on scrollable containers during scroll steps.
   * @default false
   */
  scrollbar?: boolean;
  /** Default CSS selector (or `"rootScroller"`) used by `scroll` steps that omit `target`. */
  scroller?: string;
  /**
   * Default scroll axis used by `scroll` steps that omit `axis`.
   * @default "auto"
   */
  axis?: ScrollAxis;
  /**
   * Default behavior for scrolling out-of-view target elements into view before interacting with them.
   * @default "smooth"
   */
  scrollIntoView?: ScrollIntoViewMode;
  /** CSS selectors of elements to hide (`display: none !important`) before recording starts. */
  hide?: string[];
  /** CSS selector to wait for before starting the timeline. */
  waitFor?: string;
  /**
   * Initial settle delay in milliseconds after page load before step 1 runs.
   * @default 300
   * @minimum 0
   */
  waitBeforeStart?: number;
  /** Custom CSS injected as a `<style>` tag into `<head>` as the HTML streams in. */
  style?: string;
  /** Custom JavaScript injected as a `<script>` tag into `<head>` as the HTML streams in. */
  script?: string;
  /**
   * Execution mode for head-injected `script` (`"blocking"` or `"module"`).
   * @default "blocking"
   */
  scriptType?: ScriptInjectionType;
  /**
   * Intercept `window.alert()` calls and render a non-blocking browser-style dialog inside the viewport.
   * @default false
   */
  interceptAlert?: boolean;
  /** Custom origin header label shown in intercepted `alert()` dialogs. */
  alertOrigin?: string;
  /** Additional allowlisted Chromium launch flags (e.g. `["--enable-experimental-web-platform-features"]`). */
  chromeFlags?: string[];
  /** Ordered list of interaction steps to replay and record. */
  steps: RecordingStep[];
}
