import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fsp from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { buildPageBootstrapScript } from "../dist/cli/bootstrap.js";
import {
  assertSupportedChromeVersion,
  findChrome,
  formatBrowserLabel,
  hasGuiDisplay,
  MIN_CHROME_MAJOR_VERSION,
  parseChromeMajorVersion,
  resolveHeadlessMode,
} from "../dist/cli/cdp.js";
import { buildCfrFilterPrefix, findFfmpeg } from "../dist/cli/encode.js";
import {
  computeDejitteredPtsTicks,
  patchFragmentedMp4TimestampsBuffer,
} from "../dist/cli/mp4-timestamps.js";
import {
  buildPathsInDir,
  buildRemoteFetchUrl,
  decodeHtmlResponseBody,
  detectScreenRecordingServiceFailure,
  drainScreenRecordingStream,
  extractHtmlCharset,
  formatScreenRecordingAbortedError,
  isHtmlContentType,
  loadRecordingJsonFile,
  recordJob,
  resolveCaptureSpeed,
  resolveJobOutputPaths,
  rewriteHtmlResponseHeaders,
  SCREEN_RECORDING_IO_CHUNK_BYTES,
} from "../dist/cli/recorder.js";

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CLI_BIN = path.resolve(__dirname, "../dist/cli/index.js");

const SAMPLE_RECORDING = {
  name: "Scroll Snap Coverflow",
  url: "https://codepen.io/bramus/pen/01839e40-85b0-751f-b738-ab96c6e018a7",
  fps: 30,
  viewport: { width: 960, height: 720 },
  steps: [{ action: "wait", duration: 300 }],
};

