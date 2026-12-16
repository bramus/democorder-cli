import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

export const MIN_CHROME_MAJOR_VERSION = 153;

export const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Extracts the major version number from a CDP `Browser.getVersion` product
 * string (e.g. `"Chrome/161.0.8216.0"` or `"HeadlessChrome/153.0.7103.0"`).
 */
export function parseChromeMajorVersion(product: unknown): number | null {
  if (typeof product !== "string") return null;
  const match = product.match(/\/(\d+)\./);
  if (!match) return null;
  const major = Number.parseInt(match[1], 10);
  return Number.isInteger(major) && major > 0 ? major : null;
}

/**
 * Formats a concise browser label from a CDP `Browser.getVersion` product
 * string (e.g. `"Chrome 153"` or `"Chromium 154"`).
 */
export function formatBrowserLabel(product: unknown): string {
  const isChromium = typeof product === "string" && /^chromium\//i.test(product);
  const name = isChromium ? "Chromium" : "Chrome";
  const major = parseChromeMajorVersion(product);
  return major !== null ? `${name} ${major}` : name;
}

/**
 * Verifies the connected Chrome/Chromium binary meets the Chrome 153+ minimum
 * required for native CDP `Page.startScreenRecording`.
 */
export function assertSupportedChromeVersion(product: unknown): void {
  const major = parseChromeMajorVersion(product);
  if (major !== null && major < MIN_CHROME_MAJOR_VERSION) {
    throw new Error(
      `Google Chrome ${MIN_CHROME_MAJOR_VERSION}+ is required for native screen recording (detected ${String(product)}). Upgrade Chrome or pass --chrome <path>.`
    );
  }
}

export interface CdpSession {
  ws: WebSocket;
  send: <T = Record<string, unknown>>(
    method: string,
    params?: Record<string, unknown>
  ) => Promise<T>;
  on: (method: string, cb: (params: Record<string, unknown>) => void) => () => void;
  once: (method: string, timeoutMs?: number) => Promise<Record<string, unknown>>;
}

export interface LaunchedChrome {
  chrome: ChildProcess;
  pageWsUrl: string;
  /** Returns recent non-empty stderr lines emitted by Chrome (bounded ring buffer). */
  getStderrLines: () => string[];
  /** Subscribes to subsequent Chrome stderr lines; returns an unsubscribe callback. */
  onStderrLine: (cb: (line: string) => void) => () => void;
}

export type BrowserDisplayMode = "auto" | "headless" | "headful";

export interface ResolvedHeadlessMode {
  headless: boolean;
  reason: "explicit" | "high-fps" | "default" | "no-gui-fallback";
}

/**
 * Returns whether the host environment appears to have a GUI display server
 * capable of running headful Chrome (always true on macOS/Windows; checks
 * `DISPLAY` / `WAYLAND_DISPLAY` on Linux/Unix).
 */
export function hasGuiDisplay(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env
): boolean {
  if (platform === "darwin" || platform === "win32") return true;
  return Boolean(env.DISPLAY || env.WAYLAND_DISPLAY);
}

/**
 * Resolves whether Chrome should launch in `--headless=new` or headful mode.
 *
 * Headless Chrome drives `requestAnimationFrame` and Viz composition from a
 * synthetic 60 Hz timer regardless of `Page.startScreenRecording.frameRate`.
 * In `"auto"` mode, recordings above 60 fps switch to headful mode when a GUI
 * display is available so Chrome locks onto the display's native VSync (e.g.
 * 120 Hz ProMotion on macOS).
 */
export function resolveHeadlessMode(
  mode: BrowserDisplayMode | undefined,
  fps: number,
  guiAvailable = hasGuiDisplay()
): ResolvedHeadlessMode {
  if (mode === "headless") {
    return { headless: true, reason: "explicit" };
  }
  if (mode === "headful") {
    return { headless: false, reason: "explicit" };
  }
  if (Number.isFinite(fps) && fps > 60) {
    if (guiAvailable) {
      return { headless: false, reason: "high-fps" };
    }
    return { headless: true, reason: "no-gui-fallback" };
  }
  return { headless: true, reason: "default" };
}

