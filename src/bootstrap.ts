import {
  buildOverlayScrollbarControllerSource,
  buildPreferenceNotificationCss,
  CURSOR_SHAPES,
  PREFERENCE_NOTIFICATION_HUD_ID,
  PREFERENCE_NOTIFICATION_TITLE,
  PREFERENCE_NOTIFICATION_TITLE_ATTR,
  PREFERENCE_NOTIFICATION_VALUE_ATTR,
  type PointerType,
} from "../lib/index.js";

export interface InitialCursorState {
  x: number;
  y: number;
  visible: boolean;
  type: PointerType;
  pressed: boolean;
}

export interface BootstrapOptions {
  cursorEnabled: boolean;
  initialCursor: InitialCursorState;
  hideSelectors: string[];
  baseSelectCss?: string;
  interceptAlert: boolean;
  alertOrigin: string;
  showScrollbars: boolean;
  captureSpeed?: number;
}

/**
 * In-page bootstrap script injected on every document load (and preserved across
 * cross-document navigations). Uses native DOM APIs exclusively (no innerHTML).
 *
 * - Cursor, click ripple ring, keycap HUD, and optional scrollbar live inside a
 *   top-layer `<div id="__record_overlay" popover="manual">` that re-promotes
 *   above newly opened `<dialog>`, `[popover]`, and `appearance: base-select` pickers.
 * - Optional Chrome-style visual `window.alert()` modal (`interceptAlert: true`).
 */