describe("democorder remote URL support", () => {
  let server;
  let baseUrl;
  let tmpDir;

  before(async () => {
    tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), "democorder-test-"));
    server = http.createServer((req, res) => {
      const url = new URL(req.url || "/", "http://127.0.0.1");
      if (
        url.pathname === "/raw/coverflow.recording.json" ||
        url.pathname === "/r/rec-123/superSecretToken/coverflow.recording.json"
      ) {
        res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
        res.end(JSON.stringify(SAMPLE_RECORDING));
        return;
      }
      if (url.pathname === "/api/recording") {
        res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
        res.end(JSON.stringify(SAMPLE_RECORDING));
        return;
      }
      if (url.pathname === "/redirect-ok") {
        res.writeHead(302, { Location: "/raw/coverflow.recording.json" });
        res.end();
        return;
      }
      if (url.pathname === "/redirect-301") {
        res.writeHead(301, { Location: "/raw/coverflow.recording.json" });
        res.end();
        return;
      }
      if (url.pathname === "/redirect-loop") {
        res.writeHead(302, { Location: "/redirect-loop" });
        res.end();
        return;
      }
      if (url.pathname === "/redirect-bad-proto") {
        res.writeHead(302, { Location: "file:///etc/passwd" });
        res.end();
        return;
      }
      if (url.pathname === "/invalid-json") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end("{ not valid json");
        return;
      }
      if (url.pathname === "/polluted.json") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          `{"__proto__":{"polluted":true},"name":"Safe","url":"https://example.com/","steps":[{"action":"wait","duration":200}]}`
        );
        return;
      }
      if (url.pathname === "/huge.json") {
        const payload = "x".repeat(2 * 1024 * 1024 + 64);
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(payload);
        return;
      }
      if (url.pathname === "/inject-test.html") {
        res.writeHead(200, {
          "Content-Type": "text/html; charset=utf-8",
          "Content-Security-Policy": "default-src 'self'; style-src 'self'; script-src 'self'",
        });
        res.end(`<!doctype html>
<html>
<head>
  <meta charset="utf-8">
  <title>Inject Test</title>
  <style>.banner { display: flex; background: red; width: 100px; height: 40px; }</style>
</head>
<body>
  <div id="banner" class="banner">Banner</div>
  <div id="status">init</div>
  <script src="/body-check.js"></script>
</body>
</html>`);
        return;
      }
      if (url.pathname === "/body-check.js") {
        res.writeHead(200, { "Content-Type": "text/javascript; charset=utf-8" });
        res.end(`
          window.__events = window.__events || [];
          window.__events.push("body-script");
          window.__bannerDisplayAtBody = getComputedStyle(document.getElementById("banner")).display;
        `);
        return;
      }
      if (url.pathname === "/helper-mod.js") {
        res.writeHead(200, { "Content-Type": "text/javascript; charset=utf-8" });
        res.end(`export const MOD_LABEL = "loaded-from-module";\n`);
        return;
      }
      if (url.pathname === "/preferences-test.html") {
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        res.end(`<!doctype html>
<html>
<head>
  <meta charset="utf-8">
  <title>Preferences Test</title>
  <style>
    body { margin: 0; font-family: sans-serif; background: #ffffff; color: #111111; }
    @media (prefers-color-scheme: dark) { body { background: #10141c; color: #f1f5f9; } }
    @media (prefers-reduced-motion: reduce) {
      *, *::before, *::after { transition-duration: 0.01ms !important; }
    }
  </style>
</head>
<body>
  <main id="app">Preferences Test</main>
  <script>
    window.__prefSnapshots = [];
    const seen = new Set();
    const recordHudSnapshot = (hud) => {
      if (!hud || hud.dataset.visible !== "true") return;
      const titleEl = hud.querySelector("[data-dc-pref-title]");
      const valueEl = hud.querySelector("[data-dc-pref-value]");
      const valText = valueEl?.textContent || "";
      if (!valText || seen.has(valText)) return;
      seen.add(valText);
      const hudCs = getComputedStyle(hud);
      const titleCs = titleEl ? getComputedStyle(titleEl) : null;
      const valueCs = valueEl ? getComputedStyle(valueEl) : null;
      window.__prefSnapshots.push({
        title: titleEl?.textContent || "",
        value: valText,
        bg: hudCs.backgroundColor,
        color: valueCs?.color || "",
        borderRadius: hudCs.borderRadius,
        forcedColorAdjust: hudCs.forcedColorAdjust,
        titleFontSize: parseFloat(titleCs?.fontSize || "0"),
        valueFontSize: parseFloat(valueCs?.fontSize || "0"),
        colorSchemeDark: matchMedia("(prefers-color-scheme: dark)").matches,
        reducedMotion: matchMedia("(prefers-reduced-motion: reduce)").matches,
        forcedColorsActive: matchMedia("(forced-colors: active)").matches,
        contrastMore: matchMedia("(prefers-contrast: more)").matches,
        contrastLess: matchMedia("(prefers-contrast: less)").matches,
        reducedTransparency: matchMedia("(prefers-reduced-transparency: reduce)").matches,
      });
    };
    const mo = new MutationObserver(() => {
      const hud = document.getElementById("__record_pref_hud");
      if (hud) recordHudSnapshot(hud);
    });
    mo.observe(document.documentElement, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ["data-visible"],
    });
  </script>
</body>
</html>`);
        return;
      }
      if (url.pathname === "/scroll-test.html") {
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        res.end(`<!doctype html>
<html>
<head>
  <meta charset="utf-8">
  <title>Scroll Smoothness Test</title>
  <style>
    html, body { margin: 0; padding: 0; }
    .spacer { height: 5000px; background: linear-gradient(#fff, #1b74e7); }
  </style>
</head>
<body>
  <div class="spacer"></div>
  <img src="/slow-lazy.png" loading="lazy" width="100" height="100" style="position:absolute; top:4500px;">
  <script>
    window.__overlayToggles = 0;
    document.addEventListener("toggle", (ev) => {
      if (ev.target && ev.target.id === "__record_overlay") {
        window.__overlayToggles += 1;
      }
    }, true);
  </script>
</body>
</html>`);
        return;
      }
      res.writeHead(404, { "Content-Type": "text/plain" });
      res.end("Not found");
    });

    await new Promise((resolve) => {
      server.listen(0, "127.0.0.1", () => resolve());
    });
    const addr = server.address();
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  after(async () => {
    await new Promise((resolve) => server?.close(() => resolve()));
    if (tmpDir) {
      await fsp.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    }
  });

  it("busts GitHub Gist CDN cache only on gist.githubusercontent.com URLs without existing cache param", () => {
    const gistUrl = new URL(
      "https://gist.githubusercontent.com/bramus/abc123/raw/demo.recording.json"
    );
    assert.equal(
      buildRemoteFetchUrl(gistUrl, 1700000000000),
      "https://gist.githubusercontent.com/bramus/abc123/raw/demo.recording.json?_dc=1700000000000"
    );

    const preBusted = new URL(
      "https://gist.githubusercontent.com/bramus/abc123/raw/demo.recording.json?v=42"
    );
    assert.equal(
      buildRemoteFetchUrl(preBusted, 1700000000000),
      "https://gist.githubusercontent.com/bramus/abc123/raw/demo.recording.json?v=42"
    );

    const genericUrl = new URL("https://example.com/demo.recording.json");
    assert.equal(
      buildRemoteFetchUrl(genericUrl, 1700000000000),
      "https://example.com/demo.recording.json"
    );
  });

  it("downloads, validates, and follows redirects for remote recording JSON URLs", async () => {
    const direct = await loadRecordingJsonFile(`${baseUrl}/raw/coverflow.recording.json`);
    assert.equal(direct.config.name, "Scroll Snap Coverflow");
    assert.equal(
      direct.resolvedUrl,
      "https://01839e40-85b0-751f-b738-ab96c6e018a7.codepen.dev/?animations=run&type=embed"
    );
    assert.equal(direct.urlKind, "codepen-v2");
    assert.equal(direct.sourceUrl, `${baseUrl}/raw/coverflow.recording.json`);

    const redirected = await loadRecordingJsonFile(`${baseUrl}/redirect-ok`);
    assert.equal(redirected.config.name, "Scroll Snap Coverflow");
    assert.equal(redirected.sourceUrl, `${baseUrl}/raw/coverflow.recording.json`);

    const redirected301 = await loadRecordingJsonFile(`${baseUrl}/redirect-301`);
    assert.equal(redirected301.config.name, "Scroll Snap Coverflow");
    assert.equal(redirected301.sourceUrl, `${baseUrl}/raw/coverflow.recording.json`);

    const sanitized = await loadRecordingJsonFile(`${baseUrl}/polluted.json`);
    assert.equal(({}).polluted, undefined);
    assert.equal(Object.prototype.hasOwnProperty.call(sanitized.config, "__proto__"), false);
  });

  it("rejects HTTP errors, invalid JSON, bad redirects, credentials, and oversized payloads", async () => {
    await assert.rejects(
      () => loadRecordingJsonFile(`${baseUrl}/missing.json`),
      /HTTP 404/
    );
    await assert.rejects(
      () => loadRecordingJsonFile(`${baseUrl}/invalid-json`),
      /Invalid JSON/
    );
    await assert.rejects(
      () => loadRecordingJsonFile(`${baseUrl}/redirect-loop`),
      /Too many redirects/
    );
    await assert.rejects(
      () => loadRecordingJsonFile(`${baseUrl}/redirect-bad-proto`),
      /Unsupported recording URL protocol/
    );
    await assert.rejects(
      () => loadRecordingJsonFile(`${baseUrl}/huge.json`),
      /size limit/
    );
    await assert.rejects(
      () => loadRecordingJsonFile("https://user:pass@example.com/demo.json"),
      /embedded credentials/
    );
  });

  it("derives traversal-safe output paths and config-based fallback stems", () => {
    const paths = buildPathsInDir(tmpDir, "../../etc/passwd.recording.json");
    assert.equal(path.dirname(paths.mp4Path), path.resolve(tmpDir));
    assert.equal(path.basename(paths.mp4Path), "passwd.mp4");

    const job = {
      jsonPath: `${baseUrl}/api/recording?id=1`,
      isRemoteUrl: true,
      deriveStemFromConfig: true,
      mp4Path: path.join(tmpDir, "recording.mp4"),
      av1Path: path.join(tmpDir, "recording-av1.mp4"),
      posterPath: path.join(tmpDir, "recording.avif"),
      label: `${baseUrl}/api/recording?id=1`,
    };
    const resolved = resolveJobOutputPaths(job, SAMPLE_RECORDING);
    assert.equal(path.basename(resolved.mp4Path), "scroll-snap-coverflow.mp4");
    assert.equal(path.basename(resolved.av1Path), "scroll-snap-coverflow-av1.mp4");
    assert.equal(path.basename(resolved.posterPath), "scroll-snap-coverflow.avif");
  });

  it("supports --dry-run on remote URLs and mixed local + URL inputs", async () => {
    const localJson = path.join(tmpDir, "local-demo.recording.json");
    await fsp.writeFile(localJson, JSON.stringify(SAMPLE_RECORDING), "utf8");

    const { stdout } = await execFileAsync(
      process.execPath,
      [
        CLI_BIN,
        "--dry-run",
        "-o",
        `${tmpDir}${path.sep}`,
        `${baseUrl}/r/rec-123/superSecretToken/coverflow.recording.json`,
        `${baseUrl}/api/recording?id=42`,
        localJson,
      ],
      { cwd: tmpDir }
    );

    assert.match(stdout, /Validating 3 recording source\(s\)/);
    assert.match(
      stdout,
      /✔ coverflow\.recording\.json \(1 step, ~300ms\) → 01839e40-85b0-751f-b738-ab96c6e018a7\.codepen\.dev → \.\/coverflow\.mp4/
    );
    assert.match(stdout, /\.\/scroll-snap-coverflow\.mp4/);
    assert.match(stdout, /\.\/local-demo\.mp4/);
    assert.doesNotMatch(stdout, /superSecretToken/);
    assert.doesNotMatch(stdout, /Resolves via/);
    assert.match(stdout, /All recording sources are valid/);
  });

  it("outputs the Democorder banner with package version on startup and --help", async () => {
    const pkg = JSON.parse(
      await fsp.readFile(path.resolve(__dirname, "../package.json"), "utf8")
    );
    const bannerLine = `🌸 The Democorder v${pkg.version}`;

    const help = await execFileAsync(process.execPath, [CLI_BIN, "--help"]);
    assert.equal(help.stdout.startsWith(`${bannerLine}\n\n`), true);
    assert.match(help.stdout, /Chrome 153\+/);
    assert.match(help.stdout, /Page\.startScreenRecording/);
    assert.match(help.stdout, /The Democorder Studio direct URLs/);
    assert.doesNotMatch(help.stdout, /GitHub Gist raw links/);
    assert.match(help.stdout, /--verbose/);
    assert.match(help.stdout, /-q, --quiet/);
    assert.match(help.stdout, /--capture-speed/);

    const localJson = path.join(tmpDir, "banner-demo.recording.json");
    await fsp.writeFile(localJson, JSON.stringify(SAMPLE_RECORDING), "utf8");

    const dry = await execFileAsync(process.execPath, [CLI_BIN, "--dry-run", localJson]);
    assert.equal(dry.stdout.startsWith(`\n${bannerLine}\n`), true);

    const quiet = await execFileAsync(process.execPath, [
      CLI_BIN,
      "--quiet",
      "--dry-run",
      localJson,
    ]);
    assert.equal(quiet.stdout.includes(bannerLine), false);

    // postbuild preserves package metadata in dist/package.json while stripping democorder-lib
    const distPkg = JSON.parse(
      await fsp.readFile(path.resolve(__dirname, "../dist/package.json"), "utf8")
    );
    assert.equal(distPkg.homepage, "https://democorder.app");
    assert.equal(distPkg.author, pkg.author);
    assert.deepEqual(distPkg.keywords, pkg.keywords);
    assert.equal(distPkg.dependencies?.["democorder-lib"], undefined);
  });

  it("resolves capture speed to 1x by default and validates --capture-speed bounds in CLI", async () => {
    assert.equal(resolveCaptureSpeed(undefined, 30), 1);
    assert.equal(resolveCaptureSpeed("auto", 30), 1);
    assert.equal(resolveCaptureSpeed("auto", 24), 1);
    assert.equal(resolveCaptureSpeed(undefined, 60), 1);
    assert.equal(resolveCaptureSpeed("auto", 60), 1);
    assert.equal(resolveCaptureSpeed(1, 60), 1);
    assert.equal(resolveCaptureSpeed(0.5, 60), 0.5);
    assert.equal(resolveCaptureSpeed(0.25, 30), 0.25);

    const localJson = path.join(tmpDir, "speed-demo.recording.json");
    await fsp.writeFile(localJson, JSON.stringify(SAMPLE_RECORDING), "utf8");

    const okAuto = await execFileAsync(process.execPath, [
      CLI_BIN,
      "--dry-run",
      "--capture-speed=auto",
      localJson,
    ]);
    assert.match(okAuto.stdout, /All recording sources are valid/);

    const ok = await execFileAsync(process.execPath, [
      CLI_BIN,
      "--dry-run",
      "--capture-speed",
      "0.5",
      localJson,
    ]);
    assert.match(ok.stdout, /All recording sources are valid/);

    await assert.rejects(
      () =>
        execFileAsync(process.execPath, [
          CLI_BIN,
          "--dry-run",
          "--capture-speed",
          "2",
          localJson,
        ]),
      /Invalid --capture-speed/
    );

    await assert.rejects(
      () =>
        execFileAsync(process.execPath, [
          CLI_BIN,
          "--dry-run",
          "--capture-speed=0.05",
          localJson,
        ]),
      /Invalid --capture-speed/
    );
  });

  it("enforces Chrome 153+ major version requirement", () => {
    assert.equal(MIN_CHROME_MAJOR_VERSION, 153);
    assert.equal(parseChromeMajorVersion("Chrome/161.0.8216.0"), 161);
    assert.equal(parseChromeMajorVersion("HeadlessChrome/153.0.7103.0"), 153);
    assert.equal(parseChromeMajorVersion("Chromium/152.0.7000.0"), 152);
    assert.equal(parseChromeMajorVersion("unknown"), null);

    assert.equal(formatBrowserLabel("Chrome/161.0.8216.0"), "Chrome 161");
    assert.equal(formatBrowserLabel("HeadlessChrome/153.0.7103.0"), "Chrome 153");
    assert.equal(formatBrowserLabel("Chromium/154.0.0.0"), "Chromium 154");
    assert.equal(formatBrowserLabel(undefined), "Chrome");

    assert.doesNotThrow(() => assertSupportedChromeVersion("Chrome/153.0.0.0"));
    assert.doesNotThrow(() => assertSupportedChromeVersion("HeadlessChrome/161.0.8216.0"));
    assert.doesNotThrow(() => assertSupportedChromeVersion(undefined));
    assert.throws(
      () => assertSupportedChromeVersion("Chrome/152.0.7000.0"),
      /Google Chrome 153\+ is required/
    );
    assert.throws(
      () => assertSupportedChromeVersion("HeadlessChrome/145.0.0.0"),
      /Google Chrome 153\+ is required/
    );
  });

  it("drains Page.stopScreenRecording IO stream in bounded chunks and always closes the handle", async () => {
    assert.equal(SCREEN_RECORDING_IO_CHUNK_BYTES, 1024 * 1024);

    const payloadA = Buffer.from("ftypisom-chunk-1-");
    const payloadB = Buffer.from("moof-chunk-2");
    const calls = [];
    const responses = [
      { data: payloadA.toString("base64"), base64Encoded: true, eof: false },
      { data: payloadB.toString("base64"), base64Encoded: true, eof: true },
    ];
    let readIdx = 0;

    const mockSend = async (method, params) => {
      calls.push({ method, params });
      if (method === "IO.read") return responses[readIdx++];
      if (method === "IO.close") return {};
      throw new Error(`Unexpected method: ${method}`);
    };

    const destPath = path.join(tmpDir, "streamed-capture.mp4");
    const written = await drainScreenRecordingStream(mockSend, "stream-42", destPath);
    assert.equal(written, payloadA.byteLength + payloadB.byteLength);
    assert.deepEqual(await fsp.readFile(destPath), Buffer.concat([payloadA, payloadB]));
    assert.deepEqual(
      calls.map((c) => c.method),
      ["IO.read", "IO.read", "IO.close"]
    );
    assert.equal(calls[0].params.size, SCREEN_RECORDING_IO_CHUNK_BYTES);
    assert.equal(calls[2].params.handle, "stream-42");

    // Ensures IO.close runs even when IO.read throws and rejects empty streams
    let closedOnErr = false;
    await assert.rejects(
      () =>
        drainScreenRecordingStream(
          async (method) => {
            if (method === "IO.read") throw new Error("read failure");
            if (method === "IO.close") {
              closedOnErr = true;
              return {};
            }
            return {};
          },
          "stream-err",
          path.join(tmpDir, "err.mp4")
        ),
      /read failure/
    );
    assert.equal(closedOnErr, true);

    await assert.rejects(
      () =>
        drainScreenRecordingStream(
          async (method) => (method === "IO.read" ? { data: "", eof: true } : {}),
          "stream-empty",
          path.join(tmpDir, "empty.mp4")
        ),
      /empty screen recording stream/
    );
  });

  it("generates valid bootstrap scripts with scroll-triggered overlay scrollbars when enabled and omits them when disabled", () => {
    const baseOpts = {
      cursorEnabled: true,
      initialCursor: { x: 100, y: 100, visible: false, type: "default", pressed: false },
      hideSelectors: [],
      interceptAlert: false,
      alertOrigin: "example.com",
      captureSpeed: 1,
    };

    const offScript = buildPageBootstrapScript({ ...baseOpts, showScrollbars: false });
    assert.doesNotThrow(() => new Function(offScript));
    assert.equal(offScript.includes("const SHOW_SCROLLBAR = false;"), true);
    assert.equal(offScript.includes("function createOverlayScrollbarController("), false);
    assert.equal(offScript.includes("#__record_scrollbar"), false);

    const onScript = buildPageBootstrapScript({ ...baseOpts, showScrollbars: true });
    assert.doesNotThrow(() => new Function(onScript));
    assert.equal(onScript.includes("const SHOW_SCROLLBAR = true;"), true);
    assert.equal(onScript.includes("function createOverlayScrollbarController("), true);
    assert.equal(onScript.includes("forceHideNative: false"), true);
    assert.equal(onScript.includes("#__record_scrollbar"), false);
    assert.equal(onScript.includes("selectAllInput("), true);
    assert.equal(onScript.includes("dispatchChangeEvent("), true);
    assert.equal(onScript.includes("isTextTypeable:"), true);
    assert.equal(onScript.includes("isFocused:"), true);
    assert.equal(onScript.includes("setPreferenceNotification("), true);
    assert.equal(onScript.includes("__record_pref_hud"), true);
    assert.equal(onScript.includes("Applied user preference"), true);
    assert.equal(onScript.includes("forced-color-adjust: none !important"), true);
    assert.equal(onScript.includes("innerHTML"), false);
  });

  it("rewrites HTML Fetch response headers and decodes charsets safely for head injection", () => {
    assert.equal(extractHtmlCharset("text/html; charset=ISO-8859-1"), "ISO-8859-1");
    assert.equal(extractHtmlCharset('text/html; charset="utf-8"'), "utf-8");
    assert.equal(extractHtmlCharset("text/html"), "utf-8");
    assert.equal(isHtmlContentType("text/html; charset=utf-8"), true);
    assert.equal(isHtmlContentType("application/xhtml+xml"), true);
    assert.equal(isHtmlContentType("application/json"), false);
    assert.equal(isHtmlContentType("text/css"), false);

    const latin1Base64 = Buffer.from([0x63, 0x61, 0x66, 0xe9]).toString("base64");
    assert.equal(
      decodeHtmlResponseBody(latin1Base64, true, "text/html; charset=iso-8859-1"),
      "café"
    );

    const rewritten = rewriteHtmlResponseHeaders([
      { name: "Content-Type", value: "text/html; charset=iso-8859-1" },
      { name: "Content-Length", value: "1234" },
      { name: "Content-Encoding", value: "gzip" },
      { name: "Transfer-Encoding", value: "chunked" },
      { name: "X-Custom", value: "keep" },
    ]);
    assert.deepEqual(rewritten, [
      { name: "Content-Type", value: "text/html; charset=utf-8" },
      { name: "X-Custom", value: "keep" },
    ]);
  });

  it("injects style and blocking/module script into <head> as HTML streams in and waits before recording starts", async (t) => {
    let chromeBin;
    let ffmpegBin;
    try {
      chromeBin = findChrome();
      ffmpegBin = findFfmpeg();
    } catch {
      t.skip("Chrome 153+ or ffmpeg not available in this environment");
      return;
    }

    // 1. Style + Blocking <script> in <head> (runs BEFORE body script, even under strict CSP)
    const blockingJson = path.join(tmpDir, "inject-blocking.recording.json");
    await fsp.writeFile(
      blockingJson,
      JSON.stringify({
        url: `${baseUrl}/inject-test.html`,
        fps: 30,
        viewport: { width: 320, height: 240 },
        dpr: 1,
        waitBeforeStart: 0,
        style: ".banner { display: none; }",
        script: `
          window.__events = window.__events || [];
          window.__events.push("head-blocking:" + (document.body ? "has-body" : "no-body"));
        `,
        scriptType: "blocking",
        steps: [
          {
            action: "eval",
            expression: `(() => {
              const ev = window.__events || [];
              if (ev[0] !== "head-blocking:no-body" || ev[1] !== "body-script") {
                throw new Error("Unexpected execution order: " + JSON.stringify(ev));
              }
              if (window.__bannerDisplayAtBody !== "none") {
                throw new Error("Expected injected style before body script, got: " + window.__bannerDisplayAtBody);
              }
              return true;
            })()`,
          },
          { action: "wait", duration: 150 },
        ],
      }),
      "utf8"
    );

    const blockingOut = buildPathsInDir(tmpDir, "inject-blocking");
    await recordJob(
      {
        jsonPath: blockingJson,
        ...blockingOut,
        label: "inject-blocking.recording.json",
      },
      {
        chromeBin,
        ffmpegBin,
        av1Encoder: null,
        encodeAv1: false,
        generatePoster: false,
        keepFrames: false,
      }
    );
    const blockingStat = await fsp.stat(blockingOut.mp4Path);
    assert.ok(blockingStat.size > 0, "Should produce output MP4 after blocking head injection");

    // 2. Module <script type="module"> in <head> with static import + top-level await
    const moduleJson = path.join(tmpDir, "inject-module.recording.json");
    await fsp.writeFile(
      moduleJson,
      JSON.stringify({
        url: `${baseUrl}/inject-test.html`,
        fps: 30,
        viewport: { width: 320, height: 240 },
        dpr: 1,
        waitBeforeStart: 0,
        style: ".banner { display: none; }",
        script: `
          import { MOD_LABEL } from "./helper-mod.js";
          await new Promise((r) => setTimeout(r, 250));
          document.getElementById("status").textContent = MOD_LABEL;
          window.__moduleFinished = true;
        `,
        scriptType: "module",
        steps: [
          {
            action: "eval",
            expression: `(() => {
              if (!window.__moduleFinished) {
                throw new Error("Recording started before async module script finished!");
              }
              const txt = document.getElementById("status")?.textContent;
              if (txt !== "loaded-from-module") {
                throw new Error("Unexpected module DOM result: " + txt);
              }
              return true;
            })()`,
          },
          { action: "wait", duration: 150 },
        ],
      }),
      "utf8"
    );

    const moduleOut = buildPathsInDir(tmpDir, "inject-module");
    await recordJob(
      {
        jsonPath: moduleJson,
        ...moduleOut,
        label: "inject-module.recording.json",
      },
      {
        chromeBin,
        ffmpegBin,
        av1Encoder: null,
        encodeAv1: false,
        generatePoster: false,
        keepFrames: false,
      }
    );
    const moduleStat = await fsp.stat(moduleOut.mp4Path);
    assert.ok(moduleStat.size > 0, "Should produce output MP4 after async module head injection");

    // 3. Throwing injected script blocks recording from starting
    const errorJson = path.join(tmpDir, "inject-error.recording.json");
    await fsp.writeFile(
      errorJson,
      JSON.stringify({
        url: `${baseUrl}/inject-test.html`,
        fps: 30,
        viewport: { width: 320, height: 240 },
        dpr: 1,
        waitBeforeStart: 0,
        script: `throw new Error("intentional-head-boom");`,
        scriptType: "blocking",
        steps: [{ action: "wait", duration: 100 }],
      }),
      "utf8"
    );
    const errorOut = buildPathsInDir(tmpDir, "inject-error");
    await assert.rejects(
      () =>
        recordJob(
          {
            jsonPath: errorJson,
            ...errorOut,
            label: "inject-error.recording.json",
          },
          {
            chromeBin,
            ffmpegBin,
            av1Encoder: null,
            encodeAv1: false,
            generatePoster: false,
            keepFrames: false,
          }
        ),
      /Injected head JavaScript failed.*intentional-head-boom/
    );

    // 4. Rejected top-level await in module script also fails cleanly before recording starts
    const modErrorJson = path.join(tmpDir, "inject-mod-error.recording.json");
    await fsp.writeFile(
      modErrorJson,
      JSON.stringify({
        url: `${baseUrl}/inject-test.html`,
        fps: 30,
        viewport: { width: 320, height: 240 },
        dpr: 1,
        waitBeforeStart: 0,
        script: `await new Promise((r) => setTimeout(r, 40)); throw new Error("intentional-mod-boom");`,
        scriptType: "module",
        steps: [{ action: "wait", duration: 100 }],
      }),
      "utf8"
    );
    const modErrorOut = buildPathsInDir(tmpDir, "inject-mod-error");
    await assert.rejects(
      () =>
        recordJob(
          {
            jsonPath: modErrorJson,
            ...modErrorOut,
            label: "inject-mod-error.recording.json",
          },
          {
            chromeBin,
            ffmpegBin,
            av1Encoder: null,
            encodeAv1: false,
            generatePoster: false,
            keepFrames: false,
          }
        ),
      /Injected head JavaScript failed.*intentional-mod-boom/
    );
  });

  it("emulates all five user preferences via CDP without clobbering prior features and renders the top notification bar", async (t) => {
    let chromeBin;
    let ffmpegBin;
    try {
      chromeBin = findChrome();
      ffmpegBin = findFfmpeg();
    } catch {
      t.skip("Chrome 153+ or ffmpeg not available in this environment");
      return;
    }

    const prefJson = path.join(tmpDir, "preferences-demo.recording.json");
    await fsp.writeFile(
      prefJson,
      JSON.stringify({
        url: `${baseUrl}/preferences-test.html`,
        fps: 30,
        viewport: { width: 640, height: 360 },
        dpr: 1,
        forcedColors: "active",
        contrast: "custom",
        reducedTransparency: "reduce",
        waitBeforeStart: 0,
        steps: [
          {
            action: "eval",
            expression: `(() => {
              if (
                !matchMedia("(prefers-color-scheme: light)").matches ||
                !matchMedia("(prefers-reduced-motion: no-preference)").matches ||
                !matchMedia("(forced-colors: active)").matches ||
                !matchMedia("(prefers-contrast: custom)").matches ||
                !matchMedia("(prefers-reduced-transparency: reduce)").matches
              ) {
                throw new Error("Initial recording-level default preferences were not applied before step 1");
              }
              return true;
            })()`,
          },
          { action: "setForcedColors", value: "none", duration: 0 },
          { action: "setReducedTransparency", value: "no-preference", duration: 0 },
          { action: "setColorScheme", value: "dark", showNotification: true, duration: 240 },
          { action: "setReducedMotion", value: "reduce", showNotification: true, duration: 240 },
          { action: "setForcedColors", value: "active", showNotification: true, duration: 240 },
          { action: "setContrast", value: "more", showNotification: true, duration: 240 },
          { action: "setReducedTransparency", value: "reduce", showNotification: true, duration: 240 },
          {
            action: "eval",
            expression: `(() => {
              const hud = document.getElementById("__record_pref_hud");
              if (!hud || hud.dataset.visible !== "false") {
                throw new Error("Expected preference notification to hide cleanly after step");
              }
              const snaps = window.__prefSnapshots || [];
              const expectedValues = [
                "prefers-color-scheme: dark",
                "prefers-reduced-motion: reduce",
                "forced-colors: active",
                "prefers-contrast: more",
                "prefers-reduced-transparency: reduce",
              ];
              const actualValues = snaps.map((s) => s.value);
              if (JSON.stringify(actualValues) !== JSON.stringify(expectedValues)) {
                throw new Error("Unexpected notification sequence: " + JSON.stringify(actualValues));
              }
              for (const s of snaps) {
                if (s.title !== "Applied user preference") {
                  throw new Error("Unexpected title: " + s.title);
                }
                if (s.color !== "rgb(255, 255, 255)") {
                  throw new Error("Expected white notification text, got: " + s.color);
                }
                if (s.bg !== "rgba(0, 0, 0, 0.78)") {
                  throw new Error("Expected transparent black bg, got: " + s.bg);
                }
                if (s.forcedColorAdjust !== "none") {
                  throw new Error("Expected forced-color-adjust:none, got: " + s.forcedColorAdjust);
                }
                if (!(s.valueFontSize > s.titleFontSize)) {
                  throw new Error("Expected preference value font size > title font size");
                }
              }
              const last = snaps[snaps.length - 1];
              if (
                !last.colorSchemeDark ||
                !last.reducedMotion ||
                !last.forcedColorsActive ||
                !last.contrastMore ||
                !last.reducedTransparency
              ) {
                throw new Error("Prior emulated media features were clobbered: " + JSON.stringify(last));
              }
              return true;
            })()`,
          },
          { action: "setContrast", value: "less", showNotification: false, duration: 120 },
          {
            action: "eval",
            expression: `(() => {
              if (!matchMedia("(prefers-contrast: less)").matches) {
                throw new Error("Expected prefers-contrast: less");
              }
              if ((window.__prefSnapshots || []).length !== 5) {
                throw new Error("Notification must not appear when showNotification is false");
              }
              return true;
            })()`,
          },
        ],
      }),
      "utf8"
    );

    const prefOut = buildPathsInDir(tmpDir, "preferences-demo");
    await recordJob(
      {
        jsonPath: prefJson,
        ...prefOut,
        label: "preferences-demo.recording.json",
      },
      {
        chromeBin,
        ffmpegBin,
        av1Encoder: null,
        encodeAv1: false,
        generatePoster: false,
        keepFrames: false,
      }
    );
    const prefStat = await fsp.stat(prefOut.mp4Path);
    assert.ok(prefStat.size > 0, "Should produce output MP4 for preference steps");
  });

  it("scrolls smoothly with VSync rAF timing without per-frame overlay popover thrash or lazy-image stalls", async (t) => {
    let chromeBin;
    let ffmpegBin;
    try {
      chromeBin = findChrome();
      ffmpegBin = findFfmpeg();
    } catch {
      t.skip("Chrome 153+ or ffmpeg not available in this environment");
      return;
    }

    const scrollJson = path.join(tmpDir, "scroll-smooth.recording.json");
    await fsp.writeFile(
      scrollJson,
      JSON.stringify({
        url: `${baseUrl}/scroll-test.html`,
        fps: 60,
        viewport: { width: 640, height: 360 },
        dpr: 1,
        scrollbar: true,
        waitBeforeStart: 0,
        steps: [
          {
            action: "eval",
            expression: `(() => {
              if (!document.getElementById("__democorder_scrollbar_styles")) {
                throw new Error("Overlay scrollbar stylesheet should be pre-injected before the first scroll step");
              }
              return true;
            })()`,
          },
          { action: "scroll", axis: "vertical", by: 1200, duration: 500, easing: "easeInOutQuad" },
          {
            action: "eval",
            expression: `(() => {
              if (Math.abs(window.scrollY - 1200) > 1) {
                throw new Error("Expected scrollY near 1200, got " + window.scrollY);
              }
              // Overlay should promote at most a couple times (initial mount + pill first show), NOT every scroll frame (~30x)
              if (window.__overlayToggles > 4) {
                throw new Error("Excessive overlay top-layer toggles during scroll: " + window.__overlayToggles);
              }
              return true;
            })()`,
          },
          { action: "scroll", axis: "vertical", to: "0%", duration: 400, easing: "easeOutCubic" },
          {
            action: "eval",
            expression: `(() => {
              if (window.scrollY !== 0) {
                throw new Error("Expected scrollY === 0 after return scroll, got " + window.scrollY);
              }
              return true;
            })()`,
          },
        ],
      }),
      "utf8"
    );

    const scrollOut = buildPathsInDir(tmpDir, "scroll-smooth");
    const t0 = performance.now();
    await recordJob(
      {
        jsonPath: scrollJson,
        ...scrollOut,
        label: "scroll-smooth.recording.json",
      },
      {
        chromeBin,
        ffmpegBin,
        av1Encoder: null,
        encodeAv1: false,
        generatePoster: false,
        keepFrames: false,
        captureSpeed: 0.5,
      }
    );
    const elapsedMs = performance.now() - t0;
    const stat = await fsp.stat(scrollOut.mp4Path);
    assert.ok(stat.size > 0, "Should produce output MP4 for smooth scroll test");
    // At 0.5x captureSpeed, 900ms of scroll should take ~1.8s recording (+ launch/encode overhead),
    // definitely well under 15s (would double-scale + stall on lazy image if broken).
    assert.ok(elapsedMs < 15000, `Scroll recording took unexpectedly long: ${Math.round(elapsedMs)}ms`);
  });

  it("buildCfrFilterPrefix de-jitters VFR 60.06Hz drift and oracle stretches without dropping or duplicating active frames", async (t) => {
    let ffmpegBin;
    try {
      ffmpegBin = findFfmpeg();
    } catch {
      t.skip("ffmpeg not available in this environment");
      return;
    }

    // Generate a 32-frame VFR MP4 (time_base=1/60000, matching Chrome's Page.startScreenRecording)
    // where frame N has exact luminance (16 + N*6) and timestamps reproduce Chrome's VFR behavior:
    // - Frame 0 at t=0
    // - Frames 1..15 at phase 0.550 with 16.65ms spacing (crosses 0.500 cliff)
    // - Frames 16..25 stretched to 18.6ms each (VideoCaptureOracle smooth-stretch)
    // - Frames 26..31 after a 300ms idle pause
    const vfrPath = path.join(tmpDir, "vfr-oracle.mp4");
    const warpExpr =
      "if(eq(N\\,0)\\,0\\," +
      "if(lte(N\\,15)\\,round((0.009167+(N-1)*0.01665)/TB)\\," +
      "if(lte(N\\,25)\\,round((0.009167+14*0.01665+(N-15)*0.0186)/TB)\\," +
      "round((0.009167+14*0.01665+10*0.0186+0.300+(N-26)*0.01665)/TB))))";

    await execFileAsync(ffmpegBin, [
      "-y",
      "-v",
      "error",
      "-f",
      "lavfi",
      "-i",
      "color=c=black:s=16x16:r=60:d=0.55",
      "-frames:v",
      "32",
      "-vf",
      `format=gray,geq=lum='16+N*6',settb=1/60000,setpts='${warpExpr}'`,
      "-fps_mode",
      "vfr",
      "-enc_time_base",
      "1/60000",
      "-video_track_timescale",
      "60000",
      "-c:v",
      "libx264",
      "-crf",
      "0",
      "-preset",
      "ultrafast",
      vfrPath,
    ]);

    const readLumaFrames = async (vfPrefix) => {
      const outRaw = path.join(tmpDir, `luma-${Math.random().toString(36).slice(2)}.gray`);
      await execFileAsync(ffmpegBin, [
        "-y",
        "-v",
        "error",
        "-i",
        vfrPath,
        "-fps_mode",
        "cfr",
        "-r",
        "60",
        "-vf",
        `${vfPrefix}format=gray`,
        "-f",
        "rawvideo",
        outRaw,
      ]);
      const buf = await fsp.readFile(outRaw);
      await fsp.unlink(outRaw).catch(() => {});
      const frames = [];
      for (let off = 0; off < buf.length; off += 16 * 16) {
        frames.push(buf[off]);
      }
      return frames;
    };

    const naiveFrames = await readLumaFrames("fps=60,");
    const dejitterFrames = await readLumaFrames(buildCfrFilterPrefix(60, 1));

    // Active frames 1..25 have exact luma values 22, 28, ..., 166.
    // Confirm the fixture actually triggers aliasing under naive `fps=60`:
    const activeExpected = Array.from({ length: 25 }, (_, i) => 16 + (i + 1) * 6);
    const naiveStart = naiveFrames.indexOf(activeExpected[0]);
    assert.notDeepEqual(
      naiveFrames.slice(naiveStart, naiveStart + activeExpected.length),
      activeExpected,
      "Fixture should reproduce VFR-to-CFR aliasing under naive fps=60"
    );

    // With buildCfrFilterPrefix(60, 1), EVERY active frame 1..25 must appear once consecutively
    // (0 dropped frames and 0 duplicate freeze frames during the 16.65ms + 18.6ms active burst).
    const firstActiveIdx = dejitterFrames.indexOf(activeExpected[0]);
    assert.ok(firstActiveIdx >= 0, "First active frame must be present in de-jittered output");
    assert.deepEqual(
      dejitterFrames.slice(firstActiveIdx, firstActiveIdx + activeExpected.length),
      activeExpected,
      "De-jittered CFR output must emit every active VSync frame exactly once with no drops or duplicates"
    );

    // Total output frame count must stay reconciled with true wall-clock duration (~49-51 frames)
    assert.ok(
      Math.abs(dejitterFrames.length - naiveFrames.length) <= 2,
      `De-jittered frame count (${dejitterFrames.length}) should match wall-clock frame count (${naiveFrames.length})`
    );
  });

  it("switches to headful mode above 60 fps when a GUI display is available and respects explicit overrides", () => {
    assert.equal(hasGuiDisplay("darwin", {}), true);
    assert.equal(hasGuiDisplay("win32", {}), true);
    assert.equal(hasGuiDisplay("linux", {}), false);
    assert.equal(hasGuiDisplay("linux", { DISPLAY: ":0" }), true);
    assert.equal(hasGuiDisplay("linux", { WAYLAND_DISPLAY: "wayland-0" }), true);

    assert.deepEqual(resolveHeadlessMode("auto", 60, true), {
      headless: true,
      reason: "default",
    });
    assert.deepEqual(resolveHeadlessMode("auto", 120, true), {
      headless: false,
      reason: "high-fps",
    });
    assert.deepEqual(resolveHeadlessMode("auto", 120, false), {
      headless: true,
      reason: "no-gui-fallback",
    });
    assert.deepEqual(resolveHeadlessMode("headful", 30, true), {
      headless: false,
      reason: "explicit",
    });
    assert.deepEqual(resolveHeadlessMode("headless", 120, true), {
      headless: true,
      reason: "explicit",
    });
  });

  it("validates --raw-av1 flag incompatibilities in CLI", async () => {
    const recPath = path.join(tmpDir, "raw-av1-flag-check.recording.json");
    await fsp.writeFile(recPath, JSON.stringify(SAMPLE_RECORDING), "utf8");

    await assert.rejects(
      execFileAsync(process.execPath, [CLI_BIN, "--raw-av1", "--keep-frames", recPath]),
      /--raw-av1 cannot be combined with --keep-frames/
    );

    await assert.rejects(
      execFileAsync(process.execPath, [CLI_BIN, "--raw-av1", "--capture-speed", "0.5", recPath]),
      /--raw-av1 cannot be combined with --capture-speed < 1/
    );

    const { stdout } = await execFileAsync(process.execPath, [CLI_BIN, "--help"]);
    assert.match(stdout, /--raw-av1/);
    assert.match(stdout, /--headful/);
    assert.match(stdout, /--headless/);
  });

  it("saves Chrome native AV1 MP4 and AVIF poster directly with --raw-av1 without ffmpeg", async (t) => {
    let chromeBin;
    try {
      chromeBin = findChrome();
    } catch {
      t.skip("Chrome 153+ not available in this environment");
      return;
    }

    const rawJson = path.join(tmpDir, "raw-av1-test.recording.json");
    await fsp.writeFile(
      rawJson,
      JSON.stringify({
        url: `${baseUrl}/scroll-test.html`,
        fps: 60,
        viewport: { width: 640, height: 360 },
        dpr: 1,
        waitBeforeStart: 0,
        steps: [{ action: "scroll", axis: "vertical", by: 400, duration: 250 }],
      }),
      "utf8"
    );

    const rawOut = buildPathsInDir(tmpDir, "raw-av1-direct");
    await recordJob(
      {
        jsonPath: rawJson,
        ...rawOut,
        label: "raw-av1-test.recording.json",
      },
      {
        chromeBin,
        ffmpegBin: null,
        av1Encoder: null,
        encodeAv1: false,
        rawAv1: true,
        generatePoster: true,
        keepFrames: false,
      }
    );

    const mp4Stat = await fsp.stat(rawOut.mp4Path);
    assert.ok(mp4Stat.size > 0, "Should write native AV1 MP4 directly to mp4Path");
    const posterStat = await fsp.stat(rawOut.posterPath);
    assert.ok(posterStat.size > 0, "Should still generate AVIF poster via sharp without ffmpeg");
    await assert.rejects(fsp.stat(rawOut.av1Path), /ENOENT/, "Should not create duplicate -av1.mp4 in --raw-av1 mode");

    // Verify the raw AV1 MP4 had its Chrome 999-tick durations normalized in-place
    const ffprobeBin = process.env.FFPROBE_BIN || "/opt/homebrew/bin/ffprobe";
    try {
      const { stdout } = await execFileAsync(ffprobeBin, [
        "-v",
        "error",
        "-select_streams",
        "v:0",
        "-show_entries",
        "packet=duration",
        "-of",
        "csv=p=0",
        rawOut.mp4Path,
      ]);
      const durs = stdout.trim().split("\n").filter(Boolean).map(Number);
      assert.ok(durs.length > 0, "Raw AV1 MP4 should contain video packets");
      assert.equal(
        durs.filter((d) => d === 999).length,
        0,
        "In-place MP4 timestamp patcher should eliminate Chrome's 999-tick truncated durations"
      );
    } catch {
      // Skip ffprobe check if ffprobe is not installed in this environment
    }
  });

  it("patchFragmentedMp4TimestampsBuffer fixes 999-tick trun truncation, moof/tfdt jumps, and oracle ramps in-place", () => {
    const box = (type, ...parts) => {
      const payload = Buffer.concat(parts);
      const header = Buffer.alloc(8);
      header.writeUInt32BE(8 + payload.length, 0);
      header.write(type, 4, 4, "ascii");
      return Buffer.concat([header, payload]);
    };
    const fullBox = (type, version, flags, ...parts) => {
      const vf = Buffer.alloc(4);
      vf[0] = version;
      vf[1] = (flags >> 16) & 0xff;
      vf[2] = (flags >> 8) & 0xff;
      vf[3] = flags & 0xff;
      return box(type, vf, ...parts);
    };

    // Build minimal moov with mvhd (timescale 1000) and video track (id=1, mdhd timescale=60000)
    const mvhdBody = Buffer.alloc(104);
    mvhdBody.writeUInt32BE(1000, 16); // timescale (offset 20 from fullbox start -> 16 after version+flags)
    mvhdBody.writeBigUInt64BE(2500n, 20); // duration
    const mvhd = fullBox("mvhd", 1, 0, mvhdBody);

    const tkhdBody = Buffer.alloc(92);
    tkhdBody.writeUInt32BE(1, 16); // track_ID = 1
    const tkhd = fullBox("tkhd", 1, 3, tkhdBody);

    const mdhdBody = Buffer.alloc(32);
    mdhdBody.writeUInt32BE(60000, 16); // timescale = 60000
    const mdhd = fullBox("mdhd", 1, 0, mdhdBody);

    const hdlrBody = Buffer.alloc(20);
    hdlrBody.write("vide", 4, 4, "ascii");
    const hdlr = fullBox("hdlr", 0, 0, hdlrBody);

    const moov = box("moov", mvhd, box("trak", tkhd, box("mdia", mdhd, hdlr)));

    const buildFragment = (tfdtBase, durations, payloadBytes) => {
      const tfhdBody = Buffer.alloc(4);
      tfhdBody.writeUInt32BE(1, 0); // trackId = 1
      const tfhd = fullBox("tfhd", 0, 0x020000, tfhdBody);

      const tfdtBody = Buffer.alloc(8);
      tfdtBody.writeBigUInt64BE(BigInt(tfdtBase), 0);
      const tfdt = fullBox("tfdt", 1, 0, tfdtBody);

      // trun flags = 0x305 (data_offset + first_sample_flags + sample_duration + sample_size)
      const trunHead = Buffer.alloc(12);
      trunHead.writeUInt32BE(durations.length, 0);
      trunHead.writeInt32BE(0, 4); // data_offset
      trunHead.writeUInt32BE(0, 8); // first_sample_flags
      const entries = Buffer.alloc(durations.length * 8);
      for (let i = 0; i < durations.length; i++) {
        entries.writeUInt32BE(durations[i], i * 8);
        entries.writeUInt32BE(4, i * 8 + 4);
      }
      const trun = fullBox("trun", 1, 0x305, trunHead, entries);
      const moof = box("moof", box("mfhd", Buffer.alloc(8)), box("traf", tfhd, tfdt, trun));
      const mdat = box("mdat", payloadBytes);
      return { moof, mdat };
    };

    // Fragment 0: 100 samples of 999 ticks + 20 samples of oracle ramp (1088 -> 1050)
    const frag0Durs = [
      ...Array.from({ length: 100 }, () => 999),
      ...Array.from({ length: 20 }, (_, i) => 1088 - i * 2),
    ];
    const frag0Sum = frag0Durs.reduce((a, b) => a + b, 0);
    // Fragment 1 starts with a +114-tick moof discontinuity, then 10 normal 999-tick samples,
    // a 300ms (18000-tick) idle pause, and 10 more 999-tick samples
    const frag1RawBase = frag0Sum + 114;
    const frag1Durs = [
      ...Array.from({ length: 10 }, () => 999),
      18000,
      ...Array.from({ length: 10 }, () => 999),
    ];

    const mdat0Payload = Buffer.from("AV1-FRAGMENT-0-BITSTREAM-BYTES!!");
    const mdat1Payload = Buffer.from("AV1-FRAGMENT-1-BITSTREAM-BYTES!!");
    const f0 = buildFragment(0, frag0Durs, mdat0Payload);
    const f1 = buildFragment(frag1RawBase, frag1Durs, mdat1Payload);

    const ftyp = box("ftyp", Buffer.from("isom\x00\x00\x02\x00av01"));
    const moof0Off = ftyp.length + moov.length;
    const moof1Off = moof0Off + f0.moof.length + f0.mdat.length;

    // Build mfra -> tfra with 2 entries pointing at moof0Off and moof1Off
    const tfraBody = Buffer.alloc(12 + 2 * (8 + 8 + 12));
    tfraBody.writeUInt32BE(1, 0); // trackId = 1
    tfraBody.writeUInt32BE(0x3f, 4); // 4-byte traf/trun/sample lengths
    tfraBody.writeUInt32BE(2, 8); // 2 entries
    tfraBody.writeBigUInt64BE(0n, 12);
    tfraBody.writeBigUInt64BE(BigInt(moof0Off), 20);
    tfraBody.writeBigUInt64BE(BigInt(frag1RawBase), 40);
    tfraBody.writeBigUInt64BE(BigInt(moof1Off), 48);
    const mfra = box("mfra", fullBox("tfra", 1, 0, tfraBody));

    const mp4 = Buffer.concat([ftyp, moov, f0.moof, f0.mdat, f1.moof, f1.mdat, mfra]);
    const origMdat0 = Buffer.from(
      mp4.subarray(moof0Off + f0.moof.length + 8, moof0Off + f0.moof.length + f0.mdat.length)
    );
    const origMdat1 = Buffer.from(
      mp4.subarray(moof1Off + f1.moof.length + 8, moof1Off + f1.moof.length + f1.mdat.length)
    );

    const res = patchFragmentedMp4TimestampsBuffer(mp4, 60);
    assert.equal(res.patched, true);
    assert.equal(res.timescale, 60000);
    assert.equal(res.fragmentCount, 2);
    assert.equal(res.sampleCount, 141);
    assert.ok(res.modifiedDurations >= 140, `Expected almost all durations patched, got ${res.modifiedDurations}`);
    assert.equal(res.modifiedFragments, 1, "Fragment 1 tfdt should be snapped to remove discontinuity");
    assert.equal(res.modifiedTfraEntries, 1, "tfra entry for fragment 1 should stay synchronized with tfdt");

    // Verify mdat bitstreams were NOT touched at all
    assert.deepEqual(
      mp4.subarray(moof0Off + f0.moof.length + 8, moof0Off + f0.moof.length + f0.mdat.length),
      origMdat0
    );
    assert.deepEqual(
      mp4.subarray(moof1Off + f1.moof.length + 8, moof1Off + f1.moof.length + f1.mdat.length),
      origMdat1
    );

    // Verify second run is a strict idempotent no-op (0 modifications!)
    const res2 = patchFragmentedMp4TimestampsBuffer(mp4, 60);
    assert.equal(res2.patched, false, "Patching an already-normalized MP4 must be idempotent");
    assert.equal(res2.modifiedDurations, 0);
    assert.equal(res2.modifiedFragments, 0);

    // Spot-check computeDejitteredPtsTicks directly on a 999-tick + keyframe discontinuity stream
    const raw = Array.from({ length: 125 }, (_, i) => (i < 120 ? i * 999 : i * 999 + 114));
    const clean = computeDejitteredPtsTicks(raw, 60000, 60);
    for (let i = 1; i < clean.length; i++) {
      assert.equal(clean[i] - clean[i - 1], 1000, `Expected exact 1000-tick delta at frame ${i}`);
    }
  });

  it("detects Chrome DevToolsMediaEncodingService Mojo failures and formats actionable CLI errors", () => {
    assert.equal(detectScreenRecordingServiceFailure([]), null);
    assert.equal(
      detectScreenRecordingServiceFailure([
        "DevTools listening on ws://127.0.0.1:12345/devtools/browser/abc",
        "[123:456:ERROR:mojo/public/cpp/bindings/lib/validation_errors.cc:137] Invalid message: VALIDATION_ERROR_DESERIALIZATION_FAILED",
        "[123:456:ERROR:mojo/public/cpp/bindings/lib/interface_endpoint_client.cc:657] Message 1 rejected by interface other.mojom.UnrelatedService",
      ]),
      null
    );

    const shmemDiag = detectScreenRecordingServiceFailure([
      "[98457:2987623:1216/203312.995433:ERROR:mojo/public/cpp/bindings/lib/validation_errors.cc:137] Invalid message: VALIDATION_ERROR_DESERIALIZATION_FAILED",
      "[98457:2987623:1216/203312.995776:ERROR:mojo/public/cpp/bindings/lib/interface_endpoint_client.cc:657] Message 2049615731 rejected by interface devtools_media_encoding_service.mojom.DevToolsMediaEncodingService",
    ]);
    assert.equal(shmemDiag?.cause, "shmem-deserialization");
    assert.equal(shmemDiag?.matchedLines.length, 2);

    const shmemMsg = formatScreenRecordingAbortedError(shmemDiag, {
      outputWidth: 3960,
      outputHeight: 2160,
      dpr: 2,
      fps: 120,
      headless: false,
      captureSpeed: 1,
      elapsedSec: 12.24,
    });
    assert.match(shmemMsg, /DevToolsMediaEncodingService/);
    assert.match(shmemMsg, /shared-memory mappings/);
    assert.match(shmemMsg, /~12\.2s into 3960×2160 @ 120 fps/);
    assert.match(shmemMsg, /lowering "dpr" to 1/);
    assert.match(shmemMsg, /lowering "fps" to 60/);
    assert.match(shmemMsg, /passing --headless/);
    assert.doesNotMatch(shmemMsg, /--capture-speed/);

    const slowedMsg = formatScreenRecordingAbortedError(shmemDiag, {
      outputWidth: 3960,
      outputHeight: 2160,
      dpr: 2,
      fps: 120,
      headless: false,
      captureSpeed: 0.5,
      elapsedSec: 11.0,
    });
    assert.match(slowedMsg, /--capture-speed < 1 does not reduce Chrome's capture rate/);

    const dpr1Msg = formatScreenRecordingAbortedError(shmemDiag, {
      outputWidth: 3840,
      outputHeight: 2160,
      dpr: 1,
      fps: 60,
      headless: true,
      captureSpeed: 1,
    });
    assert.match(dpr1Msg, /reducing the viewport size/);
    assert.doesNotMatch(dpr1Msg, /lowering "dpr" to 1/);
    assert.doesNotMatch(dpr1Msg, /passing --headless/);

    const otherRejected = detectScreenRecordingServiceFailure([
      "[123:456:ERROR:mojo/public/cpp/bindings/lib/interface_endpoint_client.cc:657] Message 42 rejected by interface devtools_media_encoding_service.mojom.DevToolsMediaEncodingService",
    ]);
    assert.equal(otherRejected?.cause, "encoding-service-rejected");
    const otherMsg = formatScreenRecordingAbortedError(otherRejected, {
      outputWidth: 1920,
      outputHeight: 1080,
      dpr: 1,
      fps: 60,
      headless: true,
      captureSpeed: 1,
      elapsedSec: 4.5,
    });
    assert.match(otherMsg, /terminated mid-recording/);
    assert.match(otherMsg, /reducing the recording resolution or frame rate/);

    const fallbackHigh = formatScreenRecordingAbortedError(
      { cause: "no-active-recording", matchedLines: [] },
      {
        outputWidth: 3960,
        outputHeight: 2160,
        dpr: 2,
        fps: 120,
        headless: false,
        captureSpeed: 1,
      }
    );
    assert.match(fallbackHigh, /No active screen recording/);
    assert.match(fallbackHigh, /lowering "dpr" to 1/);

    const fallbackLow = formatScreenRecordingAbortedError(
      { cause: "no-active-recording", matchedLines: [] },
      {
        outputWidth: 800,
        outputHeight: 600,
        dpr: 1,
        fps: 30,
        headless: true,
        captureSpeed: 1,
      }
    );
    assert.match(fallbackLow, /exited unexpectedly mid-recording/);
  });
});
