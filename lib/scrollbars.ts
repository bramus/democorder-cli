/**
 * Shared overlay scrollbar styling and runtime controller used identically by
 * both `democorder-studio` (preview iframe) and `democorder-cli` (headless Chrome).
 *
 * Zero runtime dependencies; safe DOM APIs only (no innerHTML / eval / Function).
 */

export const HIDE_SCROLLBARS_STYLE_ID = "__democorder_hide_scrollbars_style";
export const OVERLAY_SCROLLBAR_STYLE_ID = "__democorder_scrollbar_styles";
export const OVERLAY_SCROLLBAR_LAYER_ID = "__democorder_scrollbar_layer";
export const SCROLLBAR_PROBE_ATTR = "data-dc-sb-probe";

export const OVERLAY_SCROLLBAR_DEFAULTS = {
  thickness: 7,
  inset: 3,
  minThumbLength: 28,
  holdMs: 800,
  fadeMs: 250,
} as const;

/**
 * Injected into Studio preview frames to hide OS-provided scrollbars on all
 * elements so preview layout and appearance match the CLI's `--hide-scrollbars`.
 * Standard `scrollbar-width: none !important` is primary, with an `@supports not`
 * WebKit fallback for older browsers.
 */
export const HIDE_SCROLLBARS_CSS = [
  "*:not([data-dc-sb-probe]) {",
  "  scrollbar-width: none !important;",
  "}",
  "@supports selector(::picker(select)) {",
  "  select::picker(select) {",
  "    scrollbar-width: none !important;",
  "  }",
  "}",
  "@supports not (scrollbar-width: none) {",
  "  *:not([data-dc-sb-probe])::-webkit-scrollbar {",
  "    display: none !important;",
  "  }",
  "}",
].join("\n");

export interface OverlayScrollbarOptions {
  /** Target document to monitor (defaults to global `document`). */
  doc?: Document;
  /** Target window corresponding to `doc` (defaults to `doc.defaultView || window`). */
  win?: Window;
  /** Whether overlay scrollbars are enabled when elements scroll (default: false). */
  enabled?: boolean;
  /**
   * When true (Studio), injects and maintains `HIDE_SCROLLBARS_CSS` on the
   * document and open shadow roots, and synchronously disables it while probing
   * an element's original computed `scrollbar-width`.
   * When false (CLI with `--hide-scrollbars`), probes computed `scrollbar-width` directly.
   */
  forceHideNative?: boolean;
  /**
   * When false (e.g. same-origin frames under strict `style-src 'self'` CSP),
   * adopts constructable `CSSStyleSheet`s via `doc.adoptedStyleSheets` instead
   * of injecting inline `<style>` tags. Even when true (default), automatically
   * falls back to `doc.adoptedStyleSheets` if an injected `<style>` element is
   * blocked by a page CSP (`!styleEl.sheet`).
   */
  allowInlineStyleInjection?: boolean;
  /**
   * Optional host container for overlay scrollbar pills (e.g. CLI's `#__record_overlay`).
   * When omitted, the controller manages its own top-layer `popover="manual"` container.
   */
  getOverlayHost?: () => HTMLElement | null;
  /** Optional hook invoked when overlay DOM is ensured/promoted. */
  onEnsureOverlay?: () => void;
  /** Capture speed factor in `(0, 1]` (CLI `--capture-speed`). */
  captureSpeed?: number;
  /** Idle hold duration in ms before fade-out begins (default: 800). */
  holdMs?: number;
  /** Fade-out transition duration in ms (default: 250). */
  fadeMs?: number;
}

export interface OverlayScrollbarController {
  setEnabled: (enabled: boolean) => void;
  isEnabled: () => boolean;
  setMuted: (muted: boolean, clearActive?: boolean) => void;
  recordElementOffset: (el: Element | null) => void;
  notifyScrolled: (el: Element | null) => void;
  syncBaselines: () => void;
  clear: () => void;
  ensureDom: () => void;
  promote: () => void;
  destroy: () => void;
}

/**
 * Self-contained factory for scroll-triggered floating overlay scrollbars.
 *
 * IMPORTANT: Keep all constants and helpers strictly inside this function body
 * (no module-level closures) so `buildOverlayScrollbarControllerSource()` can
 * serialize it cleanly for injection into CLI bootstrap and Studio proxy scripts.
 */