export function findChrome(explicitPath?: string | null): string {
  const override = explicitPath || process.env.CHROME_BIN;
  if (override) {
    if (override.includes("\0")) {
      throw new Error("Chrome binary path contains invalid characters.");
    }
    const resolved = path.resolve(override);
    if (!fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) {
      throw new Error(`Chrome binary not found at "${override}".`);
    }
    return resolved;
  }

  const candidates = [
    "/Applications/Google Chrome Canary.app/Contents/MacOS/Google Chrome Canary",
    "/Applications/Google Chrome Dev.app/Contents/MacOS/Google Chrome Dev",
    "/Applications/Google Chrome Beta.app/Contents/MacOS/Google Chrome Beta",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    "/usr/bin/google-chrome-unstable",
    "/usr/bin/google-chrome-beta",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
  ];

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }

  throw new Error(
    `Could not find Google Chrome ${MIN_CHROME_MAJOR_VERSION}+ (Canary/Dev/Beta/Stable). Set CHROME_BIN or pass --chrome <path>.`
  );
}

export async function createCdpSession(wsUrl: string): Promise<CdpSession> {
  const ws = new WebSocket(wsUrl);

  await new Promise<void>((resolve, reject) => {
    const cleanup = () => {
      ws.removeEventListener("open", onOpen);
      ws.removeEventListener("error", onError);
      ws.removeEventListener("close", onClose);
    };
    const onOpen = () => {
      cleanup();
      resolve();
    };
    const onError = (event: Event) => {
      cleanup();
      const ev = event as { message?: string; error?: { message?: string } };
      const detail = ev?.message || ev?.error?.message || "WebSocket connection failed";
      reject(new Error(`CDP WebSocket error: ${detail}`));
    };
    const onClose = (event: Event) => {
      cleanup();
      const ev = event as { code?: number };
      reject(
        new Error(
          `CDP WebSocket closed before opening (code ${ev?.code ?? "unknown"})`
        )
      );
    };
    ws.addEventListener("open", onOpen);
    ws.addEventListener("error", onError);
    ws.addEventListener("close", onClose);
  });

  let nextId = 1;
  let disconnectError: Error | null = null;
  const pending = new Map<
    number,
    { resolve: (val: unknown) => void; reject: (err: Error) => void }
  >();
  const listeners = new Map<string, Set<(params: Record<string, unknown>) => void>>();
  const disconnectWaiters = new Set<(err: Error) => void>();

  const rejectAllPending = (err: Error) => {
    if (!disconnectError) {
      disconnectError = err;
    }
    for (const { reject } of pending.values()) {
      reject(disconnectError);
    }
    pending.clear();
    for (const rejectWaiter of [...disconnectWaiters]) {
      rejectWaiter(disconnectError);
    }
    disconnectWaiters.clear();
  };

  ws.addEventListener("error", (event: Event) => {
    const ev = event as { message?: string; error?: { message?: string } };
    const detail = ev?.message || ev?.error?.message || "WebSocket error";
    rejectAllPending(new Error(`CDP WebSocket error: ${detail}`));
  });

  ws.addEventListener("close", (event: Event) => {
    const ev = event as { code?: number; reason?: string };
    const reason = ev?.reason ? ` (${ev.reason})` : "";
    rejectAllPending(
      new Error(`CDP WebSocket closed (code ${ev?.code ?? "unknown"})${reason}`)
    );
  });

  ws.addEventListener("message", (event: MessageEvent) => {
    const msg = JSON.parse(String(event.data)) as {
      id?: number;
      method?: string;
      params?: Record<string, unknown>;
      result?: unknown;
      error?: { code: number; message: string };
    };
    if (msg.id && pending.has(msg.id)) {
      const entry = pending.get(msg.id)!;
      pending.delete(msg.id);
      if (msg.error) {
        entry.reject(new Error(`CDP ${msg.error.code}: ${msg.error.message}`));
      } else {
        entry.resolve(msg.result);
      }
    } else if (msg.method && listeners.has(msg.method)) {
      for (const cb of [...listeners.get(msg.method)!]) {
        cb(msg.params ?? {});
      }
    }
  });

  const send: CdpSession["send"] = <T = Record<string, unknown>>(
    method: string,
    params: Record<string, unknown> = {}
  ): Promise<T> => {
    if (ws.readyState !== WebSocket.OPEN) {
      return Promise.reject(
        disconnectError ??
          new Error(
            `Cannot send CDP command "${method}": WebSocket is not open (readyState=${ws.readyState})`
          )
      );
    }
    return new Promise<T>((resolve, reject) => {
      const id = nextId++;
      pending.set(id, {
        resolve: resolve as (val: unknown) => void,
        reject,
      });
      try {
        ws.send(JSON.stringify({ id, method, params }));
      } catch (err) {
        pending.delete(id);
        reject(err as Error);
      }
    });
  };

  const on: CdpSession["on"] = (method, cb) => {
    if (!listeners.has(method)) listeners.set(method, new Set());
    listeners.get(method)!.add(cb);
    return () => {
      listeners.get(method)?.delete(cb);
    };
  };

  const once: CdpSession["once"] = (method, timeoutMs = 15000) => {
    if (ws.readyState !== WebSocket.OPEN) {
      return Promise.reject(
        disconnectError ??
          new Error(
            `Cannot wait for CDP event "${method}": WebSocket is not open (readyState=${ws.readyState})`
          )
      );
    }
    return new Promise((resolve, reject) => {
      const onDisconnect = (err: Error) => {
        clearTimeout(timer);
        off();
        disconnectWaiters.delete(onDisconnect);
        reject(err);
      };
      const timer = setTimeout(() => {
        off();
        disconnectWaiters.delete(onDisconnect);
        reject(new Error(`Timed out waiting for CDP event ${method}`));
      }, timeoutMs);
      const off = on(method, (params) => {
        clearTimeout(timer);
        off();
        disconnectWaiters.delete(onDisconnect);
        resolve(params);
      });
      disconnectWaiters.add(onDisconnect);
    });
  };

  return { ws, send, on, once };
}

