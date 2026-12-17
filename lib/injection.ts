import type { ScriptInjectionType } from "./types.js";

export const SCRIPT_INJECTION_TYPES: readonly ScriptInjectionType[] = [
  "blocking",
  "module",
] as const;

export const MAX_INJECTED_CODE_CHARS = 65_536;

export const HEAD_INJECTION_ATTR = "data-democorder-injected";
export const HEAD_INJECTION_STATE_KEY = "__democorderHeadInjectionState";
export const HEAD_INJECTION_PROMISE_KEY = "__democorderHeadInjectionPromise";
export const HEAD_INJECTION_START_KEY = "__democorderHeadInjectionStart";
export const HEAD_INJECTION_DONE_KEY = "__democorderHeadInjectionDone";
export const HEAD_INJECTION_AFTER_KEY = "__democorderHeadInjectionAfter";

export interface HeadInjectionConfig {
  style?: string;
  script?: string;
  scriptType?: ScriptInjectionType;
}

export interface HeadInjectionExecutionResult {
  done: boolean;
  started?: boolean;
  status: "pending" | "ok" | "error";
  error: string | null;
}

export function normalizeScriptInjectionType(raw: unknown): ScriptInjectionType {
  return raw === "module" ? "module" : "blocking";
}

export function hasHeadInjection(config?: HeadInjectionConfig | null): boolean {
  if (!config) return false;
  const hasStyle = typeof config.style === "string" && config.style.trim().length > 0;
  const hasScript = typeof config.script === "string" && config.script.trim().length > 0;
  return hasStyle || hasScript;
}

export function normalizeHeadInjectionConfig(
  config?: HeadInjectionConfig | null
): HeadInjectionConfig | null {
  if (!config) return null;
  const style =
    typeof config.style === "string" && config.style.trim().length > 0
      ? config.style
      : undefined;
  const script =
    typeof config.script === "string" && config.script.trim().length > 0
      ? config.script
      : undefined;
  if (!style && !script) return null;
  return {
    ...(style ? { style } : {}),
    ...(script
      ? {
          script,
          scriptType: normalizeScriptInjectionType(config.scriptType),
        }
      : {}),
  };
}

/**
 * Neutralizes closing `</style` sequences inside an inline `<style>` element
 * without altering valid CSS strings or comments.
 */
export function escapeInlineStyleContent(css: string): string {
  return css.replace(/<\/(style)/gi, "<\\/$1");
}

/**
 * Neutralizes `</script` and `<!--` sequences inside an inline `<script>` element
 * so HTML5 script data parsing cannot prematurely close or trap the script tag.
 */
export function escapeInlineScriptContent(js: string): string {
  return js.replace(/<\/(script)/gi, "<\\/$1").replace(/<(!--)/g, "<\\$1");
}

function isHtmlSpace(ch: string): boolean {
  return ch === " " || ch === "\t" || ch === "\n" || ch === "\r" || ch === "\f";
}

/**
 * Quote-, comment-, and raw-text-aware scanner that locates the safest insertion
 * index at the end of `<head>` (just before `</head>` or `<body>`) so injected
 * `<style>` and `<script>` tags run as HTML streams in while respecting
 * `<meta charset>`, `<base href>`, `<script type="importmap">`, and `<head>`
 * stylesheet cascade order.
 */