export function buildPageBootstrapScript(opts: BootstrapOptions): string {
  const hideCss =
    opts.hideSelectors.length > 0
      ? `${opts.hideSelectors.join(", ")} { display: none !important; }`
      : "";
  const showScrollbars = Boolean(opts.showScrollbars);
  const captureSpeedVal =
    typeof opts.captureSpeed === "number" &&
    Number.isFinite(opts.captureSpeed) &&
    opts.captureSpeed > 0
      ? Math.min(1, opts.captureSpeed)
      : 1;
  const scrollbarControllerSource = showScrollbars
    ? buildOverlayScrollbarControllerSource()
    : "";
  const prefHudCss = buildPreferenceNotificationCss(`#${PREFERENCE_NOTIFICATION_HUD_ID}`, {
    position: "fixed",
    important: true,
    respectReducedMotion: false,
  });

  return `(() => {
    const SHOW_SCROLLBAR = ${JSON.stringify(showScrollbars)};
    const CAPTURE_SPEED = ${JSON.stringify(captureSpeedVal)};
    ${scrollbarControllerSource}

    if (window !== window.top) {
      if (SHOW_SCROLLBAR && !window.__democorderOverlayScrollbars) {
        window.__democorderOverlayScrollbars = createOverlayScrollbarController({
          doc: document,
          win: window,
          enabled: true,
          forceHideNative: false,
          captureSpeed: CAPTURE_SPEED,
        });
      }
      return;
    }
    if (window.__recordHelpers) return;

    const CURSOR_ENABLED = ${JSON.stringify(opts.cursorEnabled)};
    const INITIAL_CURSOR = ${JSON.stringify(opts.initialCursor)};
    const HIDE_CSS = ${JSON.stringify(hideCss)};
    const BASE_SELECT_CSS = ${JSON.stringify(opts.baseSelectCss || "")};
    const PREF_HUD_CSS = ${JSON.stringify(prefHudCss)};
    const PREF_HUD_ID = ${JSON.stringify(PREFERENCE_NOTIFICATION_HUD_ID)};
    const PREF_HUD_TITLE = ${JSON.stringify(PREFERENCE_NOTIFICATION_TITLE)};
    const PREF_HUD_TITLE_ATTR = ${JSON.stringify(PREFERENCE_NOTIFICATION_TITLE_ATTR)};
    const PREF_HUD_VALUE_ATTR = ${JSON.stringify(PREFERENCE_NOTIFICATION_VALUE_ATTR)};
    const INTERCEPT_ALERT = ${JSON.stringify(Boolean(opts.interceptAlert))};
    const ALERT_ORIGIN = ${JSON.stringify(opts.alertOrigin || "chrome.dev")};
    const SVG_NS = "http://www.w3.org/2000/svg";
    const CURSOR_SHAPES = ${JSON.stringify(CURSOR_SHAPES)};
    const EASINGS = {
      linear: (t) => t,
      easeInOutCubic: (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2),
      easeInOutQuad: (t) => (t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2),
      easeOutCubic: (t) => 1 - Math.pow(1 - t, 3),
      easeInCubic: (t) => t * t * t,
      easeOutQuad: (t) => 1 - (1 - t) * (1 - t),
      easeInQuad: (t) => t * t,
    };

    function runRafAnimation(durationMs, easingName, onFrame) {
      const ease = EASINGS[easingName] || EASINGS.easeInOutCubic;
      const dur = Math.max(0, Number(durationMs) || 0);
      if (dur <= 0) {
        onFrame(1, 1);
        return Promise.resolve();
      }
      return new Promise((resolve) => {
        let startWall = performance.now();
        let startRafTs = null;
        let maxElapsed = 0;
        let finished = false;
        let rafId = 0;
        let timerId = 0;
        const cancelPending = () => {
          if (rafId) {
            cancelAnimationFrame(rafId);
            rafId = 0;
          }
          if (timerId) {
            clearTimeout(timerId);
            timerId = 0;
          }
        };
        const tick = (rafTs, fromRaf) => {
          if (finished) return;
          cancelPending();
          let elapsed;
          if (fromRaf && typeof rafTs === "number" && Number.isFinite(rafTs)) {
            if (startRafTs === null) {
              startRafTs = rafTs;
              startWall = performance.now();
            }
            // Chrome scales rAF timestamps by Animation.setPlaybackRate(CAPTURE_SPEED).
            elapsed = Math.max(0, rafTs - startRafTs) / CAPTURE_SPEED;
          } else {
            elapsed = Math.max(0, performance.now() - startWall);
          }
          if (elapsed < maxElapsed) {
            elapsed = maxElapsed;
          } else {
            maxElapsed = elapsed;
          }
          const rawT = Math.min(1, elapsed / dur);
          onFrame(ease(rawT), rawT);
          if (rawT >= 1) {
            finished = true;
            resolve();
          } else {
            rafId = requestAnimationFrame(onRaf);
            timerId = setTimeout(onFallback, 64);
          }
        };
        const onRaf = (ts) => tick(ts, true);
        const onFallback = () => tick(null, false);
        rafId = requestAnimationFrame(onRaf);
        timerId = setTimeout(onFallback, 64);
      });
    }

    let cursorState = {
      x: INITIAL_CURSOR.x,
      y: INITIAL_CURSOR.y,
      visible: INITIAL_CURSOR.visible,
      type: INITIAL_CURSOR.type || "default",
      pressed: false,
    };

    let styleEl = null;
    let overlayEl = null;
    let cursorEl = null;
    let cursorSvgWrap = null;
    let ringEl = null;
    let keyHudEl = null;
    let prefHudEl = null;
    let prefHudTitleEl = null;
    let prefHudValueEl = null;
    let heartbeatEl = null;
    let heartbeatTick = false;
    let promoting = false;
    let overlayScrollbars = null;

    const nativeShowModal = HTMLDialogElement.prototype.showModal;
    const nativeShowPopover = HTMLElement.prototype.showPopover;
    const nativeHidePopover = HTMLElement.prototype.hidePopover;

    function promoteOverlayToTopLayer() {
      if (promoting || !overlayEl || !overlayEl.isConnected) return;
      if (typeof nativeShowPopover !== "function") return;
      promoting = true;
      try {
        try {
          if (overlayEl.matches(":popover-open")) {
            nativeHidePopover.call(overlayEl);
          }
        } catch {}
        nativeShowPopover.call(overlayEl);
      } catch {
      } finally {
        promoting = false;
      }
    }

    if (typeof nativeShowModal === "function") {
      HTMLDialogElement.prototype.showModal = function (...args) {
        const res = nativeShowModal.apply(this, args);
        promoteOverlayToTopLayer();
        return res;
      };
    }

    if (typeof nativeShowPopover === "function") {
      HTMLElement.prototype.showPopover = function (...args) {
        const res = nativeShowPopover.apply(this, args);
        if (this !== overlayEl) {
          promoteOverlayToTopLayer();
        }
        return res;
      };
    }

    document.addEventListener(
      "toggle",
      (event) => {
        if (event.target !== overlayEl && event.newState === "open") {
          promoteOverlayToTopLayer();
        }
      },
      true
    );

    if (INTERCEPT_ALERT) {
      window.alert = (message) => {
        ensureOverlayDom();
        const existing = document.getElementById("__record_alert_dialog");
        if (existing) existing.remove();

        const dlg = document.createElement("dialog");
        dlg.id = "__record_alert_dialog";

        const header = document.createElement("div");
        header.className = "__record_alert_header";
        header.textContent = ALERT_ORIGIN + " says";

        const body = document.createElement("p");
        body.className = "__record_alert_body";
        body.textContent = String(message ?? "");

        const actions = document.createElement("div");
        actions.className = "__record_alert_actions";

        const okBtn = document.createElement("button");
        okBtn.id = "__record_alert_ok";
        okBtn.type = "button";
        okBtn.textContent = "OK";
        okBtn.addEventListener("click", () => {
          try {
            dlg.close();
          } catch {}
          dlg.remove();
        });

        actions.appendChild(okBtn);
        dlg.append(header, body, actions);
        document.body.appendChild(dlg);
        dlg.showModal();
        okBtn.focus({ preventScroll: true });
        promoteOverlayToTopLayer();
      };
    }

    function buildCursorSvg(type) {
      const def = CURSOR_SHAPES[type] || CURSOR_SHAPES.default;
      const svg = document.createElementNS(SVG_NS, "svg");
      svg.setAttribute("viewBox", def.viewBox);
      svg.setAttribute("width", String(def.size));
      svg.setAttribute("height", String(def.size));
      svg.setAttribute("fill", "none");
      for (const p of def.paths) {
        const pathEl = document.createElementNS(SVG_NS, "path");
        pathEl.setAttribute("d", p.d);
        if (p.fill) pathEl.setAttribute("fill", p.fill);
        if (p.stroke) pathEl.setAttribute("stroke", p.stroke);
        if (p.strokeWidth) pathEl.setAttribute("stroke-width", p.strokeWidth);
        if (p.strokeLinejoin) pathEl.setAttribute("stroke-linejoin", p.strokeLinejoin);
        if (p.strokeLinecap) pathEl.setAttribute("stroke-linecap", p.strokeLinecap);
        svg.appendChild(pathEl);
      }
      return { svg, hx: def.hx, hy: def.hy };
    }

    function ensureOverlayDom() {
      if (!document.head || !document.body) return false;

      if (!styleEl || !styleEl.isConnected) {
        styleEl = document.createElement("style");
        styleEl.id = "__record_styles";
        styleEl.textContent = [
          HIDE_CSS,
          BASE_SELECT_CSS,
          PREF_HUD_CSS,
          "#__record_overlay {",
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
          "#__record_overlay::backdrop { display: none !important; }",
          "#__record_cursor {",
          "  position: fixed;",
          "  top: 0;",
          "  left: 0;",
          "  z-index: 2147483647;",
          "  pointer-events: none;",
          "  opacity: 0;",
          "  transform: translate3d(-100px, -100px, 0);",
          "  filter: drop-shadow(0 2px 4px rgb(0 0 0 / 0.34));",
          "  will-change: transform, opacity;",
          "}",
          '#__record_cursor[data-visible="true"] { opacity: 1; }',
          "#__record_cursor_svg { display: block; transition: transform 0.08s ease; }",
          '#__record_cursor[data-pressed="true"] #__record_cursor_svg { transform: scale(0.9); }',
          "#__record_cursor_ring {",
          "  position: fixed;",
          "  top: 0;",
          "  left: 0;",
          "  width: 34px;",
          "  height: 34px;",
          "  margin-left: -17px;",
          "  margin-top: -17px;",
          "  border-radius: 50%;",
          "  border: 3px solid #1b74e7;",
          "  background: rgb(255 255 255 / 0.28);",
          "  box-shadow: 0 0 0 2px rgb(255 255 255 / 0.92), inset 0 0 0 1.5px rgb(255 255 255 / 0.72);",
          "  z-index: 2147483646;",
          "  pointer-events: none;",
          "  opacity: 0;",
          "  transform: translate3d(-100px, -100px, 0) scale(0.35);",
          "}",
          "#__record_key_hud {",
          "  position: fixed;",
          "  right: 18px;",
          "  bottom: 18px;",
          "  z-index: 2147483646;",
          "  pointer-events: none;",
          "  display: flex;",
          "  align-items: center;",
          "  gap: 6px;",
          "  padding: 7px 12px;",
          "  border-radius: 12px;",
          "  border: 2px solid #16191d;",
          "  background: rgb(22 25 29 / 0.92);",
          "  color: #ffffff;",
          "  font-family: 'Google Sans Flex', -apple-system, BlinkMacSystemFont, sans-serif;",
          "  font-size: 13px;",
          "  font-weight: 700;",
          "  box-shadow: 0 6px 20px rgb(0 0 0 / 0.25);",
          "  opacity: 0;",
          "  transform: translateY(6px);",
          "  transition: opacity 0.12s ease, transform 0.12s ease;",
          "}",
          '#__record_key_hud[data-visible="true"] { opacity: 1; transform: translateY(0); }',
          "#__record_key_hud kbd {",
          "  display: inline-flex;",
          "  align-items: center;",
          "  justify-content: center;",
          "  min-width: 22px;",
          "  padding: 2px 7px;",
          "  border-radius: 6px;",
          "  background: rgb(255 255 255 / 0.18);",
          "  border: 1px solid rgb(255 255 255 / 0.28);",
          "  font-family: inherit;",
          "  font-size: 12.5px;",
          "  font-weight: 700;",
          "  line-height: 1.3;",
          "}",
          "#__record_alert_dialog {",
          "  position: fixed;",
          "  inset-block-start: 28px;",
          "  inset-block-end: auto;",
          "  inset-inline: 0;",
          "  margin-inline: auto;",
          "  width: min(440px, calc(100vw - 32px));",
          "  padding: 20px 22px 18px;",
          "  border: 1px solid rgb(0 0 0 / 0.16);",
          "  border-radius: 12px;",
          "  background: #ffffff;",
          "  color: #1f1f1f;",
          "  font-family: -apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Segoe UI', Roboto, sans-serif;",
          "  box-shadow: 0 18px 48px rgb(0 0 0 / 0.28), 0 2px 8px rgb(0 0 0 / 0.12);",
          "  display: flex;",
          "  flex-direction: column;",
          "  gap: 12px;",
          "}",
          "#__record_alert_dialog::backdrop { background: rgb(0 0 0 / 0.18); }",
          ".__record_alert_header { font-size: 15px; font-weight: 600; color: #1f1f1f; line-height: 1.3; }",
          ".__record_alert_body { margin: 0; font-size: 13.5px; color: #444746; line-height: 1.45; }",
          ".__record_alert_actions { display: flex; justify-content: flex-end; margin-top: 6px; }",
          "#__record_alert_ok {",
          "  min-width: 72px; padding: 7px 20px; border: 0; border-radius: 999px;",
          "  background: #0b57d0; color: #ffffff; font-family: inherit; font-size: 13px;",
          "  font-weight: 600; cursor: pointer; box-shadow: none;",
          "}",
          "#__record_alert_ok:hover { background: #0842a0; }",
          "#__record_alert_ok:focus-visible { outline: 2px solid #0b57d0; outline-offset: 2px; }",
          "#__record_heartbeat {",
          "  position: fixed; left: 0; top: 0; width: 1px; height: 1px;",
          "  background: #000000; opacity: 0.002; pointer-events: none; will-change: opacity;",
          "}",
        ].join("\\n");
        document.head.appendChild(styleEl);
      }

      if (!overlayEl || !overlayEl.isConnected) {
        overlayEl = document.createElement("div");
        overlayEl.id = "__record_overlay";
        overlayEl.setAttribute("popover", "manual");
        overlayEl.setAttribute("aria-hidden", "true");
        document.body.appendChild(overlayEl);
        promoteOverlayToTopLayer();
      }

      if (CURSOR_ENABLED && (!cursorEl || !cursorEl.isConnected)) {
        ringEl = document.createElement("div");
        ringEl.id = "__record_cursor_ring";
        ringEl.setAttribute("aria-hidden", "true");
        overlayEl.appendChild(ringEl);

        cursorEl = document.createElement("div");
        cursorEl.id = "__record_cursor";
        cursorEl.setAttribute("aria-hidden", "true");

        cursorSvgWrap = document.createElement("div");
        cursorSvgWrap.id = "__record_cursor_svg";
        cursorEl.appendChild(cursorSvgWrap);
        overlayEl.appendChild(cursorEl);
        renderCursorState();
      }

      if (!keyHudEl || !keyHudEl.isConnected) {
        keyHudEl = document.createElement("div");
        keyHudEl.id = "__record_key_hud";
        keyHudEl.setAttribute("aria-hidden", "true");
        overlayEl.appendChild(keyHudEl);
      }

      if (!prefHudEl || !prefHudEl.isConnected) {
        prefHudEl = document.createElement("div");
        prefHudEl.id = PREF_HUD_ID;
        prefHudEl.setAttribute("aria-hidden", "true");
        prefHudEl.dataset.visible = "false";

        prefHudTitleEl = document.createElement("div");
        prefHudTitleEl.setAttribute(PREF_HUD_TITLE_ATTR, "");
        prefHudTitleEl.textContent = PREF_HUD_TITLE;

        prefHudValueEl = document.createElement("div");
        prefHudValueEl.setAttribute(PREF_HUD_VALUE_ATTR, "");

        prefHudEl.append(prefHudTitleEl, prefHudValueEl);
        overlayEl.appendChild(prefHudEl);
      }

      if (!heartbeatEl || !heartbeatEl.isConnected) {
        heartbeatEl = document.createElement("div");
        heartbeatEl.id = "__record_heartbeat";
        heartbeatEl.setAttribute("aria-hidden", "true");
        overlayEl.appendChild(heartbeatEl);
      }

      return true;
    }

    if (SHOW_SCROLLBAR) {
      overlayScrollbars = createOverlayScrollbarController({
        doc: document,
        win: window,
        enabled: true,
        forceHideNative: false,
        getOverlayHost: () => {
          ensureOverlayDom();
          return overlayEl;
        },
        onEnsureOverlay: () => {
          ensureOverlayDom();
          promoteOverlayToTopLayer();
        },
        captureSpeed: CAPTURE_SPEED,
      });
      window.__democorderOverlayScrollbars = overlayScrollbars;
    }

    function notifyScrolledElement(el, win) {
      if (!SHOW_SCROLLBAR || !el) return;
      try {
        const ctrl =
          win && win !== window ? win.__democorderOverlayScrollbars : overlayScrollbars;
        if (ctrl && typeof ctrl.notifyScrolled === "function") {
          ctrl.notifyScrolled(el);
        }
      } catch {}
    }

    function isRootScrollerSelector(sel) {
      if (typeof sel !== "string") return false;
      const key = sel.trim().toLowerCase();
      return (
        key === "rootscroller" ||
        key === ":root" ||
        key === "html" ||
        key === "document" ||
        key === "window"
      );
    }

    let renderedCursorType = null;
    let currentHotspot = { hx: 4, hy: 2 };
    let autoTrackPointer = false;

    function renderCursorState() {
      if (!CURSOR_ENABLED || !cursorEl || !cursorSvgWrap) return;
      const type = cursorState.type || "default";
      if (type === "none") {
        cursorEl.dataset.visible = "false";
        return;
      }
      if (renderedCursorType !== type) {
        const built = buildCursorSvg(type);
        cursorSvgWrap.replaceChildren(built.svg);
        currentHotspot = { hx: built.hx, hy: built.hy };
        renderedCursorType = type;
      }
      cursorEl.dataset.visible = cursorState.visible ? "true" : "false";
      cursorEl.dataset.pressed = cursorState.pressed ? "true" : "false";
      cursorEl.style.transform =
        "translate3d(" +
        (cursorState.x - currentHotspot.hx).toFixed(1) +
        "px, " +
        (cursorState.y - currentHotspot.hy).toFixed(1) +
        "px, 0)";
    }

    if (CURSOR_ENABLED) {
      const onAutoTrackPointer = (e) => {
        if (!autoTrackPointer) return;
        const x = e.clientX;
        const y = e.clientY;
        if (!Number.isFinite(x) || !Number.isFinite(y)) return;
        ensureOverlayDom();
        cursorState.x = x;
        cursorState.y = y;
        cursorState.visible = cursorState.type !== "none";
        renderCursorState();
      };
      window.addEventListener("pointermove", onAutoTrackPointer, {
        capture: true,
        passive: true,
      });
    }

    function queryDeep(selector, frameSelector) {
      const fullSelector = frameSelector
        ? frameSelector + " >>> " + selector
        : selector;
      const segments = fullSelector
        .split(">>>")
        .map((s) => s.trim())
        .filter(Boolean);
      if (segments.length === 0) return null;

      let root = document;
      let win = window;
      let offsetX = 0;
      let offsetY = 0;
      let el = null;

      for (let i = 0; i < segments.length; i++) {
        el = root.querySelector(segments[i]);
        if (!el) return null;
        if (i < segments.length - 1) {
          if (el.tagName === "IFRAME") {
            const iframeRect = el.getBoundingClientRect();
            const cs = win.getComputedStyle(el);
            const borderLeft = Number.parseFloat(cs.borderLeftWidth) || 0;
            const borderTop = Number.parseFloat(cs.borderTopWidth) || 0;
            const padLeft = Number.parseFloat(cs.paddingLeft) || 0;
            const padTop = Number.parseFloat(cs.paddingTop) || 0;
            offsetX += iframeRect.left + borderLeft + padLeft;
            offsetY += iframeRect.top + borderTop + padTop;
            if (!el.contentDocument) return null;
            root = el.contentDocument;
            win = el.contentWindow || win;
          } else if (el.shadowRoot) {
            root = el.shadowRoot;
          } else {
            return null;
          }
        }
      }

      return { el, doc: root, win, offsetX, offsetY };
    }

    function isRootEl(el, doc) {
      return (
        el === doc.documentElement ||
        el === doc.body ||
        el === doc.scrollingElement
      );
    }

    function getParentElementOrHost(node) {
      if (!node) return null;
      if (node.parentElement) return node.parentElement;
      try {
        const root = typeof node.getRootNode === "function" ? node.getRootNode() : null;
        if (root && root.host && root.host.nodeType === 1) return root.host;
      } catch {}
      return null;
    }

    function parsePx(val) {
      const n = Number.parseFloat(val);
      return Number.isFinite(n) ? n : 0;
    }

    function computeAlignedScrollOffset(
      curPos,
      maxRange,
      portSize,
      elStart,
      elSize,
      align,
      marginStart,
      marginEnd
    ) {
      if (maxRange <= 0) return curPos;
      const startEdge = elStart - marginStart;
      const endEdge = elStart + elSize + marginEnd;
      const span = endEdge - startEdge;
      let raw = curPos;
      if (align === "start") {
        raw = startEdge;
      } else if (align === "center") {
        raw = (startEdge + endEdge) / 2 - portSize / 2;
      } else if (align === "end") {
        raw = endEdge - portSize;
      } else {
        if (startEdge < curPos && endEdge < curPos + portSize) {
          raw = span > portSize ? endEdge - portSize : startEdge;
        } else if (startEdge > curPos && endEdge > curPos + portSize) {
          raw = span > portSize ? startEdge : endEdge - portSize;
        } else {
          raw = curPos;
        }
      }
      return Math.max(0, Math.min(maxRange, raw));
    }

    function collectScrollIntoViewTasks(targetEl) {
      const tasks = [];
      if (!targetEl || targetEl.nodeType !== 1) return tasks;

      let curDoc = targetEl.ownerDocument || document;
      let curWin = curDoc.defaultView || window;
      const initialRect = targetEl.getBoundingClientRect();
      let curRect = {
        left: initialRect.left,
        top: initialRect.top,
        width: initialRect.width,
        height: initialRect.height,
      };
      let shiftX = 0;
      let shiftY = 0;

      const processDocument = (startNode, doc, win, elForMargins) => {
        const elCs = elForMargins ? win.getComputedStyle(elForMargins) : null;
        const elMTop = elCs ? parsePx(elCs.scrollMarginTop) : 0;
        const elMBottom = elCs ? parsePx(elCs.scrollMarginBottom) : 0;
        const elMLeft = elCs ? parsePx(elCs.scrollMarginLeft) : 0;
        const elMRight = elCs ? parsePx(elCs.scrollMarginRight) : 0;

        const seen = new Set();
        const pushScroller = (scEl, isRoot) => {
          if (!scEl || seen.has(scEl)) return;
          seen.add(scEl);
          const maxRangeX = Math.max(0, scEl.scrollWidth - scEl.clientWidth);
          const maxRangeY = Math.max(0, scEl.scrollHeight - scEl.clientHeight);
          if (maxRangeX <= 1 && maxRangeY <= 1) return;
          const st = win.getComputedStyle(scEl);
          const canX = isRoot || st.overflowX === "auto" || st.overflowX === "scroll";
          const canY = isRoot || st.overflowY === "auto" || st.overflowY === "scroll";
          if ((!canX || maxRangeX <= 1) && (!canY || maxRangeY <= 1)) return;

          const startX = isRoot ? win.scrollX : scEl.scrollLeft;
          const startY = isRoot ? win.scrollY : scEl.scrollTop;
          let portW;
          let portH;
          let elLeftInContent;
          let elTopInContent;

          if (isRoot) {
            portW = scEl.clientWidth || win.innerWidth;
            portH = scEl.clientHeight || win.innerHeight;
            elLeftInContent = curRect.left + shiftX + startX;
            elTopInContent = curRect.top + shiftY + startY;
          } else {
            const scRect = scEl.getBoundingClientRect();
            const bLeft = parsePx(st.borderLeftWidth);
            const bTop = parsePx(st.borderTopWidth);
            portW = scEl.clientWidth;
            portH = scEl.clientHeight;
            elLeftInContent = curRect.left + shiftX - (scRect.left + bLeft) + startX;
            elTopInContent = curRect.top + shiftY - (scRect.top + bTop) + startY;
          }

          const padCs = win.getComputedStyle(isRoot ? doc.documentElement : scEl);
          const mTop = elMTop + parsePx(padCs.scrollPaddingTop);
          const mBottom = elMBottom + parsePx(padCs.scrollPaddingBottom);
          const mLeft = elMLeft + parsePx(padCs.scrollPaddingLeft);
          const mRight = elMRight + parsePx(padCs.scrollPaddingRight);

          const endX =
            canX && maxRangeX > 1
              ? computeAlignedScrollOffset(
                  startX,
                  maxRangeX,
                  portW,
                  elLeftInContent,
                  curRect.width,
                  "nearest",
                  mLeft,
                  mRight
                )
              : startX;
          const endY =
            canY && maxRangeY > 1
              ? computeAlignedScrollOffset(
                  startY,
                  maxRangeY,
                  portH,
                  elTopInContent,
                  curRect.height,
                  "nearest",
                  mTop,
                  mBottom
                )
              : startY;

          const dx = endX - startX;
          const dy = endY - startY;
          if (Math.abs(dx) > 1 || Math.abs(dy) > 1) {
            tasks.push({ el: scEl, win, isRoot, startX, startY, endX, endY });
            shiftX -= dx;
            shiftY -= dy;
          }
        };

        let cur = getParentElementOrHost(startNode);
        while (cur && cur.nodeType === 1) {
          if (isRootEl(cur, doc)) break;
          pushScroller(cur, false);
          cur = getParentElementOrHost(cur);
        }
        const rootScroller = doc.scrollingElement || doc.documentElement;
        if (rootScroller) {
          pushScroller(rootScroller, true);
        }
      };

      processDocument(targetEl, curDoc, curWin, targetEl);

      while (curWin && curWin !== window) {
        let frameEl = null;
        try {
          frameEl = curWin.frameElement;
        } catch {
          frameEl = null;
        }
        if (!frameEl) break;
        const parentDoc = frameEl.ownerDocument;
        const parentWin = parentDoc && parentDoc.defaultView;
        if (!parentDoc || !parentWin) break;
        const fr = frameEl.getBoundingClientRect();
        const fcs = parentWin.getComputedStyle(frameEl);
        const offX = fr.left + parsePx(fcs.borderLeftWidth) + parsePx(fcs.paddingLeft);
        const offY = fr.top + parsePx(fcs.borderTopWidth) + parsePx(fcs.paddingTop);
        curRect = {
          left: curRect.left + shiftX + offX,
          top: curRect.top + shiftY + offY,
          width: curRect.width,
          height: curRect.height,
        };
        shiftX = 0;
        shiftY = 0;
        curDoc = parentDoc;
        curWin = parentWin;
        processDocument(frameEl, curDoc, curWin, null);
      }

      return tasks;
    }

    async function animateScrollIntoViewTasks(tasks) {
      if (!tasks || tasks.length === 0) return false;
      let maxDist = 0;
      for (const task of tasks) {
        const d = Math.hypot(task.endX - task.startX, task.endY - task.startY);
        if (d > maxDist) maxDist = d;
      }
      if (maxDist <= 1) return false;

      const baseDurMs = Math.round(Math.max(300, Math.min(650, 260 + maxDist * 0.45)));
      const durationMs = Math.round(baseDurMs / CAPTURE_SPEED);

      const savedStyles = tasks.map(({ el }) => {
        const entry = {
          el,
          prevSnapVal: el.style.getPropertyValue("scroll-snap-type"),
          prevSnapPrio: el.style.getPropertyPriority("scroll-snap-type"),
          prevBehVal: el.style.getPropertyValue("scroll-behavior"),
          prevBehPrio: el.style.getPropertyPriority("scroll-behavior"),
        };
        try {
          el.style.setProperty("scroll-snap-type", "none", "important");
          el.style.setProperty("scroll-behavior", "auto", "important");
        } catch {}
        return entry;
      });

      try {
        await runRafAnimation(durationMs, "easeInOutCubic", (t) => {
          for (const task of tasks) {
            const left = task.startX + (task.endX - task.startX) * t;
            const top = task.startY + (task.endY - task.startY) * t;
            if (task.isRoot) {
              task.win.scrollTo({ left, top, behavior: "instant" });
            } else if (typeof task.el.scrollTo === "function") {
              task.el.scrollTo({ left, top, behavior: "instant" });
            } else {
              task.el.scrollLeft = left;
              task.el.scrollTop = top;
            }
            notifyScrolledElement(task.el, task.win);
          }
        });
      } finally {
        for (const entry of savedStyles) {
          if (!entry.el || !entry.el.isConnected) continue;
          try {
            if (entry.prevSnapVal) {
              entry.el.style.setProperty("scroll-snap-type", entry.prevSnapVal, entry.prevSnapPrio);
            } else {
              entry.el.style.removeProperty("scroll-snap-type");
            }
            if (entry.prevBehVal) {
              entry.el.style.setProperty("scroll-behavior", entry.prevBehVal, entry.prevBehPrio);
            } else {
              entry.el.style.removeProperty("scroll-behavior");
            }
          } catch {}
        }
      }
      return true;
    }

    function detectScroller(targetSelector, frameSelector, elementSelector) {
      let targetDoc = document;
      let targetWin = window;

      if (frameSelector && (!targetSelector || isRootScrollerSelector(targetSelector))) {
        const frameEl = document.querySelector(frameSelector);
        if (!frameEl || frameEl.tagName !== "IFRAME" || !frameEl.contentDocument) {
          return null;
        }
        targetDoc = frameEl.contentDocument;
        targetWin = frameEl.contentWindow;
        const el = targetDoc.scrollingElement || targetDoc.documentElement;
        return { el, doc: targetDoc, win: targetWin };
      }

      if (targetSelector && isRootScrollerSelector(targetSelector)) {
        const el = targetDoc.scrollingElement || targetDoc.documentElement;
        return { el, doc: targetDoc, win: targetWin };
      }

      if (targetSelector) {
        const found = queryDeep(targetSelector, frameSelector);
        if (!found) return null;
        if (found.el.tagName === "IFRAME" && found.el.contentDocument) {
          const doc = found.el.contentDocument;
          const win = found.el.contentWindow;
          const el = doc.scrollingElement || doc.documentElement;
          return { el, doc, win };
        }
        return { el: found.el, doc: found.el.ownerDocument, win: found.win };
      }

      if (elementSelector) {
        const elFound = queryDeep(elementSelector, frameSelector);
        if (elFound && elFound.el) {
          const elDoc = elFound.el.ownerDocument || targetDoc;
          const elWin = elFound.win || targetWin;
          let cur = getParentElementOrHost(elFound.el);
          while (cur && cur.nodeType === 1) {
            if (isRootEl(cur, elDoc)) break;
            const st = elWin.getComputedStyle(cur);
            const rx = cur.scrollWidth - cur.clientWidth;
            const ry = cur.scrollHeight - cur.clientHeight;
            const canX = (st.overflowX === "auto" || st.overflowX === "scroll") && rx > 2;
            const canY = (st.overflowY === "auto" || st.overflowY === "scroll") && ry > 2;
            if (canX || canY) {
              return { el: cur, doc: elDoc, win: elWin };
            }
            cur = getParentElementOrHost(cur);
          }
          return {
            el: elDoc.scrollingElement || elDoc.documentElement,
            doc: elDoc,
            win: elWin,
          };
        }
      }

      const rootScroller = targetDoc.scrollingElement || targetDoc.documentElement;
      const candidates = [rootScroller, ...targetDoc.querySelectorAll("*")];
      let bestEl = null;
      let maxRange = 0;

      for (const el of candidates) {
        const isRoot = isRootEl(el, targetDoc);
        const st = targetWin.getComputedStyle(el);
        const rx = el.scrollWidth - el.clientWidth;
        const ry = el.scrollHeight - el.clientHeight;
        const canX = (isRoot || st.overflowX === "auto" || st.overflowX === "scroll") && rx > 10;
        const canY = (isRoot || st.overflowY === "auto" || st.overflowY === "scroll") && ry > 10;
        if (canX && rx > maxRange) {
          maxRange = rx;
          bestEl = el;
        }
        if (canY && ry > maxRange) {
          maxRange = ry;
          bestEl = el;
        }
      }

      const chosen = bestEl || rootScroller;
      return { el: chosen, doc: targetDoc, win: targetWin };
    }

    let nextSnapHandleId = 1;
    const suspendedSnapMap = new Map();

    function collectSnappingScrollers(targetSelector, frameSelector, pointX, pointY, elementSelector) {
      const seen = new Set();
      const result = [];

      const checkCandidate = (el, doc, win) => {
        if (!el || !win || seen.has(el)) return;
        seen.add(el);
        try {
          const snap = win.getComputedStyle(el).scrollSnapType;
          if (snap && snap !== "none") {
            const isRoot = isRootEl(el, doc);
            result.push({ el, win, isRoot });
          }
        } catch {}
      };

      const walkFromElement = (startEl, doc, win) => {
        let cur = startEl;
        while (cur && cur.nodeType === 1) {
          checkCandidate(cur, doc, win);
          cur = cur.parentElement;
        }
        checkCandidate(doc.scrollingElement, doc, win);
        checkCandidate(doc.documentElement, doc, win);
      };

      if (targetSelector || frameSelector || elementSelector) {
        const found = detectScroller(targetSelector, frameSelector, elementSelector);
        if (found && found.el) {
          walkFromElement(found.el, found.doc, found.win);
        }
      }

      if (Number.isFinite(pointX) && Number.isFinite(pointY)) {
        const stack = document.elementsFromPoint ? document.elementsFromPoint(pointX, pointY) : [];
        for (const el of stack) {
          if (el.id === "__record_overlay" || el.closest?.("#__record_overlay")) continue;
          if (el.tagName === "IFRAME" && el.contentDocument && el.contentWindow) {
            const iframeRect = el.getBoundingClientRect();
            const cs = window.getComputedStyle(el);
            const ix =
              pointX -
              iframeRect.left -
              (Number.parseFloat(cs.borderLeftWidth) || 0) -
              (Number.parseFloat(cs.paddingLeft) || 0);
            const iy =
              pointY -
              iframeRect.top -
              (Number.parseFloat(cs.borderTopWidth) || 0) -
              (Number.parseFloat(cs.paddingTop) || 0);
            const innerEl = el.contentDocument.elementFromPoint(ix, iy);
            walkFromElement(
              innerEl || el.contentDocument.scrollingElement,
              el.contentDocument,
              el.contentWindow
            );
          } else {
            walkFromElement(el, document, window);
          }
        }
      }

      return result;
    }

    function getScrollMetrics(targetSelector, frameSelector, axis) {
      const found = detectScroller(targetSelector, frameSelector);
      if (!found || !found.el) return null;
      const { el, doc, win } = found;
      const isRoot =
        el === doc.documentElement ||
        el === doc.body ||
        el === doc.scrollingElement;
      const rx = Math.max(0, el.scrollWidth - el.clientWidth);
      const ry = Math.max(0, el.scrollHeight - el.clientHeight);
      const isHorizontal =
        axis === "horizontal" || axis === "inline"
          ? true
          : axis === "vertical" || axis === "block"
            ? false
            : rx > ry;
      const maxRange = isHorizontal ? rx : ry;
      const currentPos = isHorizontal
        ? isRoot
          ? win.scrollX
          : el.scrollLeft
        : isRoot
          ? win.scrollY
          : el.scrollTop;
      return {
        el,
        win,
        isRoot,
        isHorizontal,
        maxRange,
        currentPos,
        currentProgress: maxRange > 0 ? currentPos / maxRange : 0,
      };
    }

    function computeAnchorPoint(rect, anchor = "center", offsetX = 0, offsetY = 0) {
      let x = rect.left + rect.width / 2;
      let y = rect.top + rect.height / 2;
      switch (anchor) {
        case "top-left":
          x = rect.left;
          y = rect.top;
          break;
        case "top-right":
          x = rect.left + rect.width;
          y = rect.top;
          break;
        case "bottom-left":
          x = rect.left;
          y = rect.top + rect.height;
          break;
        case "bottom-right":
          x = rect.left + rect.width;
          y = rect.top + rect.height;
          break;
        case "left":
          x = rect.left;
          break;
        case "right":
          x = rect.left + rect.width;
          break;
        case "top":
          y = rect.top;
          break;
        case "bottom":
          y = rect.top + rect.height;
          break;
        case "center":
        default:
          break;
      }
      return { x: x + offsetX, y: y + offsetY };
    }

    const NON_TEXT_INPUT_TYPES = new Set([
      "button",
      "checkbox",
      "color",
      "file",
      "hidden",
      "image",
      "radio",
      "range",
      "reset",
      "submit",
    ]);

    const TEXT_TYPEABLE_INPUT_TYPES = new Set([
      "text",
      "number",
      "search",
      "url",
      "tel",
      "email",
      "password",
    ]);

    function isTextTypeableElement(el) {
      if (!el || el.nodeType !== 1) return false;
      if (el.tagName === "TEXTAREA") {
        return !el.disabled && !el.readOnly;
      }
      if (el.tagName === "INPUT") {
        if (el.disabled || el.readOnly) return false;
        const type = String(el.type || "text").toLowerCase();
        return TEXT_TYPEABLE_INPUT_TYPES.has(type);
      }
      return Boolean(el.isContentEditable);
    }

    function getDeepActiveElement(doc = document) {
      let active = doc ? doc.activeElement : null;
      while (active) {
        if (active.shadowRoot && active.shadowRoot.activeElement) {
          active = active.shadowRoot.activeElement;
        } else if (active.tagName === "IFRAME") {
          try {
            const inner = active.contentDocument && active.contentDocument.activeElement;
            if (!inner || inner === active) break;
            active = inner;
          } catch {
            break;
          }
        } else {
          break;
        }
      }
      return active;
    }

    function isEditableElement(el) {
      if (!el || el.nodeType !== 1) return false;
      if (el.tagName === "TEXTAREA") {
        return !el.disabled && !el.readOnly;
      }
      if (el.tagName === "INPUT") {
        if (el.disabled || el.readOnly) return false;
        const type = String(el.type || "text").toLowerCase();
        return !NON_TEXT_INPUT_TYPES.has(type);
      }
      return Boolean(el.isContentEditable);
    }

    window.__recordHelpers = {
      promoteOverlay() {
        ensureOverlayDom();
        promoteOverlayToTopLayer();
      },
      syncOverlay(state) {
        ensureOverlayDom();
        if (state) {
          cursorState = { ...cursorState, ...state };
        }
        renderCursorState();
        promoteOverlayToTopLayer();
      },
      setCursor(x, y, visible = true) {
        ensureOverlayDom();
        cursorState.x = x;
        cursorState.y = y;
        cursorState.visible = visible;
        renderCursorState();
      },
      setPointerType(type, visible) {
        ensureOverlayDom();
        cursorState.type = type;
        if (typeof visible === "boolean") {
          cursorState.visible = visible;
        }
        renderCursorState();
      },
      setCursorPressed(pressed) {
        ensureOverlayDom();
        cursorState.pressed = Boolean(pressed);
        renderCursorState();
      },
      setClickRing(x, y, progress) {
        ensureOverlayDom();
        if (!ringEl) return;
        if (progress <= 0 || progress >= 1) {
          ringEl.style.opacity = "0";
          return;
        }
        const eased = 1 - Math.pow(1 - progress, 2);
        ringEl.style.opacity = String((1 - progress * progress).toFixed(2));
        ringEl.style.transform =
          "translate3d(" +
          x.toFixed(1) +
          "px, " +
          y.toFixed(1) +
          "px, 0) scale(" +
          (0.35 + eased * 1.2).toFixed(2) +
          ")";
      },
      setKeyHud(labels) {
        ensureOverlayDom();
        if (!keyHudEl) return;
        if (!labels || labels.length === 0) {
          keyHudEl.dataset.visible = "false";
          return;
        }
        const nodes = [];
        for (let i = 0; i < labels.length; i++) {
          if (i > 0) {
            const sep = document.createElement("span");
            sep.textContent = "+";
            nodes.push(sep);
          }
          const kbd = document.createElement("kbd");
          kbd.textContent = labels[i];
          nodes.push(kbd);
        }
        keyHudEl.replaceChildren(...nodes);
        keyHudEl.dataset.visible = "true";
      },
      setPreferenceNotification(text, title) {
        ensureOverlayDom();
        if (!prefHudEl || !prefHudTitleEl || !prefHudValueEl) return;
        if (!text) {
          prefHudEl.dataset.visible = "false";
          return;
        }
        prefHudTitleEl.textContent =
          typeof title === "string" && title.trim() ? title : PREF_HUD_TITLE;
        prefHudValueEl.textContent = String(text);
        promoteOverlayToTopLayer();
        if (prefHudEl.dataset.visible !== "true") {
          void prefHudEl.offsetWidth;
        }
        prefHudEl.dataset.visible = "true";
      },
      getCursor() {
        return { ...cursorState };
      },
      async scrollTargetIntoView(selector, frameSelector, mode = "smooth") {
        if (mode === false) return false;
        const found = queryDeep(selector, frameSelector);
        if (!found || !found.el) return false;
        const { el } = found;
        if (mode === "instant") {
          if (typeof el.scrollIntoView === "function") {
            el.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "instant" });
          }
          return true;
        }
        const tasks = collectScrollIntoViewTasks(el);
        return animateScrollIntoViewTasks(tasks);
      },
      getRect(selector, opts = {}) {
        let found = queryDeep(selector, opts.frame);
        if (!found) return null;
        if (opts.scrollIntoView !== false && typeof found.el.scrollIntoView === "function") {
          found.el.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "instant" });
          found = queryDeep(selector, opts.frame) || found;
        }
        const { el, offsetX, offsetY } = found;

        let left;
        let top;
        let width;
        let height;

        if (opts.pseudo && typeof el.pseudo === "function") {
          const pseudoObj = el.pseudo(opts.pseudo);
          const quads = pseudoObj?.getBoxQuads?.();
          if (quads && quads.length > 0) {
            const q = quads[0];
            const xs = [q.p1.x, q.p2.x, q.p3.x, q.p4.x];
            const ys = [q.p1.y, q.p2.y, q.p3.y, q.p4.y];
            left = Math.min(...xs) + offsetX;
            top = Math.min(...ys) + offsetY;
            width = Math.max(...xs) - Math.min(...xs);
            height = Math.max(...ys) - Math.min(...ys);
          }
        }

        if (left === undefined) {
          const r = el.getBoundingClientRect();
          left = r.left + offsetX;
          top = r.top + offsetY;
          width = r.width;
          height = r.height;
        }

        const rect = { left, top, width, height, cx: left + width / 2, cy: top + height / 2 };
        const pt = computeAnchorPoint(
          rect,
          opts.anchor || "center",
          Number(opts.offsetX) || 0,
          Number(opts.offsetY) || 0
        );
        return { ...rect, x: pt.x, y: pt.y };
      },
      getSelectMeta(selector, frameSelector, enforceBaseSelect = true) {
        const found = queryDeep(selector, frameSelector);
        if (!found || found.el.tagName !== "SELECT") return null;
        const sel = found.el;
        if (enforceBaseSelect && found.doc !== document && found.doc.head) {
          let frameStyle = found.doc.getElementById("__record_base_select_styles");
          if (!frameStyle) {
            frameStyle = found.doc.createElement("style");
            frameStyle.id = "__record_base_select_styles";
            frameStyle.textContent =
              "@supports (appearance: base-select) { select, select::picker(select) { appearance: base-select !important; } }";
            found.doc.head.appendChild(frameStyle);
          }
        }
        const cs = found.win.getComputedStyle(sel);
        let pickerAppearance = "";
        try {
          pickerAppearance = found.win.getComputedStyle(sel, "::picker(select)").appearance || "";
        } catch {}
        return {
          appearance: cs.appearance || "",
          pickerAppearance,
          isBaseSelect:
            cs.appearance === "base-select" && pickerAppearance === "base-select",
          multiple: Boolean(sel.multiple),
          size: Number(sel.size) || 0,
        };
      },
      getOptionRect(selector, frameSelector, { value, index }) {
        const found = queryDeep(selector, frameSelector);
        if (!found || found.el.tagName !== "SELECT") return null;
        const sel = found.el;
        let opt = null;
        if (value !== undefined) {
          opt = Array.from(sel.options).find((o) => o.value === String(value)) || null;
        } else if (Number.isInteger(index) && sel.options[index]) {
          opt = sel.options[index];
        }
        if (!opt) return null;
        const r = opt.getBoundingClientRect();
        if (r.width <= 0 || r.height <= 0) return null;
        return {
          left: r.left + found.offsetX,
          top: r.top + found.offsetY,
          width: r.width,
          height: r.height,
          x: r.left + found.offsetX + r.width / 2,
          y: r.top + found.offsetY + r.height / 2,
        };
      },
      getElementInfo(selector, frameSelector) {
        const found = queryDeep(selector, frameSelector);
        if (!found) return null;
        const { el } = found;
        const active = getDeepActiveElement(document);
        return {
          tagName: el.tagName,
          type: el.type || null,
          value: "value" in el ? el.value : el.isContentEditable ? el.textContent || "" : null,
          checked: "checked" in el ? Boolean(el.checked) : null,
          min: el.min !== undefined && el.min !== "" ? Number(el.min) : null,
          max: el.max !== undefined && el.max !== "" ? Number(el.max) : null,
          step: el.step !== undefined && el.step !== "" ? Number(el.step) : null,
          isContentEditable: Boolean(el.isContentEditable),
          isTextTypeable: isTextTypeableElement(el),
          isFocused: active === el,
          width: el.getBoundingClientRect().width,
          height: el.getBoundingClientRect().height,
        };
      },
      focusElement(selector, frameSelector) {
        const found = queryDeep(selector, frameSelector);
        if (!found) return false;
        const { el } = found;
        el.focus();
        if (
          (el.tagName === "INPUT" || el.tagName === "TEXTAREA") &&
          typeof el.setSelectionRange === "function" &&
          typeof el.value === "string"
        ) {
          try {
            el.setSelectionRange(el.value.length, el.value.length);
          } catch {}
        }
        return true;
      },
      selectAllInput(selector, frameSelector) {
        const found = queryDeep(selector, frameSelector);
        if (!found) return false;
        const { el, win } = found;
        el.focus();
        if (el.tagName === "INPUT" || el.tagName === "TEXTAREA") {
          const val = typeof el.value === "string" ? el.value : "";
          try {
            if (typeof el.select === "function") el.select();
          } catch {}
          if (typeof el.setSelectionRange === "function") {
            try {
              el.setSelectionRange(0, val.length);
            } catch {}
          }
          return val.length > 0;
        }
        if (el.isContentEditable) {
          const text = el.textContent || "";
          try {
            const ownerDoc = el.ownerDocument || document;
            const sel = (win && typeof win.getSelection === "function" ? win.getSelection() : null) ||
              (typeof ownerDoc.getSelection === "function" ? ownerDoc.getSelection() : null);
            if (sel) {
              const range = ownerDoc.createRange();
              range.selectNodeContents(el);
              sel.removeAllRanges();
              sel.addRange(range);
            }
          } catch {}
          return text.length > 0;
        }
        return false;
      },
      dispatchChangeEvent(selector, frameSelector) {
        const found = queryDeep(selector, frameSelector);
        if (!found) return false;
        const { el, win } = found;
        const EventCtor = (win && win.Event) || Event;
        el.dispatchEvent(new EventCtor("change", { bubbles: true, composed: true }));
        return true;
      },
      blurActive() {
        if (document.activeElement && typeof document.activeElement.blur === "function") {
          document.activeElement.blur();
        }
      },
      hasEditableFocus() {
        return isEditableElement(getDeepActiveElement(document));
      },
      clearActiveEditable() {
        const el = getDeepActiveElement(document);
        if (!isEditableElement(el)) return false;
        if (el.tagName === "INPUT" || el.tagName === "TEXTAREA") {
          el.value = "";
        } else if (el.isContentEditable) {
          el.textContent = "";
        }
        const EventCtor = el.ownerDocument?.defaultView?.Event || Event;
        el.dispatchEvent(new EventCtor("input", { bubbles: true, composed: true }));
        return true;
      },
      clearInput(selector, frameSelector) {
        const found = queryDeep(selector, frameSelector);
        if (!found) return false;
        const { el } = found;
        el.focus();
        if ("value" in el) {
          el.value = "";
        } else if (el.isContentEditable) {
          el.textContent = "";
        }
        el.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
        return true;
      },
      setValue(selector, frameSelector, value, dispatchChange = true) {
        const found = queryDeep(selector, frameSelector);
        if (!found) return false;
        const { el } = found;
        if (typeof value === "boolean" && "checked" in el) {
          el.checked = value;
        } else if (el.isContentEditable && !("value" in el)) {
          el.textContent = String(value);
        } else {
          el.value = String(value);
        }
        el.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
        if (dispatchChange) {
          el.dispatchEvent(new Event("change", { bubbles: true, composed: true }));
        }
        return true;
      },
      selectOption(selector, frameSelector, { value, index, values }) {
        const found = queryDeep(selector, frameSelector);
        if (!found || found.el.tagName !== "SELECT") return false;
        const sel = found.el;
        sel.focus();
        if (Array.isArray(values)) {
          const wanted = new Set(values.map(String));
          for (const opt of sel.options) {
            opt.selected = wanted.has(opt.value);
          }
        } else if (value !== undefined) {
          sel.value = String(value);
        } else if (Number.isInteger(index) && sel.options[index]) {
          sel.selectedIndex = index;
        } else {
          return false;
        }
        sel.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
        sel.dispatchEvent(new Event("change", { bubbles: true, composed: true }));
        return true;
      },
      setElementSize(selector, frameSelector, widthPx, heightPx) {
        const found = queryDeep(selector, frameSelector);
        if (!found) return false;
        if (typeof widthPx === "number") {
          found.el.style.inlineSize = widthPx.toFixed(1) + "px";
        }
        if (typeof heightPx === "number") {
          found.el.style.blockSize = heightPx.toFixed(1) + "px";
        }
        return true;
      },
      suspendScrollSnap(targetSelector, frameSelector, pointX, pointY, elementSelector) {
        const targets = collectSnappingScrollers(
          targetSelector,
          frameSelector,
          pointX,
          pointY,
          elementSelector
        );
        if (targets.length === 0) return null;
        const saved = targets.map(({ el, win, isRoot }) => {
          const entry = {
            el,
            win,
            isRoot,
            prevSnapVal: el.style.getPropertyValue("scroll-snap-type"),
            prevSnapPrio: el.style.getPropertyPriority("scroll-snap-type"),
            prevBehVal: el.style.getPropertyValue("scroll-behavior"),
            prevBehPrio: el.style.getPropertyPriority("scroll-behavior"),
          };
          el.style.setProperty("scroll-snap-type", "none", "important");
          el.style.setProperty("scroll-behavior", "auto", "important");
          return entry;
        });
        const id = nextSnapHandleId++;
        suspendedSnapMap.set(id, saved);
        return id;
      },
      restoreScrollSnap(handleId) {
        const saved = suspendedSnapMap.get(handleId);
        if (!saved) return false;
        suspendedSnapMap.delete(handleId);
        for (const entry of saved) {
          const { el, win, isRoot, prevSnapVal, prevSnapPrio, prevBehVal, prevBehPrio } = entry;
          if (!el || !el.isConnected) continue;
          if (prevSnapVal) {
            el.style.setProperty("scroll-snap-type", prevSnapVal, prevSnapPrio);
          } else {
            el.style.removeProperty("scroll-snap-type");
          }
          if (prevBehVal) {
            el.style.setProperty("scroll-behavior", prevBehVal, prevBehPrio);
          } else {
            el.style.removeProperty("scroll-behavior");
          }
          void el.offsetHeight;
          try {
            if (isRoot && win) {
              win.scrollTo({ left: win.scrollX, top: win.scrollY, behavior: "smooth" });
            } else {
              el.scrollTo({ left: el.scrollLeft, top: el.scrollTop, behavior: "smooth" });
            }
          } catch {}
        }
        return true;
      },
      getScrollState(targetSelector, frameSelector, axis) {
        const m = getScrollMetrics(targetSelector, frameSelector, axis);
        if (!m) return null;
        return {
          currentPos: m.currentPos,
          currentProgress: m.currentProgress,
          maxRange: m.maxRange,
          isHorizontal: m.isHorizontal,
        };
      },
      getScrollElementTarget(targetSelector, frameSelector, axis, elementSelector, block, inline) {
        if (!elementSelector) return null;
        const elFound = queryDeep(elementSelector, frameSelector);
        if (!elFound || !elFound.el) return null;
        const scroller = detectScroller(targetSelector, frameSelector, elementSelector);
        if (!scroller || !scroller.el) return null;

        const { el: scEl, doc, win } = scroller;
        const isRoot = isRootEl(scEl, doc);
        const maxRangeX = Math.max(0, scEl.scrollWidth - scEl.clientWidth);
        const maxRangeY = Math.max(0, scEl.scrollHeight - scEl.clientHeight);
        const startX = isRoot ? win.scrollX : scEl.scrollLeft;
        const startY = isRoot ? win.scrollY : scEl.scrollTop;

        const elRect = elFound.el.getBoundingClientRect();
        let portW;
        let portH;
        let elLeftInContent;
        let elTopInContent;

        if (isRoot) {
          portW = scEl.clientWidth || win.innerWidth;
          portH = scEl.clientHeight || win.innerHeight;
          elLeftInContent = elRect.left + startX;
          elTopInContent = elRect.top + startY;
        } else {
          const scRect = scEl.getBoundingClientRect();
          const scCs = win.getComputedStyle(scEl);
          const bLeft = parsePx(scCs.borderLeftWidth);
          const bTop = parsePx(scCs.borderTopWidth);
          portW = scEl.clientWidth;
          portH = scEl.clientHeight;
          elLeftInContent = elRect.left - (scRect.left + bLeft) + startX;
          elTopInContent = elRect.top - (scRect.top + bTop) + startY;
        }

        const elCs = win.getComputedStyle(elFound.el);
        const padCs = win.getComputedStyle(isRoot ? doc.documentElement : scEl);
        const mTop = parsePx(elCs.scrollMarginTop) + parsePx(padCs.scrollPaddingTop);
        const mBottom = parsePx(elCs.scrollMarginBottom) + parsePx(padCs.scrollPaddingBottom);
        const mLeft = parsePx(elCs.scrollMarginLeft) + parsePx(padCs.scrollPaddingLeft);
        const mRight = parsePx(elCs.scrollMarginRight) + parsePx(padCs.scrollPaddingRight);

        const scrollVertical = axis !== "horizontal" && axis !== "inline";
        const scrollHorizontal = axis !== "vertical" && axis !== "block";

        const endY = scrollVertical
          ? computeAlignedScrollOffset(
              startY,
              maxRangeY,
              portH,
              elTopInContent,
              elRect.height,
              block || "center",
              mTop,
              mBottom
            )
          : startY;
        const endX = scrollHorizontal
          ? computeAlignedScrollOffset(
              startX,
              maxRangeX,
              portW,
              elLeftInContent,
              elRect.width,
              inline || "center",
              mLeft,
              mRight
            )
          : startX;

        return {
          startX,
          startY,
          endX,
          endY,
          maxRangeX,
          maxRangeY,
        };
      },
      setScrollPosition(targetSelector, frameSelector, axis, posPx) {
        const m = getScrollMetrics(targetSelector, frameSelector, axis);
        if (!m || m.maxRange === 0) return false;
        const clamped = Math.max(0, Math.min(m.maxRange, posPx));
        if (m.isHorizontal) {
          if (m.isRoot) m.win.scrollTo({ left: clamped, behavior: "instant" });
          else m.el.scrollTo({ left: clamped, behavior: "instant" });
        } else {
          if (m.isRoot) m.win.scrollTo({ top: clamped, behavior: "instant" });
          else m.el.scrollTo({ top: clamped, behavior: "instant" });
        }
        notifyScrolledElement(m.el, m.win);
        return true;
      },
      setScrollOffsets(targetSelector, frameSelector, leftPx, topPx, elementSelector) {
        const found = detectScroller(targetSelector, frameSelector, elementSelector);
        if (!found || !found.el) return false;
        const { el, doc, win } = found;
        const isRoot = isRootEl(el, doc);
        const maxX = Math.max(0, el.scrollWidth - el.clientWidth);
        const maxY = Math.max(0, el.scrollHeight - el.clientHeight);
        const left = Math.max(0, Math.min(maxX, Number(leftPx) || 0));
        const top = Math.max(0, Math.min(maxY, Number(topPx) || 0));
        if (isRoot) {
          win.scrollTo({ left, top, behavior: "instant" });
        } else if (typeof el.scrollTo === "function") {
          el.scrollTo({ left, top, behavior: "instant" });
        } else {
          el.scrollLeft = left;
          el.scrollTop = top;
        }
        notifyScrolledElement(el, win);
        return true;
      },
      hasIframes() {
        return Boolean(document.querySelector("iframe"));
      },
      setAutoTrackPointer(enabled) {
        autoTrackPointer = Boolean(enabled);
      },
      animateCursor(startX, startY, endX, endY, durationMs, easingName) {
        ensureOverlayDom();
        return runRafAnimation(durationMs, easingName, (t) => {
          cursorState.x = startX + (endX - startX) * t;
          cursorState.y = startY + (endY - startY) * t;
          cursorState.visible = cursorState.type !== "none";
          renderCursorState();
        });
      },
      animateClickRing(x, y, durationMs) {
        ensureOverlayDom();
        if (!ringEl) return Promise.resolve();
        return runRafAnimation(durationMs, "linear", (_eased, rawT) => {
          if (rawT <= 0 || rawT >= 1) {
            ringEl.style.opacity = "0";
            return;
          }
          const eased = 1 - Math.pow(1 - rawT, 2);
          ringEl.style.opacity = String((1 - rawT * rawT).toFixed(2));
          ringEl.style.transform =
            "translate3d(" +
            x.toFixed(1) +
            "px, " +
            y.toFixed(1) +
            "px, 0) scale(" +
            (0.35 + eased * 1.2).toFixed(2) +
            ")";
        }).then(() => {
          if (ringEl) ringEl.style.opacity = "0";
        });
      },
      animateScrollPosition(targetSelector, frameSelector, axis, startPos, endPos, durationMs, easingName) {
        const m = getScrollMetrics(targetSelector, frameSelector, axis);
        if (!m || m.maxRange === 0) return Promise.resolve(false);
        const { el, win, isRoot, isHorizontal, maxRange } = m;
        let lastPos = startPos;
        return runRafAnimation(durationMs, easingName, (t, rawT) => {
          const clamped = Math.max(0, Math.min(maxRange, startPos + (endPos - startPos) * t));
          if (rawT < 1 && Math.abs(clamped - lastPos) < 0.001) return;
          lastPos = clamped;
          if (isHorizontal) {
            if (isRoot) win.scrollTo({ left: clamped, behavior: "instant" });
            else el.scrollTo({ left: clamped, behavior: "instant" });
          } else {
            if (isRoot) win.scrollTo({ top: clamped, behavior: "instant" });
            else el.scrollTo({ top: clamped, behavior: "instant" });
          }
          notifyScrolledElement(el, win);
        }).then(() => true);
      },
      animateScrollOffsets(targetSelector, frameSelector, elementSelector, startX, startY, endX, endY, durationMs, easingName) {
        const found = detectScroller(targetSelector, frameSelector, elementSelector);
        if (!found || !found.el) return Promise.resolve(false);
        const { el, doc, win } = found;
        const isRoot = isRootEl(el, doc);
        const maxX = Math.max(0, el.scrollWidth - el.clientWidth);
        const maxY = Math.max(0, el.scrollHeight - el.clientHeight);
        let lastLeft = startX;
        let lastTop = startY;
        return runRafAnimation(durationMs, easingName, (t, rawT) => {
          const left = Math.max(0, Math.min(maxX, startX + (endX - startX) * t));
          const top = Math.max(0, Math.min(maxY, startY + (endY - startY) * t));
          if (rawT < 1 && Math.abs(left - lastLeft) < 0.001 && Math.abs(top - lastTop) < 0.001) {
            return;
          }
          lastLeft = left;
          lastTop = top;
          if (isRoot) {
            win.scrollTo({ left, top, behavior: "instant" });
          } else if (typeof el.scrollTo === "function") {
            el.scrollTo({ left, top, behavior: "instant" });
          } else {
            el.scrollLeft = left;
            el.scrollTop = top;
          }
          notifyScrolledElement(el, win);
        }).then(() => true);
      },
      animateRangeInput(
        selector,
        frameSelector,
        startVal,
        targetVal,
        min,
        max,
        stepInc,
        trackLeft,
        trackWidth,
        cy,
        durationMs,
        easingName,
        updateCursor
      ) {
        const found = queryDeep(selector, frameSelector);
        if (!found || !found.el) return Promise.resolve(null);
        const { el } = found;
        const span = Math.max(1e-6, max - min);
        const valueToX = (v) => trackLeft + ((v - min) / span) * trackWidth;
        const EventCtor = el.ownerDocument?.defaultView?.Event || Event;
        let lastX = valueToX(startVal);
        let lastVal = null;
        return runRafAnimation(durationMs, easingName, (t) => {
          const rawVal = startVal + (targetVal - startVal) * t;
          const quantized = min + Math.round((rawVal - min) / stepInc) * stepInc;
          const clamped = Math.max(min, Math.min(max, Number(quantized.toFixed(4))));
          if (clamped !== lastVal) {
            lastVal = clamped;
            el.value = String(clamped);
            el.dispatchEvent(new EventCtor("input", { bubbles: true, composed: true }));
          }
          lastX = valueToX(clamped);
          if (updateCursor && CURSOR_ENABLED) {
            ensureOverlayDom();
            cursorState.x = lastX;
            cursorState.y = cy;
            cursorState.visible = cursorState.type !== "none";
            renderCursorState();
          }
        }).then(() => {
          el.value = String(targetVal);
          el.dispatchEvent(new EventCtor("input", { bubbles: true, composed: true }));
          el.dispatchEvent(new EventCtor("change", { bubbles: true, composed: true }));
          lastX = valueToX(targetVal);
          if (updateCursor && CURSOR_ENABLED) {
            cursorState.x = lastX;
            cursorState.y = cy;
            renderCursorState();
          }
          return { x: lastX, y: cy };
        });
      },
      animateElementSize(
        selector,
        frameSelector,
        startW,
        targetW,
        startH,
        targetH,
        durationMs,
        easingName,
        trackCursor
      ) {
        const found = queryDeep(selector, frameSelector);
        if (!found || !found.el) return Promise.resolve(null);
        const { el, offsetX, offsetY } = found;
        let lastPos = null;
        return runRafAnimation(durationMs, easingName, (t) => {
          if (targetW !== null) {
            const curW = startW + (targetW - startW) * t;
            el.style.inlineSize = curW.toFixed(1) + "px";
          }
          if (targetH !== null) {
            const curH = startH + (targetH - startH) * t;
            el.style.blockSize = curH.toFixed(1) + "px";
          }
          if (trackCursor && CURSOR_ENABLED) {
            const r = el.getBoundingClientRect();
            const cx = r.left + offsetX + r.width - 6;
            const cy = r.top + offsetY + r.height - 6;
            lastPos = { x: cx, y: cy };
            ensureOverlayDom();
            cursorState.x = cx;
            cursorState.y = cy;
            cursorState.visible = cursorState.type !== "none";
            renderCursorState();
          }
        }).then(() => lastPos);
      },
      nudgeRepaint() {
        ensureOverlayDom();
        if (heartbeatEl) {
          heartbeatTick = !heartbeatTick;
          heartbeatEl.style.opacity = heartbeatTick ? "0.004" : "0.002";
        }
      },
      startHeartbeat() {
        ensureOverlayDom();
      },
      stopHeartbeat() {},
      async waitReady(customWaitFor) {
        if (document.fonts && document.fonts.ready) {
          await document.fonts.ready.catch(() => {});
        }
        for (const iframe of document.querySelectorAll("iframe")) {
          try {
            if (iframe.contentDocument?.fonts?.ready) {
              await iframe.contentDocument.fonts.ready.catch(() => {});
            }
          } catch {}
        }
        if (window.customElements && customElements.whenDefined) {
          const tags = [...new Set(
            Array.from(document.querySelectorAll("*"))
              .map((el) => el.tagName.toLowerCase())
              .filter((tag) => tag.includes("-"))
          )];
          await Promise.all(
            tags.map((tag) =>
              Promise.race([
                customElements.whenDefined(tag).catch(() => {}),
                new Promise((r) => setTimeout(r, 3000)),
              ])
            )
          );
        }
        const pendingImgs = Array.from(document.querySelectorAll("img")).filter((img) => {
          if (img.complete) return false;
          if (img.loading === "lazy") {
            try {
              const r = img.getBoundingClientRect();
              const nearViewport =
                r.bottom >= -200 &&
                r.top <= (window.innerHeight || 1080) + 200 &&
                r.right >= -200 &&
                r.left <= (window.innerWidth || 1920) + 200;
              if (!nearViewport) return false;
            } catch {}
          }
          return true;
        });
        if (pendingImgs.length > 0) {
          await Promise.all(
            pendingImgs.map((img) =>
              Promise.race([
                new Promise((r) => {
                  img.addEventListener("load", r, { once: true });
                  img.addEventListener("error", r, { once: true });
                }),
                new Promise((r) => setTimeout(r, 2500)),
              ])
            )
          );
        }
        if (customWaitFor) {
          const deadline = Date.now() + 8000;
          while (Date.now() < deadline) {
            try {
              const found = queryDeep(customWaitFor, null);
              if (found) break;
            } catch {}
            await new Promise((r) => setTimeout(r, 80));
          }
        }
      },
    };

    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", ensureOverlayDom, { once: true });
    } else {
      ensureOverlayDom();
    }
  })();`;
}