export async function launchChrome(
  chromeBin: string,
  profileDir: string,
  extraFlags: string[] = [],
  options: { headless?: boolean } = {}
): Promise<LaunchedChrome> {
  const headless = options.headless !== false;
  const hasLoggingFlag = extraFlags.some(
    (f) => f === "--enable-logging" || f.startsWith("--enable-logging=")
  );
  const hasLogLevelFlag = extraFlags.some((f) => f.startsWith("--log-level="));
  const args = [
    ...(headless ? ["--headless=new"] : []),
    "--no-first-run",
    "--no-default-browser-check",
    "--password-store=basic",
    "--use-mock-keychain",
    "--hide-scrollbars",
    "--mute-audio",
    "--autoplay-policy=no-user-gesture-required",
    "--enable-experimental-web-platform-features",
    "--enable-gpu-rasterization",
    "--disable-background-timer-throttling",
    "--disable-renderer-backgrounding",
    "--disable-backgrounding-occluded-windows",
    "--remote-debugging-port=0",
    "--remote-debugging-address=127.0.0.1",
    "--remote-allow-origins=*",
    ...(hasLoggingFlag ? [] : ["--enable-logging=stderr"]),
    ...(hasLogLevelFlag ? [] : ["--log-level=2"]),
    `--user-data-dir=${profileDir}`,
    ...extraFlags,
    "about:blank",
  ];

  const chrome = spawn(chromeBin, args, {
    stdio: ["ignore", "ignore", "pipe"],
    shell: false,
  });

  const MAX_STDERR_LINES = 80;
  const MAX_STDERR_LINE_LENGTH = 512;
  const stderrLines: string[] = [];
  const stderrListeners = new Set<(line: string) => void>();
  let stderrRemainder = "";

  const pushStderrLine = (rawLine: string) => {
    const trimmed = rawLine.trim();
    if (!trimmed) return;
    const bounded =
      trimmed.length > MAX_STDERR_LINE_LENGTH
        ? `${trimmed.slice(0, MAX_STDERR_LINE_LENGTH)}…`
        : trimmed;
    stderrLines.push(bounded);
    if (stderrLines.length > MAX_STDERR_LINES) {
      stderrLines.shift();
    }
    for (const cb of [...stderrListeners]) {
      try {
        cb(bounded);
      } catch {
        // Ignore listener errors so stderr draining never breaks
      }
    }
  };

  chrome.stderr?.on("data", (chunk: Buffer) => {
    stderrRemainder += chunk.toString();
    const parts = stderrRemainder.split(/\r?\n/);
    stderrRemainder = parts.pop() ?? "";
    for (const part of parts) {
      pushStderrLine(part);
    }
  });
  chrome.stderr?.once("end", () => {
    if (stderrRemainder) {
      pushStderrLine(stderrRemainder);
      stderrRemainder = "";
    }
  });

  const getStderrLines = (): string[] => [...stderrLines];
  const onStderrLine = (cb: (line: string) => void): (() => void) => {
    stderrListeners.add(cb);
    return () => {
      stderrListeners.delete(cb);
    };
  };

  const terminateChrome = async () => {
    if (!chrome.pid || chrome.exitCode !== null) return;
    try {
      chrome.kill("SIGTERM");
    } catch {
      return;
    }
    await sleep(150);
    if (chrome.exitCode === null) {
      try {
        chrome.kill("SIGKILL");
      } catch {
        // Ignore if exited
      }
    }
  };

  try {
    const browserWsUrl = await new Promise<string>((resolve, reject) => {
      let stderrBuf = "";
      let settled = false;

      const cleanup = () => {
        clearTimeout(timer);
        chrome.stderr?.off("data", onStderr);
        chrome.off("exit", onExit);
        chrome.off("error", onError);
      };

      const onStderr = (chunk: Buffer) => {
        stderrBuf += chunk.toString();
        const match = stderrBuf.match(
          /DevTools listening on (ws:\/\/127\.0\.0\.1:\d+\/devtools\/browser\/[^\s]+)/
        );
        if (match && !settled) {
          settled = true;
          cleanup();
          resolve(match[1]);
        }
      };

      const onExit = (code: number | null) => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(new Error(`Chrome exited early (${code}):\n${stderrBuf}`));
      };

      const onError = (err: Error) => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(new Error(`Failed to spawn Chrome: ${err.message}`));
      };

      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        cleanup();
        try {
          chrome.kill("SIGTERM");
        } catch {}
        reject(new Error(`Timed out starting Chrome:\n${stderrBuf}`));
      }, 20000);

      chrome.stderr?.on("data", onStderr);
      chrome.once("exit", onExit);
      chrome.once("error", onError);
    });

    const { origin } = new URL(browserWsUrl.replace(/^ws:/, "http:"));
    const listRes = await fetch(`${origin}/json/list`);
    if (!listRes.ok) {
      throw new Error(`Chrome /json/list returned HTTP ${listRes.status}`);
    }
    const targets = (await listRes.json()) as Array<{
      type?: string;
      webSocketDebuggerUrl?: string;
    }>;
    const pageTarget = targets.find((t) => t.type === "page");
    if (!pageTarget?.webSocketDebuggerUrl) {
      throw new Error("Could not find Chrome page debugging target.");
    }

    return {
      chrome,
      pageWsUrl: pageTarget.webSocketDebuggerUrl,
      getStderrLines,
      onStderrLine,
    };
  } catch (err) {
    await terminateChrome();
    throw err;
  }
}
