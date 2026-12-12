import { CURSOR_SHAPES, type PointerType } from "democorder-lib";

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
  scrollbarTarget: boolean | string;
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

  return `(() => {
    if (window !== window.top) return;
    if (window.__recordHelpers) return;

    const CURSOR_ENABLED = ${JSON.stringify(opts.cursorEnabled)};
    const INITIAL_CURSOR = ${JSON.stringify(opts.initialCursor)};
    const HIDE_CSS = ${JSON.stringify(hideCss)};
    const BASE_SELECT_CSS = ${JSON.stringify(opts.baseSelectCss || "")};
    const INTERCEPT_ALERT = ${JSON.stringify(Boolean(opts.interceptAlert))};
    const ALERT_ORIGIN = ${JSON.stringify(opts.alertOrigin || "chrome.dev")};
    const SCROLLBAR_TARGET = ${JSON.stringify(opts.scrollbarTarget ?? false)};
    const SHOW_SCROLLBAR = Boolean(SCROLLBAR_TARGET);
    const CAPTURE_SPEED = ${JSON.stringify(
      typeof opts.captureSpeed === "number" && Number.isFinite(opts.captureSpeed) && opts.captureSpeed > 0
        ? Math.min(1, opts.captureSpeed)
        : 1
    )};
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
      const dur = Math.max(1, Number(durationMs) || 1);
      return new Promise((resolve) => {
        const start = performance.now();
        let finished = false;
        let timerId = 0;
        const step = () => {
          if (finished) return;
          clearTimeout(timerId);
          const elapsed = performance.now() - start;
          const rawT = Math.min(1, elapsed / dur);
          onFrame(ease(rawT), rawT);
          if (rawT >= 1) {
            finished = true;
            resolve();
          } else {
            timerId = setTimeout(step, 50);
            requestAnimationFrame(step);
          }
        };
        timerId = setTimeout(step, 50);
        requestAnimationFrame(step);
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
    let scrollbarEl = null;
    let scrollbarThumbEl = null;
    let scrollbarIdleTimer = 0;
    let lastObservedScrollY = -1;
    let lastScrollbarKey = "";
    let heartbeatEl = null;
    let heartbeatRafId = 0;
    let heartbeatTick = false;
    let promoting = false;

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
          "#__record_scrollbar {",
          "  position: fixed; top: 0; left: 0; width: 14px; height: 100vh;",
          "  background: light-dark(rgb(248 249 250 / 0.92), rgb(28 31 35 / 0.92));",
          "  border-left: 1px solid light-dark(rgb(0 0 0 / 0.12), rgb(255 255 255 / 0.12));",
          "  pointer-events: none; overflow: hidden; z-index: 2147483645; display: none;",
          "}",
          '#__record_scrollbar[data-visible="true"] { display: block; }',
          "#__record_scrollbar_thumb {",
          "  position: absolute; left: 3px; right: 3px; top: 0; height: 40px; border-radius: 999px;",
          "  background: light-dark(rgb(0 0 0 / 0.38), rgb(255 255 255 / 0.38));",
          "  will-change: transform, height; transition: background-color 0.12s ease;",
          "}",
          '#__record_scrollbar[data-scrolling="true"] #__record_scrollbar_thumb {',
          "  background: light-dark(rgb(0 0 0 / 0.56), rgb(255 255 255 / 0.58));",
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

      if (!heartbeatEl || !heartbeatEl.isConnected) {
        heartbeatEl = document.createElement("div");
        heartbeatEl.id = "__record_heartbeat";
        heartbeatEl.setAttribute("aria-hidden", "true");
        overlayEl.appendChild(heartbeatEl);
      }

      if (SHOW_SCROLLBAR && (!scrollbarEl || !scrollbarEl.isConnected)) {
        scrollbarEl = document.createElement("div");
        scrollbarEl.id = "__record_scrollbar";
        scrollbarEl.setAttribute("aria-hidden", "true");
        scrollbarThumbEl = document.createElement("div");
        scrollbarThumbEl.id = "__record_scrollbar_thumb";
        scrollbarEl.appendChild(scrollbarThumbEl);
        overlayEl.appendChild(scrollbarEl);
        updateDocumentScrollbar();
      }

      return true;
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

    function resolveScrollbarTarget() {
      const TRACK_W = 14;
      if (SCROLLBAR_TARGET === true || isRootScrollerSelector(SCROLLBAR_TARGET)) {
        const docEl = document.scrollingElement || document.documentElement;
        if (!docEl) return null;
        return {
          trackLeft: window.innerWidth - TRACK_W,
          trackTop: 0,
          trackHeight: window.innerHeight,
          scrollTop: window.scrollY,
          clientH: window.innerHeight,
          scrollH: docEl.scrollHeight,
          radiusTR: 0,
          radiusBR: 0,
        };
      }

      if (typeof SCROLLBAR_TARGET === "string") {
        const found = queryDeep(SCROLLBAR_TARGET, null);
        if (!found || !found.el) return null;
        const hostEl = found.el;
        const cs = found.win.getComputedStyle(hostEl);
        const r = hostEl.getBoundingClientRect();
        const bTop = Number.parseFloat(cs.borderTopWidth) || 0;
        const bRight = Number.parseFloat(cs.borderRightWidth) || 0;
        const bBottom = Number.parseFloat(cs.borderBottomWidth) || 0;

        const trackTop = r.top + found.offsetY + bTop;
        const trackRight = r.right + found.offsetX - bRight;
        const trackHeight = Math.max(0, r.height - bTop - bBottom);
        const trackLeft = trackRight - TRACK_W;

        let radiusTR = Math.max(0, (Number.parseFloat(cs.borderTopRightRadius) || 0) - bRight);
        let radiusBR = Math.max(0, (Number.parseFloat(cs.borderBottomRightRadius) || 0) - bRight);

        const parent = hostEl.parentElement;
        if (parent) {
          const pcs = found.win.getComputedStyle(parent);
          const clips =
            pcs.overflow === "hidden" ||
            pcs.overflow === "clip" ||
            pcs.overflowX === "hidden" ||
            pcs.overflowX === "clip";
          if (clips) {
            const pr = parent.getBoundingClientRect();
            const pbTop = Number.parseFloat(pcs.borderTopWidth) || 0;
            const pbRight = Number.parseFloat(pcs.borderRightWidth) || 0;
            const pbBottom = Number.parseFloat(pcs.borderBottomWidth) || 0;
            if (Math.abs(trackRight - (pr.right + found.offsetX - pbRight)) <= 2.5) {
              if (Math.abs(trackTop - (pr.top + found.offsetY + pbTop)) <= 2.5) {
                radiusTR = Math.max(
                  radiusTR,
                  Math.max(0, (Number.parseFloat(pcs.borderTopRightRadius) || 0) - pbRight)
                );
              }
              if (
                Math.abs(trackTop + trackHeight - (pr.bottom + found.offsetY - pbBottom)) <= 2.5
              ) {
                radiusBR = Math.max(
                  radiusBR,
                  Math.max(0, (Number.parseFloat(pcs.borderBottomRightRadius) || 0) - pbRight)
                );
              }
            }
          }
        }

        let scrollTop = 0;
        let clientH = 0;
        let scrollH = 0;
        if (hostEl.tagName === "IFRAME" && hostEl.contentDocument) {
          const docEl =
            hostEl.contentDocument.scrollingElement || hostEl.contentDocument.documentElement;
          if (!docEl) return null;
          scrollTop = hostEl.contentWindow ? hostEl.contentWindow.scrollY : docEl.scrollTop;
          clientH = docEl.clientHeight;
          scrollH = docEl.scrollHeight;
        } else {
          scrollTop = hostEl.scrollTop;
          clientH = hostEl.clientHeight;
          scrollH = hostEl.scrollHeight;
        }

        return { trackLeft, trackTop, trackHeight, scrollTop, clientH, scrollH, radiusTR, radiusBR };
      }

      return null;
    }

    function updateDocumentScrollbar() {
      if (!SHOW_SCROLLBAR || !scrollbarEl || !scrollbarThumbEl || !scrollbarEl.isConnected) return;
      const info = resolveScrollbarTarget();
      if (!info || info.trackHeight < 20) {
        if (lastScrollbarKey !== "hidden") {
          scrollbarEl.dataset.visible = "false";
          lastScrollbarKey = "hidden";
        }
        return;
      }
      const maxScroll = info.scrollH - info.clientH;
      if (maxScroll <= 1) {
        if (lastScrollbarKey !== "hidden") {
          scrollbarEl.dataset.visible = "false";
          lastScrollbarKey = "hidden";
        }
        return;
      }

      const pad = 3;
      const trackH = Math.max(1, info.trackHeight - pad * 2);
      const thumbH = Math.max(
        32,
        Math.min(trackH, Math.round((info.clientH / info.scrollH) * trackH))
      );
      const y = info.scrollTop;
      const progress = Math.max(0, Math.min(1, y / maxScroll));
      const thumbY = pad + progress * (trackH - thumbH);

      const leftStr = info.trackLeft.toFixed(2);
      const topStr = info.trackTop.toFixed(2);
      const heightStr = info.trackHeight.toFixed(2);
      const trStr = info.radiusTR.toFixed(1);
      const brStr = info.radiusBR.toFixed(1);
      const thumbYStr = thumbY.toFixed(2);
      const nextKey =
        leftStr + "|" + topStr + "|" + heightStr + "|" + trStr + "|" + brStr + "|" + thumbH + "|" + thumbYStr;

      if (nextKey !== lastScrollbarKey) {
        lastScrollbarKey = nextKey;
        scrollbarEl.dataset.visible = "true";
        scrollbarEl.style.left = leftStr + "px";
        scrollbarEl.style.top = topStr + "px";
        scrollbarEl.style.height = heightStr + "px";
        scrollbarEl.style.borderTopRightRadius = trStr + "px";
        scrollbarEl.style.borderBottomRightRadius = brStr + "px";
        scrollbarThumbEl.style.height = thumbH + "px";
        scrollbarThumbEl.style.transform = "translate3d(0, " + thumbYStr + "px, 0)";
      }
      if (lastObservedScrollY >= 0 && Math.abs(y - lastObservedScrollY) > 0.5) {
        scrollbarEl.dataset.scrolling = "true";
        clearTimeout(scrollbarIdleTimer);
        scrollbarIdleTimer = setTimeout(() => {
          if (scrollbarEl) scrollbarEl.dataset.scrolling = "false";
        }, Math.round(180 / CAPTURE_SPEED));
      }
      lastObservedScrollY = y;
    }

    if (SHOW_SCROLLBAR) {
      window.addEventListener("scroll", updateDocumentScrollbar, { passive: true });
      window.addEventListener("resize", updateDocumentScrollbar, { passive: true });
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
      getCursor() {
        return { ...cursorState };
      },
      getRect(selector, opts = {}) {
        const found = queryDeep(selector, opts.frame);
        if (!found) return null;
        const { el, offsetX, offsetY } = found;
        if (opts.scrollIntoView !== false && typeof el.scrollIntoView === "function") {
          el.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "instant" });
        }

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
        return {
          tagName: el.tagName,
          type: el.type || null,
          value: "value" in el ? el.value : null,
          checked: "checked" in el ? Boolean(el.checked) : null,
          min: el.min !== undefined && el.min !== "" ? Number(el.min) : null,
          max: el.max !== undefined && el.max !== "" ? Number(el.max) : null,
          step: el.step !== undefined && el.step !== "" ? Number(el.step) : null,
          isContentEditable: Boolean(el.isContentEditable),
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
        updateDocumentScrollbar();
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
        updateDocumentScrollbar();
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
        return runRafAnimation(durationMs, easingName, (t) => {
          const clamped = Math.max(0, Math.min(maxRange, startPos + (endPos - startPos) * t));
          if (isHorizontal) {
            if (isRoot) win.scrollTo({ left: clamped, behavior: "instant" });
            else el.scrollTo({ left: clamped, behavior: "instant" });
          } else {
            if (isRoot) win.scrollTo({ top: clamped, behavior: "instant" });
            else el.scrollTo({ top: clamped, behavior: "instant" });
          }
          updateDocumentScrollbar();
        }).then(() => true);
      },
      animateScrollOffsets(targetSelector, frameSelector, elementSelector, startX, startY, endX, endY, durationMs, easingName) {
        const found = detectScroller(targetSelector, frameSelector, elementSelector);
        if (!found || !found.el) return Promise.resolve(false);
        const { el, doc, win } = found;
        const isRoot = isRootEl(el, doc);
        const maxX = Math.max(0, el.scrollWidth - el.clientWidth);
        const maxY = Math.max(0, el.scrollHeight - el.clientHeight);
        return runRafAnimation(durationMs, easingName, (t) => {
          const left = Math.max(0, Math.min(maxX, startX + (endX - startX) * t));
          const top = Math.max(0, Math.min(maxY, startY + (endY - startY) * t));
          if (isRoot) {
            win.scrollTo({ left, top, behavior: "instant" });
          } else if (typeof el.scrollTo === "function") {
            el.scrollTo({ left, top, behavior: "instant" });
          } else {
            el.scrollLeft = left;
            el.scrollTop = top;
          }
          updateDocumentScrollbar();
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
        if (!SHOW_SCROLLBAR || heartbeatRafId) return;
        const tick = () => {
          heartbeatRafId = requestAnimationFrame(tick);
          updateDocumentScrollbar();
        };
        heartbeatRafId = requestAnimationFrame(tick);
      },
      stopHeartbeat() {
        if (heartbeatRafId) {
          cancelAnimationFrame(heartbeatRafId);
          heartbeatRafId = 0;
        }
      },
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
        for (const img of document.querySelectorAll("img")) {
          if (!img.complete) {
            await Promise.race([
              new Promise((r) => {
                img.addEventListener("load", r, { once: true });
                img.addEventListener("error", r, { once: true });
              }),
              new Promise((r) => setTimeout(r, 2500)),
            ]);
          }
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