export function createOverlayScrollbarController(
  options: OverlayScrollbarOptions = {}
): OverlayScrollbarController {
  const HIDE_STYLE_ID = "__democorder_hide_scrollbars_style";
  const OVERLAY_STYLE_ID = "__democorder_scrollbar_styles";
  const LAYER_ID = "__democorder_scrollbar_layer";
  const PROBE_ATTR = "data-dc-sb-probe";
  const THICKNESS = 7;
  const INSET = 3;
  const MIN_THUMB = 28;

  const HIDE_CSS = [
    "*:not([data-dc-sb-probe]) {",
    "  scrollbar-width: none !important;",
    "}",
    "@supports selector(::picker(select)) {",
    "  select::picker(select) {",
    "    scrollbar-width: none !important;",
    "  }",
    "}",
    "@supports not (scrollbar-width: none) {",
    "  *:not([data-dc-sb-probe])::-webkit-scrollbar {",
    "    display: none !important;",
    "  }",
    "}",
  ].join("\n");

  const doc = options.doc || document;
  const win = (options.win || doc.defaultView || window) as Window & typeof globalThis;
  const forceHideNative = Boolean(options.forceHideNative);
  const allowInlineStyleInjection = options.allowInlineStyleInjection !== false;
  const getOverlayHost = typeof options.getOverlayHost === "function" ? options.getOverlayHost : null;
  const onEnsureOverlay = typeof options.onEnsureOverlay === "function" ? options.onEnsureOverlay : null;
  const rawSpeed = options.captureSpeed;
  const captureSpeed =
    typeof rawSpeed === "number" && Number.isFinite(rawSpeed) && rawSpeed > 0
      ? Math.min(1, rawSpeed)
      : 1;
  const holdMs =
    typeof options.holdMs === "number" && Number.isFinite(options.holdMs) && options.holdMs >= 0
      ? options.holdMs
      : 800;
  const fadeMs =
    typeof options.fadeMs === "number" && Number.isFinite(options.fadeMs) && options.fadeMs >= 0
      ? options.fadeMs
      : 250;

  const OVERLAY_CSS = [
    "#" + LAYER_ID + " {",
    "  all: initial !important;",
    "  position: fixed !important;",
    "  inset: 0 !important;",
    "  width: 100vw !important;",
    "  height: 100vh !important;",
    "  max-width: none !important;",
    "  max-height: none !important;",
    "  margin: 0 !important;",
    "  padding: 0 !important;",
    "  border: 0 !important;",
    "  border-radius: 0 !important;",
    "  background: transparent !important;",
    "  box-shadow: none !important;",
    "  translate: none !important;",
    "  transform: none !important;",
    "  overflow: visible !important;",
    "  pointer-events: none !important;",
    "  z-index: 2147483647 !important;",
    "}",
    "#" + LAYER_ID + "::backdrop { display: none !important; }",
    "[data-dc-overlay-scrollbar] {",
    "  all: initial !important;",
    "  position: fixed !important;",
    "  top: 0 !important;",
    "  left: 0 !important;",
    "  margin: 0 !important;",
    "  padding: 0 !important;",
    "  border: 0 !important;",
    "  box-sizing: border-box !important;",
    "  border-radius: 999px !important;",
    "  pointer-events: none !important;",
    "  background: rgb(0 0 0 / 0.46) !important;",
    "  box-shadow: 0 0 0 1px rgb(255 255 255 / 0.38) !important;",
    "  opacity: 0 !important;",
    "  transition: opacity " + fadeMs + "ms ease !important;",
    "  will-change: transform, opacity !important;",
    "  z-index: 2147483645 !important;",
    "}",
    '[data-dc-overlay-scrollbar][data-tone="dark"] {',
    "  background: rgb(255 255 255 / 0.5) !important;",
    "  box-shadow: 0 0 0 1px rgb(0 0 0 / 0.36) !important;",
    "}",
    '[data-dc-overlay-scrollbar][data-visible="true"] {',
    "  opacity: 1 !important;",
    "  transition: opacity 60ms ease !important;",
    "}",
  ].join("\n");

  let enabled = Boolean(options.enabled);
  let muted = false;
  let destroyed = false;
  let hideStyleEl: HTMLStyleElement | null = null;
  let overlayStyleEl: HTMLStyleElement | null = null;
  let hideDocSheet: CSSStyleSheet | null = null;
  let overlayDocSheet: CSSStyleSheet | null = null;
  let ownLayerEl: HTMLDivElement | null = null;
  let promoting = false;

  function createConstructedSheet(cssText: string): CSSStyleSheet | null {
    try {
      if (typeof win.CSSStyleSheet === "function") {
        const sheet = new win.CSSStyleSheet();
        if (typeof sheet.replaceSync === "function") {
          sheet.replaceSync(cssText);
          return sheet;
        }
      }
    } catch {}
    return null;
  }

  function adoptDocSheet(sheet: CSSStyleSheet | null): boolean {
    if (!sheet) return false;
    try {
      if (Array.isArray(doc.adoptedStyleSheets)) {
        if (!doc.adoptedStyleSheets.includes(sheet)) {
          doc.adoptedStyleSheets = [...doc.adoptedStyleSheets, sheet];
        }
        return true;
      }
    } catch {}
    return false;
  }

  function unadoptDocSheet(sheet: CSSStyleSheet | null): void {
    if (!sheet) return;
    try {
      if (Array.isArray(doc.adoptedStyleSheets) && doc.adoptedStyleSheets.includes(sheet)) {
        doc.adoptedStyleSheets = doc.adoptedStyleSheets.filter((s) => s !== sheet);
      }
    } catch {}
  }

  function hasActiveStyleSheet(el: HTMLStyleElement | null): boolean {
    if (!el || !el.isConnected) return false;
    try {
      return Boolean(el.sheet);
    } catch {
      return false;
    }
  }

  const hideShadowSheet: CSSStyleSheet | null = forceHideNative
    ? createConstructedSheet(HIDE_CSS)
    : null;

  const managedShadowRoots = new Set<ShadowRoot>();
  const shadowFallbackStyles: HTMLStyleElement[] = [];

  type ScrollAxisKey = "vertical" | "horizontal";
  interface ScrollMetrics {
    curX: number;
    curY: number;
    clientW: number;
    clientH: number;
    scrollW: number;
    scrollH: number;
    maxX: number;
    maxY: number;
  }
  interface ActivePill {
    el: Element;
    isRoot: boolean;
    axis: ScrollAxisKey;
    pillEl: HTMLDivElement;
    hideTimer: number;
    removeTimer: number;
    visible: boolean;
    lastTone: string;
    lastWidth: string;
    lastHeight: string;
    lastTransform: string;
    lastClipPath: string;
    lastHidden: boolean;
  }

  interface CachedStyleInfo {
    allowX: boolean;
    allowY: boolean;
    isRtl: boolean;
    isDark: boolean;
    checkedAt: number;
    lastScrollAt: number;
  }

  const activeByEl = new Map<Element, { vertical?: ActivePill; horizontal?: ActivePill }>();
  const lastScrollPos = new WeakMap<Element, { x: number; y: number }>();
  const styleCache = new WeakMap<Element, CachedStyleInfo>();

  const nativeShowPopover =
    win.HTMLElement && typeof win.HTMLElement.prototype.showPopover === "function"
      ? win.HTMLElement.prototype.showPopover
      : null;
  const nativeHidePopover =
    win.HTMLElement && typeof win.HTMLElement.prototype.hidePopover === "function"
      ? win.HTMLElement.prototype.hidePopover
      : null;

  function clamp(val: number, min: number, max: number): number {
    return val < min ? min : val > max ? max : val;
  }

  function parsePx(val: string | null | undefined): number {
    const n = Number.parseFloat(val || "");
    return Number.isFinite(n) ? n : 0;
  }

  function parseRgbaColor(raw: string | null | undefined): { r: number; g: number; b: number; a: number } | null {
    if (!raw) return null;
    const s = raw.trim().toLowerCase();
    if (!s || s === "transparent") return null;
    const m = /^rgba?\(\s*([0-9.]+)[,\s]+([0-9.]+)[,\s]+([0-9.]+)(?:\s*[,/]\s*([0-9.]+%?))?\s*\)$/.exec(s);
    if (!m) return null;
    const r = Number.parseFloat(m[1]);
    const g = Number.parseFloat(m[2]);
    const b = Number.parseFloat(m[3]);
    let a = 1;
    if (m[4] !== undefined) {
      a = m[4].endsWith("%") ? Number.parseFloat(m[4]) / 100 : Number.parseFloat(m[4]);
    }
    if (!Number.isFinite(r) || !Number.isFinite(g) || !Number.isFinite(b) || !Number.isFinite(a)) {
      return null;
    }
    return { r, g, b, a };
  }

  function getParentOrHost(node: Node | null): Element | null {
    if (!node) return null;
    if ((node as Element).parentElement) return (node as Element).parentElement;
    try {
      const root = typeof node.getRootNode === "function" ? node.getRootNode() : null;
      if (root && "host" in root) {
        const host = (root as ShadowRoot).host;
        if (host && host.nodeType === 1) return host;
      }
    } catch {}
    return null;
  }

  function detectDarkSurface(el: Element, isRoot: boolean): boolean {
    let cur: Element | null = isRoot ? doc.body || doc.documentElement : el;
    const seen = new Set<Element>();
    while (cur && cur.nodeType === 1 && !seen.has(cur)) {
      seen.add(cur);
      try {
        const bg = parseRgbaColor(win.getComputedStyle(cur).backgroundColor);
        if (bg && bg.a > 0.2) {
          const lum = 0.2126 * bg.r + 0.7152 * bg.g + 0.0722 * bg.b;
          return lum < 128;
        }
      } catch {}
      if (cur === doc.documentElement) break;
      cur = getParentOrHost(cur) || (cur === doc.body ? doc.documentElement : null);
    }
    try {
      const sampleEl = isRoot ? doc.body || doc.documentElement : el;
      if (sampleEl) {
        const fg = parseRgbaColor(win.getComputedStyle(sampleEl).color);
        if (fg && fg.a > 0.2) {
          const fgLum = 0.2126 * fg.r + 0.7152 * fg.g + 0.0722 * fg.b;
          if (fgLum > 165) return true;
          if (fgLum < 90) return false;
        }
      }
    } catch {}
    try {
      if (typeof win.matchMedia === "function" && win.matchMedia("(prefers-color-scheme: dark)").matches) {
        return true;
      }
    } catch {}
    return false;
  }

  function getScrollingElement(): Element | null {
    return doc.scrollingElement || doc.documentElement || doc.body || null;
  }

  function isRootScroller(el: Element): boolean {
    const sc = getScrollingElement();
    return el === sc || el === doc.documentElement;
  }

  function isInsideOverlay(node: Node | null): boolean {
    let cur: Node | null = node;
    while (cur) {
      if (cur.nodeType === 1) {
        const id = (cur as Element).id;
        if (id === LAYER_ID || id === "__record_overlay") return true;
      }
      cur = cur.parentNode;
    }
    return false;
  }

  function ensureHideStyles(): void {
    if (!forceHideNative || destroyed) return;
    if (hideStyleEl && hasActiveStyleSheet(hideStyleEl)) {
      return;
    }
    if (
      !allowInlineStyleInjection &&
      hideDocSheet &&
      Array.isArray(doc.adoptedStyleSheets) &&
      doc.adoptedStyleSheets.includes(hideDocSheet)
    ) {
      return;
    }
    const existing = doc.getElementById(HIDE_STYLE_ID) as HTMLStyleElement | null;
    if (existing && hasActiveStyleSheet(existing)) {
      hideStyleEl = existing;
      if (hideStyleEl.textContent !== HIDE_CSS) {
        hideStyleEl.textContent = HIDE_CSS;
      }
      unadoptDocSheet(hideDocSheet);
      return;
    }
    if (!allowInlineStyleInjection) {
      if (!hideDocSheet) hideDocSheet = createConstructedSheet(HIDE_CSS);
      if (adoptDocSheet(hideDocSheet)) {
        hideStyleEl = existing;
        return;
      }
    }
    if (existing) {
      hideStyleEl = existing;
      if (!hideDocSheet) hideDocSheet = createConstructedSheet(HIDE_CSS);
      if (adoptDocSheet(hideDocSheet)) {
        return;
      }
    }
    const parent = doc.head || doc.documentElement;
    if (!parent) return;
    if (!hideStyleEl || !hideStyleEl.isConnected) {
      hideStyleEl = doc.createElement("style");
      hideStyleEl.id = HIDE_STYLE_ID;
      hideStyleEl.textContent = HIDE_CSS;
      parent.appendChild(hideStyleEl);
    }
    if (!hasActiveStyleSheet(hideStyleEl)) {
      if (!hideDocSheet) hideDocSheet = createConstructedSheet(HIDE_CSS);
      if (adoptDocSheet(hideDocSheet)) {
        try {
          if (hideStyleEl.parentNode) hideStyleEl.remove();
        } catch {}
        hideStyleEl = null;
      }
    }
  }

  function ensureOverlayStyles(): void {
    if (destroyed) return;
    if (overlayStyleEl && hasActiveStyleSheet(overlayStyleEl)) {
      return;
    }
    if (
      !allowInlineStyleInjection &&
      overlayDocSheet &&
      Array.isArray(doc.adoptedStyleSheets) &&
      doc.adoptedStyleSheets.includes(overlayDocSheet)
    ) {
      return;
    }
    const existing = doc.getElementById(OVERLAY_STYLE_ID) as HTMLStyleElement | null;
    if (existing && hasActiveStyleSheet(existing)) {
      overlayStyleEl = existing;
      if (overlayStyleEl.textContent !== OVERLAY_CSS) {
        overlayStyleEl.textContent = OVERLAY_CSS;
      }
      unadoptDocSheet(overlayDocSheet);
      return;
    }
    if (!allowInlineStyleInjection) {
      if (!overlayDocSheet) overlayDocSheet = createConstructedSheet(OVERLAY_CSS);
      if (adoptDocSheet(overlayDocSheet)) {
        return;
      }
    }
    if (existing) {
      overlayStyleEl = existing;
      if (!overlayDocSheet) overlayDocSheet = createConstructedSheet(OVERLAY_CSS);
      if (adoptDocSheet(overlayDocSheet)) {
        return;
      }
    }
    const parent = doc.head || doc.documentElement;
    if (!parent) return;
    if (!overlayStyleEl || !overlayStyleEl.isConnected) {
      overlayStyleEl = doc.createElement("style");
      overlayStyleEl.id = OVERLAY_STYLE_ID;
      overlayStyleEl.textContent = OVERLAY_CSS;
      parent.appendChild(overlayStyleEl);
    }
    if (!hasActiveStyleSheet(overlayStyleEl)) {
      if (!overlayDocSheet) overlayDocSheet = createConstructedSheet(OVERLAY_CSS);
      if (adoptDocSheet(overlayDocSheet)) {
        try {
          if (overlayStyleEl.parentNode) overlayStyleEl.remove();
        } catch {}
        overlayStyleEl = null;
      }
    }
  }

  function promoteOwnLayer(): void {
    if (promoting || !ownLayerEl || !ownLayerEl.isConnected || !nativeShowPopover) return;
    promoting = true;
    try {
      try {
        if (ownLayerEl.matches(":popover-open") && nativeHidePopover) {
          nativeHidePopover.call(ownLayerEl);
        }
      } catch {}
      nativeShowPopover.call(ownLayerEl);
    } catch {
    } finally {
      promoting = false;
    }
  }

  function ensureOverlayHost(promote = true): HTMLElement | null {
    if (destroyed) return null;
    ensureOverlayStyles();
    if (getOverlayHost) {
      if (promote && onEnsureOverlay) onEnsureOverlay();
      return getOverlayHost();
    }
    if (!doc.body) return null;
    let createdOrReconnected = false;
    if (!ownLayerEl || !ownLayerEl.isConnected) {
      const existing = doc.getElementById(LAYER_ID) as HTMLDivElement | null;
      if (existing) {
        ownLayerEl = existing;
      } else {
        ownLayerEl = doc.createElement("div");
        ownLayerEl.id = LAYER_ID;
        ownLayerEl.setAttribute("popover", "manual");
        ownLayerEl.setAttribute("aria-hidden", "true");
        doc.body.appendChild(ownLayerEl);
      }
      createdOrReconnected = true;
      promoteOwnLayer();
    }
    if ((promote || createdOrReconnected) && onEnsureOverlay) onEnsureOverlay();
    return ownLayerEl;
  }

  function registerShadowRoot(root: ShadowRoot | null): void {
    if (!root || destroyed || managedShadowRoots.has(root)) return;
    managedShadowRoots.add(root);
    if (forceHideNative) {
      if (hideShadowSheet && Array.isArray(root.adoptedStyleSheets)) {
        try {
          if (!root.adoptedStyleSheets.includes(hideShadowSheet)) {
            root.adoptedStyleSheets = [...root.adoptedStyleSheets, hideShadowSheet];
          }
        } catch {
          const st = doc.createElement("style");
          st.setAttribute("data-democorder-hide-scrollbars", "true");
          st.textContent = HIDE_CSS;
          root.appendChild(st);
          shadowFallbackStyles.push(st);
        }
      } else {
        const st = doc.createElement("style");
        st.setAttribute("data-democorder-hide-scrollbars", "true");
        st.textContent = HIDE_CSS;
        root.appendChild(st);
        shadowFallbackStyles.push(st);
      }
    }
    try {
      root.addEventListener("scroll", onScrollEvent, { capture: true, passive: true });
    } catch {}
  }

  function scanExistingShadowRoots(): void {
    if (destroyed) return;
    try {
      const all = doc.querySelectorAll("*");
      for (let i = 0; i < all.length; i++) {
        const sr = all[i].shadowRoot;
        if (sr) registerShadowRoot(sr);
      }
    } catch {}
  }

  function installAttachShadowHook(): void {
    try {
      const proto = win.Element && win.Element.prototype;
      if (!proto || typeof proto.attachShadow !== "function") return;
      const registryKey = "__democorderShadowRegistries";
      const winRec = win as unknown as Record<string, unknown>;
      let registries = winRec[registryKey] as Set<(sr: ShadowRoot) => void> | undefined;
      if (!registries) {
        registries = new Set();
        winRec[registryKey] = registries;
        const origAttachShadow = proto.attachShadow;
        proto.attachShadow = function (this: Element, init: ShadowRootInit): ShadowRoot {
          const sr = origAttachShadow.call(this, init);
          if (sr && init && init.mode === "open") {
            const set = winRec[registryKey] as Set<(r: ShadowRoot) => void> | undefined;
            if (set) {
              set.forEach((cb) => {
                try {
                  cb(sr);
                } catch {}
              });
            }
          }
          return sr;
        };
      }
      registries.add(registerShadowRoot);
    } catch {}
  }

  function removeAttachShadowHook(): void {
    try {
      const winRec = win as unknown as Record<string, unknown>;
      const registries = winRec["__democorderShadowRegistries"] as Set<(sr: ShadowRoot) => void> | undefined;
      if (registries) registries.delete(registerShadowRoot);
    } catch {}
  }

  function readScrollMetrics(el: Element, isRoot: boolean): {
    curX: number;
    curY: number;
    clientW: number;
    clientH: number;
    scrollW: number;
    scrollH: number;
    maxX: number;
    maxY: number;
  } {
    if (isRoot) {
      const sc = getScrollingElement() || el;
      const clientW = sc.clientWidth || win.innerWidth || 0;
      const clientH = sc.clientHeight || win.innerHeight || 0;
      const scrollW = Math.max(clientW, sc.scrollWidth || 0);
      const scrollH = Math.max(clientH, sc.scrollHeight || 0);
      return {
        curX: Number(win.scrollX) || 0,
        curY: Number(win.scrollY) || 0,
        clientW,
        clientH,
        scrollW,
        scrollH,
        maxX: Math.max(0, scrollW - clientW),
        maxY: Math.max(0, scrollH - clientH),
      };
    }
    const clientW = el.clientWidth || 0;
    const clientH = el.clientHeight || 0;
    const scrollW = Math.max(clientW, el.scrollWidth || 0);
    const scrollH = Math.max(clientH, el.scrollHeight || 0);
    return {
      curX: Number(el.scrollLeft) || 0,
      curY: Number(el.scrollTop) || 0,
      clientW,
      clientH,
      scrollW,
      scrollH,
      maxX: Math.max(0, scrollW - clientW),
      maxY: Math.max(0, scrollH - clientH),
    };
  }

  function probeOriginalStyle(el: Element, isRoot: boolean): CachedStyleInfo {
    const now = win.performance ? win.performance.now() : Date.now();
    const cached = styleCache.get(el);
    const activeEntry = activeByEl.get(el);
    const hasVisiblePill = Boolean(
      (activeEntry && activeEntry.vertical && activeEntry.vertical.visible) ||
      (activeEntry && activeEntry.horizontal && activeEntry.horizontal.visible)
    );
    if (
      cached &&
      (hasVisiblePill || now - cached.lastScrollAt < 350 || now - cached.checkedAt < 1000)
    ) {
      cached.lastScrollAt = now;
      return cached;
    }

    ensureHideStyles();

    // Exclude only the probed element(s) via `data-dc-sb-probe` instead of
    // disabling the global `*` hide sheet, avoiding full-document style recalcs.
    const probedEls: Element[] = [];
    if (forceHideNative) {
      const addProbe = (target: Element | null | undefined) => {
        if (!target || typeof target.setAttribute !== "function") return;
        try {
          if (typeof target.hasAttribute === "function" && target.hasAttribute(PROBE_ATTR)) {
            return;
          }
          target.setAttribute(PROBE_ATTR, "");
          probedEls.push(target);
        } catch {}
      };
      if (isRoot) {
        addProbe(doc.documentElement);
        if (doc.scrollingElement === doc.body && doc.body) {
          addProbe(doc.body);
        }
      } else {
        addProbe(el);
      }
    }

    let allowX = false;
    let allowY = false;
    let isRtl = false;
    let isDark = false;

    try {
      if (isRoot) {
        const htmlEl = doc.documentElement;
        const bodyEl = doc.body;
        const htmlCs = htmlEl ? win.getComputedStyle(htmlEl) : null;
        const bodyCs = bodyEl ? win.getComputedStyle(bodyEl) : null;
        const htmlSw = htmlCs ? (htmlCs.scrollbarWidth || "").trim().toLowerCase() : "";
        const bodySw =
          doc.scrollingElement === bodyEl && bodyCs
            ? (bodyCs.scrollbarWidth || "").trim().toLowerCase()
            : "";
        if (htmlSw !== "none" && bodySw !== "none") {
          const ovX = (
            (htmlCs && htmlCs.overflowX && htmlCs.overflowX !== "visible"
              ? htmlCs.overflowX
              : bodyCs && bodyCs.overflowX) || "visible"
          )
            .trim()
            .toLowerCase();
          const ovY = (
            (htmlCs && htmlCs.overflowY && htmlCs.overflowY !== "visible"
              ? htmlCs.overflowY
              : bodyCs && bodyCs.overflowY) || "visible"
          )
            .trim()
            .toLowerCase();
          allowX = ovX !== "hidden" && ovX !== "clip";
          allowY = ovY !== "hidden" && ovY !== "clip";
        }
        isRtl = Boolean(htmlCs && (htmlCs.direction || "").trim().toLowerCase() === "rtl");
      } else {
        const cs = win.getComputedStyle(el);
        const sw = (cs.scrollbarWidth || "").trim().toLowerCase();
        if (sw !== "none") {
          const ovX = (cs.overflowX || cs.overflow || "").trim().toLowerCase();
          const ovY = (cs.overflowY || cs.overflow || "").trim().toLowerCase();
          allowX = ovX === "auto" || ovX === "scroll" || ovX === "overlay";
          allowY = ovY === "auto" || ovY === "scroll" || ovY === "overlay";
        }
        isRtl = (cs.direction || "").trim().toLowerCase() === "rtl";
      }
      if (allowX || allowY) {
        isDark = detectDarkSurface(el, isRoot);
      }
    } catch {
      allowX = false;
      allowY = false;
    } finally {
      for (let i = 0; i < probedEls.length; i++) {
        try {
          probedEls[i].removeAttribute(PROBE_ATTR);
        } catch {}
      }
    }

    const info: CachedStyleInfo = {
      allowX,
      allowY,
      isRtl,
      isDark,
      checkedAt: now,
      lastScrollAt: now,
    };
    styleCache.set(el, info);
    return info;
  }

  function computeContainerBoxes(el: Element, isRoot: boolean): {
    boxLeft: number;
    boxTop: number;
    boxRight: number;
    boxBottom: number;
    clipLeft: number;
    clipTop: number;
    clipRight: number;
    clipBottom: number;
  } | null {
    const vw = win.innerWidth || 0;
    const vh = win.innerHeight || 0;
    if (vw <= 0 || vh <= 0) return null;

    if (isRoot) {
      return {
        boxLeft: 0,
        boxTop: 0,
        boxRight: vw,
        boxBottom: vh,
        clipLeft: 0,
        clipTop: 0,
        clipRight: vw,
        clipBottom: vh,
      };
    }

    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return null;
    const cs = win.getComputedStyle(el);
    const bLeft = parsePx(cs.borderLeftWidth);
    const bTop = parsePx(cs.borderTopWidth);
    const bRight = parsePx(cs.borderRightWidth);
    const bBottom = parsePx(cs.borderBottomWidth);

    const boxLeft = r.left + bLeft;
    const boxTop = r.top + bTop;
    const boxRight = r.right - bRight;
    const boxBottom = r.bottom - bBottom;

    let clipLeft = Math.max(0, boxLeft);
    let clipTop = Math.max(0, boxTop);
    let clipRight = Math.min(vw, boxRight);
    let clipBottom = Math.min(vh, boxBottom);

    let anc = getParentOrHost(el);
    const seen = new Set<Element>();
    while (anc && anc.nodeType === 1 && !seen.has(anc)) {
      seen.add(anc);
      if (anc === doc.documentElement || anc === doc.body) break;
      try {
        const acs = win.getComputedStyle(anc);
        const ovX = (acs.overflowX || "").trim().toLowerCase();
        const ovY = (acs.overflowY || "").trim().toLowerCase();
        const clipsX = ovX !== "visible";
        const clipsY = ovY !== "visible";
        if (clipsX || clipsY) {
          const ar = anc.getBoundingClientRect();
          if (clipsX) {
            clipLeft = Math.max(clipLeft, ar.left + parsePx(acs.borderLeftWidth));
            clipRight = Math.min(clipRight, ar.right - parsePx(acs.borderRightWidth));
          }
          if (clipsY) {
            clipTop = Math.max(clipTop, ar.top + parsePx(acs.borderTopWidth));
            clipBottom = Math.min(clipBottom, ar.bottom - parsePx(acs.borderBottomWidth));
          }
        }
      } catch {}
      anc = getParentOrHost(anc);
    }

    return { boxLeft, boxTop, boxRight, boxBottom, clipLeft, clipTop, clipRight, clipBottom };
  }

  function removePill(pill: ActivePill): void {
    win.clearTimeout(pill.hideTimer);
    win.clearTimeout(pill.removeTimer);
    pill.visible = false;
    if (pill.pillEl.parentNode) {
      pill.pillEl.remove();
    }
    const pair = activeByEl.get(pill.el);
    if (pair) {
      if (pair[pill.axis] === pill) {
        delete pair[pill.axis];
      }
      if (!pair.vertical && !pair.horizontal) {
        activeByEl.delete(pill.el);
      }
    }
  }

  function layoutPill(
    pill: ActivePill,
    styleInfo?: CachedStyleInfo,
    preReadMetrics?: ScrollMetrics
  ): boolean {
    if (!pill.el.isConnected) {
      removePill(pill);
      return false;
    }

    const metrics = preReadMetrics || readScrollMetrics(pill.el, pill.isRoot);
    const maxScroll = pill.axis === "vertical" ? metrics.maxY : metrics.maxX;
    if (maxScroll <= 1) {
      if (pill.visible || pill.pillEl.dataset.visible !== "false") {
        pill.pillEl.dataset.visible = "false";
      }
      pill.visible = false;
      return false;
    }

    const boxes = computeContainerBoxes(pill.el, pill.isRoot);
    if (!boxes) {
      if (pill.visible || pill.pillEl.dataset.visible !== "false") {
        pill.pillEl.dataset.visible = "false";
      }
      pill.visible = false;
      return false;
    }

    const boxW = boxes.boxRight - boxes.boxLeft;
    const boxH = boxes.boxBottom - boxes.boxTop;
    const info = styleInfo || styleCache.get(pill.el) || probeOriginalStyle(pill.el, pill.isRoot);
    const pair = activeByEl.get(pill.el);
    const otherAxisVisible =
      pill.axis === "vertical"
        ? Boolean(pair && pair.horizontal && pair.horizontal.visible)
        : Boolean(pair && pair.vertical && pair.vertical.visible);
    const cornerGap = otherAxisVisible ? THICKNESS + INSET : 0;

    let pLeft = 0;
    let pTop = 0;
    let pWidth = 0;
    let pHeight = 0;

    if (pill.axis === "vertical") {
      const trackH = boxH - INSET * 2 - cornerGap;
      if (trackH < 12) return false;
      const ratio = metrics.scrollH > 0 ? metrics.clientH / metrics.scrollH : 1;
      const thumbH = Math.max(Math.min(MIN_THUMB, trackH), Math.min(trackH, Math.round(ratio * trackH)));
      const progress = clamp(metrics.curY / maxScroll, 0, 1);
      pWidth = THICKNESS;
      pHeight = thumbH;
      pLeft = info.isRtl ? boxes.boxLeft + INSET : boxes.boxRight - INSET - THICKNESS;
      pTop = boxes.boxTop + INSET + progress * (trackH - thumbH);
    } else {
      const trackW = boxW - INSET * 2 - cornerGap;
      if (trackW < 12) return false;
      const ratio = metrics.scrollW > 0 ? metrics.clientW / metrics.scrollW : 1;
      const thumbW = Math.max(Math.min(MIN_THUMB, trackW), Math.min(trackW, Math.round(ratio * trackW)));
      const progress =
        info.isRtl && metrics.curX <= 0
          ? clamp(1 + metrics.curX / maxScroll, 0, 1)
          : clamp(metrics.curX / maxScroll, 0, 1);
      pWidth = thumbW;
      pHeight = THICKNESS;
      pLeft = boxes.boxLeft + INSET + (info.isRtl ? cornerGap : 0) + progress * (trackW - thumbW);
      pTop = boxes.boxBottom - INSET - THICKNESS;
    }

    const completelyClipped =
      pLeft >= boxes.clipRight ||
      pLeft + pWidth <= boxes.clipLeft ||
      pTop >= boxes.clipBottom ||
      pTop + pHeight <= boxes.clipTop;

    if (completelyClipped) {
      if (!pill.lastHidden) {
        pill.pillEl.style.setProperty("visibility", "hidden", "important");
        pill.lastHidden = true;
      }
      return false;
    }

    if (pill.lastHidden) {
      pill.pillEl.style.removeProperty("visibility");
      pill.lastHidden = false;
    }

    const tone = info.isDark ? "dark" : "light";
    if (pill.lastTone !== tone) {
      pill.pillEl.dataset.tone = tone;
      pill.lastTone = tone;
    }

    const widthStr = pWidth.toFixed(1) + "px";
    if (pill.lastWidth !== widthStr) {
      pill.pillEl.style.setProperty("width", widthStr, "important");
      pill.lastWidth = widthStr;
    }

    const heightStr = pHeight.toFixed(1) + "px";
    if (pill.lastHeight !== heightStr) {
      pill.pillEl.style.setProperty("height", heightStr, "important");
      pill.lastHeight = heightStr;
    }

    const transformStr = "translate3d(" + pLeft.toFixed(2) + "px, " + pTop.toFixed(2) + "px, 0)";
    if (pill.lastTransform !== transformStr) {
      pill.pillEl.style.setProperty("transform", transformStr, "important");
      pill.lastTransform = transformStr;
    }

    const clipT = Math.max(0, boxes.clipTop - pTop);
    const clipR = Math.max(0, pLeft + pWidth - boxes.clipRight);
    const clipB = Math.max(0, pTop + pHeight - boxes.clipBottom);
    const clipL = Math.max(0, boxes.clipLeft - pLeft);
    const clipStr =
      clipT > 0.5 || clipR > 0.5 || clipB > 0.5 || clipL > 0.5
        ? "inset(" +
          clipT.toFixed(1) +
          "px " +
          clipR.toFixed(1) +
          "px " +
          clipB.toFixed(1) +
          "px " +
          clipL.toFixed(1) +
          "px round 999px)"
        : "";
    if (pill.lastClipPath !== clipStr) {
      if (clipStr) {
        pill.pillEl.style.setProperty("clip-path", clipStr, "important");
      } else {
        pill.pillEl.style.removeProperty("clip-path");
      }
      pill.lastClipPath = clipStr;
    }

    return true;
  }

  function showOrUpdatePill(
    el: Element,
    isRoot: boolean,
    axis: ScrollAxisKey,
    styleInfo: CachedStyleInfo,
    preReadMetrics?: ScrollMetrics
  ): void {
    let pair = activeByEl.get(el);
    let pill = pair ? pair[axis] : undefined;
    const needsPromote = !pill || !pill.visible || !pill.pillEl.isConnected;
    const host = ensureOverlayHost(needsPromote);
    if (!host) return;

    if (!pair) {
      pair = {};
      activeByEl.set(el, pair);
    }

    if (!pill || !pill.pillEl.isConnected) {
      const pillEl = doc.createElement("div");
      pillEl.setAttribute("data-dc-overlay-scrollbar", axis);
      pillEl.setAttribute("aria-hidden", "true");
      host.appendChild(pillEl);
      pill = {
        el,
        isRoot,
        axis,
        pillEl,
        hideTimer: 0,
        removeTimer: 0,
        visible: false,
        lastTone: "",
        lastWidth: "",
        lastHeight: "",
        lastTransform: "",
        lastClipPath: "",
        lastHidden: false,
      };
      pair[axis] = pill;
    }

    if (!pill.visible && !getOverlayHost && ownLayerEl && ownLayerEl.isConnected) {
      promoteOwnLayer();
    }

    const placed = layoutPill(pill, styleInfo, preReadMetrics);
    if (!placed) return;

    if (!pill.visible) {
      pill.visible = true;
      pill.pillEl.dataset.visible = "true";
    }

    const otherAxis: ScrollAxisKey = axis === "vertical" ? "horizontal" : "vertical";
    const otherPill = pair[otherAxis];
    if (otherPill && otherPill.visible) {
      layoutPill(otherPill, styleInfo, preReadMetrics);
    }

    win.clearTimeout(pill.hideTimer);
    win.clearTimeout(pill.removeTimer);
    const activePill = pill;
    const scaledHoldMs = Math.round(holdMs / captureSpeed);
    const scaledRemoveMs = Math.round((holdMs + fadeMs + 80) / captureSpeed);

    activePill.hideTimer = win.setTimeout(() => {
      activePill.visible = false;
      activePill.pillEl.dataset.visible = "false";
    }, scaledHoldMs);

    activePill.removeTimer = win.setTimeout(() => {
      removePill(activePill);
    }, scaledRemoveMs);
  }

  function repositionAllActivePills(skipEl?: Element): void {
    if (activeByEl.size === 0) return;
    activeByEl.forEach((pair, el) => {
      if (el === skipEl) return;
      if (pair.vertical) layoutPill(pair.vertical);
      if (pair.horizontal) layoutPill(pair.horizontal);
    });
  }

  function handleElementScroll(rawEl: Element | null, forceRoot = false): void {
    if (destroyed || !rawEl) return;
    if (isInsideOverlay(rawEl)) return;

    const isRoot = forceRoot || isRootScroller(rawEl);
    const el = isRoot ? getScrollingElement() || rawEl : rawEl;
    if (!el || !el.isConnected) return;

    const metrics = readScrollMetrics(el, isRoot);
    const prev = lastScrollPos.get(el);

    if (!enabled || muted) {
      const changed =
        !prev ||
        Math.abs(metrics.curY - prev.y) > 0.25 ||
        Math.abs(metrics.curX - prev.x) > 0.25;
      if (changed) {
        repositionAllActivePills(el);
      }
      lastScrollPos.set(el, { x: metrics.curX, y: metrics.curY });
      return;
    }

    let movedY = false;
    let movedX = false;
    if (prev) {
      movedY = Math.abs(metrics.curY - prev.y) > 0.25 && metrics.maxY > 1;
      movedX = Math.abs(metrics.curX - prev.x) > 0.25 && metrics.maxX > 1;
    } else {
      movedY = Math.abs(metrics.curY) > 0.25 && metrics.maxY > 1;
      movedX = Math.abs(metrics.curX) > 0.25 && metrics.maxX > 1;
      if (!movedY && !movedX) {
        if (metrics.maxY > 1 && metrics.maxX <= 1) movedY = true;
        else if (metrics.maxX > 1 && metrics.maxY <= 1) movedX = true;
      }
    }

    if (!movedY && !movedX) {
      if (!prev) {
        lastScrollPos.set(el, { x: metrics.curX, y: metrics.curY });
      }
      return;
    }

    // Keep any fading child-container pills aligned when an outer container scrolls
    repositionAllActivePills(el);

    lastScrollPos.set(el, {
      x: movedX || !prev ? metrics.curX : prev.x,
      y: movedY || !prev ? metrics.curY : prev.y,
    });

    const styleInfo = probeOriginalStyle(el, isRoot);
    if (movedY && styleInfo.allowY) {
      showOrUpdatePill(el, isRoot, "vertical", styleInfo, metrics);
    }
    if (movedX && styleInfo.allowX) {
      showOrUpdatePill(el, isRoot, "horizontal", styleInfo, metrics);
    }
  }

  function onScrollEvent(ev: Event): void {
    const target = ev.target;
    if (!target || target === doc || target === win) {
      handleElementScroll(getScrollingElement(), true);
      return;
    }
    if ((target as Node).nodeType === 1) {
      handleElementScroll(target as Element, false);
    }
  }

  function onResizeEvent(): void {
    if (destroyed) return;
    repositionAllActivePills();
  }

  function onToggleEvent(ev: Event): void {
    const toggleEv = ev as Event & { newState?: string };
    if (toggleEv.target !== ownLayerEl && toggleEv.newState === "open") {
      if (ownLayerEl && ownLayerEl.isConnected) {
        promoteOwnLayer();
      }
    }
  }

  function onDomReady(): void {
    ensureHideStyles();
    if (enabled) {
      ensureOverlayStyles();
    }
    scanExistingShadowRoots();
    const root = getScrollingElement();
    if (root) {
      const m = readScrollMetrics(root, true);
      lastScrollPos.set(root, { x: m.curX, y: m.curY });
    }
  }

  function clear(): void {
    const toRemove: ActivePill[] = [];
    activeByEl.forEach((pair) => {
      if (pair.vertical) toRemove.push(pair.vertical);
      if (pair.horizontal) toRemove.push(pair.horizontal);
    });
    for (let i = 0; i < toRemove.length; i++) {
      removePill(toRemove[i]);
    }
    activeByEl.clear();
  }

  function recordElementOffset(el: Element | null): void {
    if (!el || destroyed) return;
    const isRoot = isRootScroller(el);
    const target = isRoot ? getScrollingElement() || el : el;
    if (!target) return;
    const m = readScrollMetrics(target, isRoot);
    lastScrollPos.set(target, { x: m.curX, y: m.curY });
  }

  function syncBaselines(): void {
    if (destroyed) return;
    const root = getScrollingElement();
    if (root) {
      const m = readScrollMetrics(root, true);
      lastScrollPos.set(root, { x: m.curX, y: m.curY });
    }
    activeByEl.forEach((_pair, el) => {
      if (el.isConnected) {
        const isRoot = isRootScroller(el);
        const m = readScrollMetrics(el, isRoot);
        lastScrollPos.set(el, { x: m.curX, y: m.curY });
      }
    });
  }

  // Initialize immediately
  ensureHideStyles();
  if (enabled) {
    ensureOverlayStyles();
  }
  installAttachShadowHook();
  scanExistingShadowRoots();

  const initialRoot = getScrollingElement();
  if (initialRoot) {
    const m = readScrollMetrics(initialRoot, true);
    lastScrollPos.set(initialRoot, { x: m.curX, y: m.curY });
  }

  doc.addEventListener("scroll", onScrollEvent, { capture: true, passive: true });
  win.addEventListener("resize", onResizeEvent, { passive: true });
  if (!getOverlayHost) {
    doc.addEventListener("toggle", onToggleEvent, true);
  }
  if (doc.readyState === "loading") {
    doc.addEventListener("DOMContentLoaded", onDomReady, { once: true });
  }

  return {
    setEnabled(nextEnabled: boolean): void {
      enabled = Boolean(nextEnabled);
      if (!enabled) {
        clear();
      } else {
        ensureHideStyles();
        ensureOverlayStyles();
        syncBaselines();
      }
    },
    isEnabled(): boolean {
      return enabled;
    },
    setMuted(nextMuted: boolean, clearActive = false): void {
      muted = Boolean(nextMuted);
      if (clearActive) {
        clear();
      }
      if (!muted) {
        syncBaselines();
      }
    },
    recordElementOffset,
    notifyScrolled(el: Element | null): void {
      if (!el) return;
      handleElementScroll(el, false);
    },
    syncBaselines,
    clear,
    ensureDom(): void {
      ensureHideStyles();
      if (enabled) {
        ensureOverlayHost();
      }
      scanExistingShadowRoots();
    },
    promote(): void {
      if (ownLayerEl && ownLayerEl.isConnected) {
        promoteOwnLayer();
      }
    },
    destroy(): void {
      if (destroyed) return;
      destroyed = true;
      clear();
      doc.removeEventListener("scroll", onScrollEvent, true);
      win.removeEventListener("resize", onResizeEvent);
      if (!getOverlayHost) {
        doc.removeEventListener("toggle", onToggleEvent, true);
      }
      doc.removeEventListener("DOMContentLoaded", onDomReady);
      removeAttachShadowHook();
      managedShadowRoots.forEach((sr) => {
        try {
          sr.removeEventListener("scroll", onScrollEvent, true);
          if (hideShadowSheet && Array.isArray(sr.adoptedStyleSheets)) {
            sr.adoptedStyleSheets = sr.adoptedStyleSheets.filter((s) => s !== hideShadowSheet);
          }
        } catch {}
      });
      managedShadowRoots.clear();
      unadoptDocSheet(hideDocSheet);
      unadoptDocSheet(overlayDocSheet);
      hideDocSheet = null;
      overlayDocSheet = null;
      if (ownLayerEl && ownLayerEl.parentNode) {
        ownLayerEl.remove();
      }
      ownLayerEl = null;
    },
  };
}

/**
 * Returns standalone JavaScript source declaring `createOverlayScrollbarController`
 * for embedding into CLI CDP bootstrap and Studio proxied iframe bridge scripts.
 */
export function buildOverlayScrollbarControllerSource(): string {
  return createOverlayScrollbarController.toString();
}