export function findHeadEndInsertionIndex(html: string): {
  index: number;
  wrapInHead: boolean;
} {
  const len = html.length;
  let i = 0;
  let openHeadEnd = -1;
  let openHtmlEnd = -1;
  let doctypeEnd = -1;

  while (i < len) {
    const lt = html.indexOf("<", i);
    if (lt < 0) break;

    if (html.startsWith("<!--", lt)) {
      const endComment = html.indexOf("-->", lt + 4);
      i = endComment >= 0 ? endComment + 3 : len;
      continue;
    }

    if (html.slice(lt, lt + 9).toLowerCase() === "<!doctype") {
      const gt = html.indexOf(">", lt + 9);
      if (gt >= 0) {
        if (doctypeEnd < 0) doctypeEnd = gt + 1;
        i = gt + 1;
        continue;
      }
      break;
    }

    const isClosing = html[lt + 1] === "/";
    const nameStart = isClosing ? lt + 2 : lt + 1;
    const firstCh = html[nameStart] || "";
    if (!/[a-zA-Z]/.test(firstCh)) {
      i = lt + 1;
      continue;
    }

    let nameEnd = nameStart;
    while (nameEnd < len && /[a-zA-Z0-9:-]/.test(html[nameEnd])) {
      nameEnd += 1;
    }
    const tagName = html.slice(nameStart, nameEnd).toLowerCase();
    const afterName = html[nameEnd] || "";
    if (afterName && !isHtmlSpace(afterName) && afterName !== ">" && afterName !== "/") {
      i = nameEnd;
      continue;
    }

    // Scan to end of tag while respecting quoted attribute values
    let pos = nameEnd;
    let closed = false;
    while (pos < len) {
      const ch = html[pos];
      if (ch === '"' || ch === "'") {
        const closeQuote = html.indexOf(ch, pos + 1);
        pos = closeQuote >= 0 ? closeQuote + 1 : len;
        continue;
      }
      if (ch === ">") {
        pos += 1;
        closed = true;
        break;
      }
      pos += 1;
    }
    if (!closed) break;

    if (isClosing) {
      if (tagName === "head") {
        return { index: lt, wrapInHead: false };
      }
      i = pos;
      continue;
    }

    if (tagName === "body") {
      return { index: lt, wrapInHead: false };
    }
    if (tagName === "head" && openHeadEnd < 0) {
      openHeadEnd = pos;
    } else if (tagName === "html" && openHtmlEnd < 0) {
      openHtmlEnd = pos;
    }

    // Skip raw-text element bodies so `</head>` / `<body>` inside JS/CSS/textarea strings is ignored
    if (
      tagName === "script" ||
      tagName === "style" ||
      tagName === "textarea" ||
      tagName === "title"
    ) {
      const closeRe = new RegExp(`</${tagName}\\s*>`, "gi");
      closeRe.lastIndex = pos;
      const closeMatch = closeRe.exec(html);
      i = closeMatch ? closeMatch.index + closeMatch[0].length : len;
      continue;
    }

    i = pos;
  }

  if (openHeadEnd >= 0) return { index: openHeadEnd, wrapInHead: false };
  if (openHtmlEnd >= 0) return { index: openHtmlEnd, wrapInHead: true };
  if (doctypeEnd >= 0) return { index: doctypeEnd, wrapInHead: true };
  return { index: 0, wrapInHead: true };
}

function buildBlockingTrackerSetupScript(): string {
  return `(() => {
  let resolve;
  let settled = false;
  let inBlocking = true;
  let lastError = null;
  const state = { done: false, started: true, status: "pending", error: null };
  const onError = (ev) => {
    if (!inBlocking || settled) return;
    lastError = (ev && (ev.message || (ev.error && ev.error.message))) || "Injected script error";
  };
  window.addEventListener("error", onError);
  const finish = (status, error) => {
    if (settled) return;
    settled = true;
    inBlocking = false;
    window.removeEventListener("error", onError);
    state.done = true;
    state.status = status;
    state.error = error ? String(error) : null;
    resolve(state);
  };
  window[${JSON.stringify(HEAD_INJECTION_STATE_KEY)}] = state;
  window[${JSON.stringify(HEAD_INJECTION_PROMISE_KEY)}] = new Promise((r) => { resolve = r; });
  window[${JSON.stringify(HEAD_INJECTION_DONE_KEY)}] = finish;
  window[${JSON.stringify(HEAD_INJECTION_AFTER_KEY)}] = () => {
    inBlocking = false;
    if (!settled) {
      finish("error", lastError || "Injected script failed to execute");
    }
  };
})();`;
}

function buildModuleTrackerSetupScript(): string {
  return `(() => {
  let resolve;
  let settled = false;
  let started = false;
  let inSync = false;
  let lastError = null;
  const state = { done: false, started: false, status: "pending", error: null };
  const isInlineErr = (ev) => {
    if (!ev) return false;
    const fn = typeof ev.filename === "string" ? ev.filename : "";
    return !fn || fn === window.location.href;
  };
  const extractErr = (ev) =>
    (ev && (ev.message || (ev.error && ev.error.message))) || "Injected module script error";
  const onError = (ev) => {
    if (settled) return;
    if (inSync) {
      finish("error", extractErr(ev));
      return;
    }
    if (isInlineErr(ev)) {
      const msg = extractErr(ev);
      lastError = msg;
      if (started) {
        finish("error", msg);
      }
    }
  };
  const onLoad = () => {
    if (settled || started) return;
    window.setTimeout(() => {
      if (!settled && !started) {
        finish("error", lastError || "Injected module script failed to execute");
      }
    }, 0);
  };
  window.addEventListener("error", onError);
  window.addEventListener("load", onLoad, { once: true });
  const finish = (status, error) => {
    if (settled) return;
    settled = true;
    inSync = false;
    window.removeEventListener("error", onError);
    window.removeEventListener("load", onLoad);
    state.done = true;
    state.status = status;
    state.error = error ? String(error) : null;
    resolve(state);
  };
  window[${JSON.stringify(HEAD_INJECTION_STATE_KEY)}] = state;
  window[${JSON.stringify(HEAD_INJECTION_PROMISE_KEY)}] = new Promise((r) => { resolve = r; });
  window[${JSON.stringify(HEAD_INJECTION_START_KEY)}] = () => {
    started = true;
    inSync = true;
    state.started = true;
    queueMicrotask(() => { inSync = false; });
  };
  window[${JSON.stringify(HEAD_INJECTION_DONE_KEY)}] = finish;
  window[${JSON.stringify(HEAD_INJECTION_AFTER_KEY)}] = () => {
    if (!settled && !started) {
      finish("error", lastError || "Injected module script failed to parse or load");
    }
  };
})();`;
}

