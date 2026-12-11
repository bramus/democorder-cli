import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fsp from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import {
  buildPathsInDir,
  buildRemoteFetchUrl,
  DEFAULT_SCREENCAST_QUALITY,
  loadRecordingJsonFile,
  resampleFramesToCfr,
  resolveCaptureSpeed,
  resolveJobOutputPaths,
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
      if (url.pathname === "/raw/coverflow.recording.json") {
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
    assert.equal(direct.sourceUrl, `${baseUrl}/raw/coverflow.recording.json`);

    const redirected = await loadRecordingJsonFile(`${baseUrl}/redirect-ok`);
    assert.equal(redirected.config.name, "Scroll Snap Coverflow");
    assert.equal(redirected.sourceUrl, `${baseUrl}/raw/coverflow.recording.json`);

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
        `${baseUrl}/raw/coverflow.recording.json`,
        `${baseUrl}/api/recording?id=42`,
        localJson,
      ],
      { cwd: tmpDir }
    );

    assert.match(stdout, /Validating 3 recording source\(s\)/);
    assert.match(stdout, /coverflow\.mp4/);
    assert.match(stdout, /scroll-snap-coverflow\.mp4/);
    assert.match(stdout, /local-demo\.mp4/);
    assert.match(stdout, /~300ms/);
    assert.match(stdout, /All recording sources are valid/);
  });

  it("outputs the Democorder banner with package version and blank line on startup and --help", async () => {
    const pkg = JSON.parse(
      await fsp.readFile(path.resolve(__dirname, "../package.json"), "utf8")
    );
    const expectedPrefix = `🌸 The Democorder v${pkg.version}\n\n`;

    const help = await execFileAsync(process.execPath, [CLI_BIN, "--help"]);
    assert.equal(help.stdout.startsWith(expectedPrefix), true);
    assert.match(help.stdout, /--verbose/);
    assert.match(help.stdout, /-q, --quiet/);
    assert.match(help.stdout, /--capture-speed/);

    const localJson = path.join(tmpDir, "banner-demo.recording.json");
    await fsp.writeFile(localJson, JSON.stringify(SAMPLE_RECORDING), "utf8");

    const dry = await execFileAsync(process.execPath, [CLI_BIN, "--dry-run", localJson]);
    assert.equal(dry.stdout.startsWith(expectedPrefix), true);

    const quiet = await execFileAsync(process.execPath, [
      CLI_BIN,
      "--quiet",
      "--dry-run",
      localJson,
    ]);
    assert.equal(quiet.stdout.startsWith(expectedPrefix), false);
  });

  it("resolves auto capture speed by fps and validates --capture-speed bounds in CLI", async () => {
    assert.equal(resolveCaptureSpeed(undefined, 30), 1);
    assert.equal(resolveCaptureSpeed("auto", 30), 1);
    assert.equal(resolveCaptureSpeed("auto", 24), 1);
    assert.equal(resolveCaptureSpeed(undefined, 60), 0.5);
    assert.equal(resolveCaptureSpeed("auto", 60), 0.5);
    assert.equal(resolveCaptureSpeed(1, 60), 1);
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

  it("resamples raw frames onto CFR timeline using bounded nearest-neighbor without premature jumps", () => {
    assert.equal(DEFAULT_SCREENCAST_QUALITY, 88);

    // Slightly late 60fps frames (+0.4ms past each slot) should still map 1:1
    const slightlyLate = [
      { t: 0.0, frame: "f0" },
      { t: 0.0171, frame: "f1" },
      { t: 0.0338, frame: "f2" },
      { t: 0.0504, frame: "f3" },
    ];
    assert.deepEqual(resampleFramesToCfr(slightlyLate, 4, 60), [
      "f0",
      "f1",
      "f2",
      "f3",
    ]);

    // Oversampled frames (e.g. from 0.5x capture) pick the closest frame to each 60fps slot
    const oversampled = [
      { t: 0.0, frame: "a" },
      { t: 0.008, frame: "b" },
      { t: 0.0165, frame: "c" },
      { t: 0.025, frame: "d" },
      { t: 0.033, frame: "e" },
    ];
    assert.deepEqual(resampleFramesToCfr(oversampled, 3, 60), ["a", "c", "e"]);

    // Large static gap: future frame should NOT jump ahead more than half a frame early
    const withGap = [
      { t: 0.0, frame: "before" },
      { t: 0.1, frame: "after" },
    ];
    // At 60fps: k=0..5 -> 0.000, 0.0167, 0.0333, 0.0500, 0.0667, 0.0833, 0.1000
    assert.deepEqual(resampleFramesToCfr(withGap, 7, 60), [
      "before",
      "before",
      "before",
      "before",
      "before",
      "before",
      "after",
    ]);
  });
});