function buildModuleBindScript(): string {
  return `(() => {
  const cur = document.currentScript;
  const target = cur && cur.previousElementSibling;
  if (target && target.tagName === "SCRIPT") {
    target.addEventListener("error", () => {
      const done = window[${JSON.stringify(HEAD_INJECTION_DONE_KEY)}];
      if (typeof done === "function") done("error", "Injected module script failed to load");
    }, { once: true });
  }
})();`;
}

/**
 * Builds the HTML tags (`<style>` and/or `<script>` / `<script type="module">`)
 * to inject into `<head>` as HTML streams in.
 */
export function buildHeadInjectionTags(
  config: HeadInjectionConfig,
  options: { trackScriptExecution?: boolean } = {}
): string {
  const normalized = normalizeHeadInjectionConfig(config);
  if (!normalized) return "";

  const track = options.trackScriptExecution !== false;
  const parts: string[] = [];

  if (normalized.style) {
    parts.push(
      `<style ${HEAD_INJECTION_ATTR}="style">${escapeInlineStyleContent(normalized.style)}</style>`
    );
  }

  if (normalized.script) {
    const mode = normalizeScriptInjectionType(normalized.scriptType);
    const escapedJs = escapeInlineScriptContent(normalized.script);

    if (!track) {
      if (mode === "module") {
        parts.push(
          `<script type="module" ${HEAD_INJECTION_ATTR}="script">${escapedJs}</script>`
        );
      } else {
        parts.push(`<script ${HEAD_INJECTION_ATTR}="script">${escapedJs}</script>`);
      }
    } else if (mode === "module") {
      parts.push(
        `<script ${HEAD_INJECTION_ATTR}="tracker">${buildModuleTrackerSetupScript()}</script>`,
        `<script type="module" ${HEAD_INJECTION_ATTR}="script">window.${HEAD_INJECTION_START_KEY}?.();${escapedJs}\n;window.${HEAD_INJECTION_DONE_KEY}?.("ok");</script>`,
        `<script ${HEAD_INJECTION_ATTR}="tracker-bind">${buildModuleBindScript()}</script>`,
        `<script type="module" ${HEAD_INJECTION_ATTR}="tracker-after">window.${HEAD_INJECTION_AFTER_KEY}?.();</script>`
      );
    } else {
      parts.push(
        `<script ${HEAD_INJECTION_ATTR}="tracker">${buildBlockingTrackerSetupScript()}</script>`,
        `<script ${HEAD_INJECTION_ATTR}="script">${escapedJs}\n;window.${HEAD_INJECTION_DONE_KEY}?.("ok");</script>`,
        `<script ${HEAD_INJECTION_ATTR}="tracker-after">window.${HEAD_INJECTION_AFTER_KEY}?.();</script>`
      );
    }
  }

  return parts.join("");
}

/**
 * Injects configured `<style>` and `<script>` / `<script type="module">` tags
 * into the document's `<head>` while preserving valid HTML structure.
 */
export function injectHeadCodeIntoHtml(
  html: string,
  config?: HeadInjectionConfig | null,
  options: { trackScriptExecution?: boolean } = {}
): string {
  if (!config) return html;
  const tags = buildHeadInjectionTags(config, options);
  if (!tags) return html;

  const { index, wrapInHead } = findHeadEndInsertionIndex(html);
  const payload = wrapInHead ? `<head>${tags}</head>` : tags;
  return html.slice(0, index) + payload + html.slice(index);
}
