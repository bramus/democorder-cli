import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { formatBytes } from "../dist/cli/encode.js";
import {
  createFfmpegProgressParser,
  formatDisplayPath,
  formatElapsed,
  formatEstimate,
  formatResolvedTarget,
  formatSourceLabel,
  formatStepDescription,
  ProgressManager,
  renderProgressBar,
  sanitizeTerminalText,
  truncateAnsiLine,
} from "../dist/cli/progress.js";

function createMockStream(options = {}) {
  let buffer = "";
  return {
    isTTY: Boolean(options.isTTY),
    columns: options.columns ?? 100,
    write(chunk) {
      buffer += String(chunk);
      return true;
    },
    get output() {
      return buffer;
    },
    clear() {
      buffer = "";
    },
  };
}

describe("progress helpers", () => {
  it("sanitizes ANSI escape sequences and control characters from untrusted text", () => {
    assert.equal(
      sanitizeTerminalText("Hello \x1b[31mred\x1b[0m\r\n\x1b]52;c;cHdu\x07world\t!"),
      "Hello red world !"
    );
    assert.equal(sanitizeTerminalText("Scroll → 100% (960×720)"), "Scroll → 100% (960×720)");
  });

  it("formats elapsed durations across seconds, minutes, and hours", () => {
    assert.equal(formatElapsed(0), "0.0s");
    assert.equal(formatElapsed(850), "0.9s");
    assert.equal(formatElapsed(12340), "12.3s");
    assert.equal(formatElapsed(65000), "1m 05s");
    assert.equal(formatElapsed(3665000), "1h 01m");
    assert.equal(formatElapsed(Number.NaN), "0.0s");
  });

  it("formats concise duration estimates and byte sizes", () => {
    assert.equal(formatEstimate(300), "300ms");
    assert.equal(formatEstimate(1000), "1.0s");
    assert.equal(formatEstimate(4000), "4.0s");
    assert.equal(formatEstimate(12500), "12.5s");
    assert.equal(formatEstimate(65000), "1m 05s");

    assert.equal(formatBytes(512), "512 B");
    assert.equal(formatBytes(Math.round(4.2 * 1024)), "4.2 KB");
    assert.equal(formatBytes(24 * 1024), "24 KB");
    assert.equal(formatBytes(168 * 1024 + 200), "168 KB");
    assert.equal(formatBytes(412 * 1024), "412 KB");
    assert.equal(formatBytes(Math.round(1023.9 * 1024)), "1.00 MB");
    assert.equal(formatBytes(Math.round(1.42 * 1024 * 1024)), "1.42 MB");
    assert.equal(formatBytes(Math.round(12.5 * 1024 * 1024)), "12.5 MB");
  });

  it("formats compact source labels without leaking remote share tokens or queries", () => {
    assert.equal(
      formatSourceLabel(
        "https://democorder.app/r/rec-3757ab003555b341/nF75K2BGn6_xUOTPWgVz5MSMtd2ngjA4/the-little-book-of-handy-html-in-canvas.recording.json",
        true
      ),
      "the-little-book-of-handy-html-in-canvas.recording.json"
    );
    assert.equal(
      formatSourceLabel(
        "https://studio.democorder.app/r/rec-8f3a/coverflow.recording.json",
        true
      ),
      "coverflow.recording.json"
    );
    assert.equal(
      formatSourceLabel("https://example.com/api/recording?token=secret", true),
      "example.com/api/recording"
    );
    assert.equal(
      formatSourceLabel("https://example.com/bad%1b%5b31m.recording.json", true),
      "bad.recording.json"
    );
    assert.equal(
      formatSourceLabel("/work/demos/coverflow.recording.json", false, "/work/demos"),
      "coverflow.recording.json"
    );
    assert.equal(
      formatSourceLabel("/work/demos/sub/coverflow.recording.json", false, "/work/demos"),
      "sub/coverflow.recording.json"
    );
    assert.equal(
      formatSourceLabel("/tmp/other/coverflow.recording.json", false, "/work/demos"),
      "coverflow.recording.json"
    );
  });

  it("formats display paths with ./ prefix inside cwd", () => {
    assert.equal(
      formatDisplayPath("/work/demos/coverflow.mp4", "/work/demos"),
      "./coverflow.mp4"
    );
    assert.equal(
      formatDisplayPath("/work/demos/out/coverflow.mp4", "/work/demos"),
      "./out/coverflow.mp4"
    );
    assert.equal(
      formatDisplayPath("/work/out/coverflow.mp4", "/work/demos"),
      "../out/coverflow.mp4"
    );
    assert.equal(
      formatDisplayPath("/tmp/a.mp4", "/Users/someone/very/deep/nested/dir"),
      "/tmp/a.mp4"
    );
  });

  it("formats resolved target URLs concisely by source kind", () => {
    assert.deepEqual(
      formatResolvedTarget(
        "https://01a20a8f-0429-7d14-afc7-814ea018c9d9.codepen.dev/?animations=run&type=embed",
        "codepen-v2"
      ),
      {
        label: "CodePen 2.0",
        display: "01a20a8f-0429-7d14-afc7-814ea018c9d9.codepen.dev",
      }
    );
    assert.deepEqual(
      formatResolvedTarget("https://8f3a9c.codepen.dev/", "codepen-dev"),
      { label: "CodePen 2.0", display: "8f3a9c.codepen.dev" }
    );
    assert.deepEqual(
      formatResolvedTarget(
        "https://codepen.io/bramus/embed/abcXYZ?default-tab=result",
        "codepen-v1"
      ),
      { label: "CodePen 1.0", display: "codepen.io/bramus/embed/abcXYZ" }
    );
    assert.deepEqual(
      formatResolvedTarget("https://example.com/", "generic"),
      { label: "URL", display: "example.com" }
    );
    assert.deepEqual(
      formatResolvedTarget("https://example.com/demo?theme=dark", "generic"),
      { label: "URL", display: "example.com/demo?theme=dark" }
    );
    assert.deepEqual(
      formatResolvedTarget(
        `https://example.com/demo?${"a=1&".repeat(30)}`,
        "generic"
      ),
      { label: "URL", display: "example.com/demo?…" }
    );
    assert.deepEqual(
      formatResolvedTarget("http://127.0.0.1:5173/demo.html", "relative"),
      { label: "URL", display: "127.0.0.1:5173/demo.html" }
    );
  });

  it("renders clamped progress bars", () => {
    assert.equal(renderProgressBar(0, 10), "[░░░░░░░░░░]");
    assert.equal(renderProgressBar(0.5, 10), "[█████░░░░░]");
    assert.equal(renderProgressBar(1, 10), "[██████████]");
    assert.equal(renderProgressBar(1.8, 10), "[██████████]");
    assert.equal(renderProgressBar(-0.5, 10), "[░░░░░░░░░░]");
  });

  it("truncates ANSI-styled lines by visible width and resets styles cleanly", () => {
    const styled = "\x1b[36m⠋\x1b[0m Recording very long step description here";
    const truncated = truncateAnsiLine(styled, 20);
    const plain = truncated.replace(/\x1b\[[0-9;]*m/g, "");
    assert.equal(plain.length, 20);
    assert.ok(plain.endsWith("…"));
    assert.ok(truncated.includes("\x1b[0m…"));

    const short = "\x1b[32m✓\x1b[0m Done";
    assert.equal(truncateAnsiLine(short, 40), short);
  });

  it("formats human-readable step descriptions and sanitizes expressions", () => {
    assert.equal(
      formatStepDescription({ action: "click", selector: "button.go" }).display,
      "Click button.go"
    );
    assert.equal(
      formatStepDescription({ action: "wait", duration: 600 }).display,
      "Wait 600ms"
    );
    assert.equal(
      formatStepDescription({ action: "poster" }).display,
      "Capture poster"
    );
    assert.equal(
      formatStepDescription({ action: "blur" }).display,
      "Blur active element"
    );
    assert.equal(
      formatStepDescription({
        action: "eval",
        expression: "console.log('\x1b[2Jhi')",
      }).display,
      "Execute JS console.log('hi')"
    );
  });
});

describe("ffmpeg -progress parser", () => {
  it("parses chunked progress blocks, speed, clamping, and completion", () => {
    const updates = [];
    const parser = createFfmpegProgressParser(100, (u) => updates.push(u));

    parser.push("frame=  24\nfps=48.0\nspeed=N/A\nprog");
    assert.equal(updates.length, 0);

    parser.push("ress=continue\nframe=65\nspeed=1.42x\nprogress=continue\n");
    assert.equal(updates.length, 2);
    assert.deepEqual(updates[0], {
      encodedFrames: 24,
      speed: null,
      finalizing: false,
    });
    assert.deepEqual(updates[1], {
      encodedFrames: 65,
      speed: "1.42x",
      finalizing: false,
    });

    parser.push("frame=105\nspeed=1.80x\nprogress=end\n");
    parser.flush();
    assert.equal(updates.length, 3);
    assert.deepEqual(updates[2], {
      encodedFrames: 100,
      speed: "1.80x",
      finalizing: true,
    });
  });
});

describe("ProgressManager", () => {
  it("renders animated single-job progress in TTY mode and settles into the compact checklist", () => {
    let clock = 0;
    const stdout = createMockStream({ isTTY: true, columns: 100 });
    const stderr = createMockStream({ isTTY: true, columns: 100 });

    const manager = new ProgressManager({
      totalJobs: 1,
      workerCount: 1,
      verbosity: "normal",
      stdout,
      stderr,
      isTTY: true,
      useColor: false,
      columns: 100,
      tickIntervalMs: 0,
      now: () => clock,
    });

    const job = manager.createJobReporter(1, "coverflow.recording.json");
    job.onStart("Downloading coverflow.recording.json...");
    assert.match(stdout.output, /Downloading coverflow\.recording\.json\.\.\./);

    clock = 200;
    job.onJobLoaded({
      label: "coverflow.recording.json",
      name: "Cover Flow",
      enabledStepsCount: 6,
      totalStepsCount: 6,
      estimatedDurationMs: 4000,
    });

    job.startPhase("resolve", "Resolving CodePen 2.0...");
    job.completePhase("resolve", "Resolved CodePen 2.0", {
      target: { text: "8f3a9c.codepen.dev", style: "plain" },
    });

    job.startPhase("launch", "Launching headless Chrome...");
    clock = 900;
    job.completePhase("launch", "Launched Chrome 153", {
      detail: "(headless, 960×540 @ 2×, 60 fps)",
    });

    job.startPhase("prepare", "Loading page...");
    clock = 1200;
    job.completePhase("prepare", "Page ready", { verboseOnly: true });

    job.startPhase("record", "Recording 6 steps (~4.0s)...");
    job.onStepStart({
      index: 1,
      total: 6,
      action: "click",
      actionLabel: "Click",
      summary: ".start",
      estimatedMs: 500,
      completedEstimatedMs: 0,
      totalEstimatedMs: 4000,
      recordingElapsedMs: 100,
      rawFrames: 4,
    });
    assert.match(stdout.output, /Recording \[.*\] 1\/6 · Click \.start/);

    clock = 2400;
    job.completePhase("record", "Recorded 6/6 steps", {
      detail: "via Page.startScreenRecording",
    });

    job.startPhase("encodeH264", "Encoding H.264...");
    job.onEncodeProgress({
      codec: "h264",
      encoderLabel: "H.264",
      pipedFrames: 20,
      encodedFrames: 0,
      totalFrames: 45,
      speed: null,
      finalizing: false,
    });
    assert.match(stdout.output, /buffering 20\/45f/);

    job.onEncodeProgress({
      codec: "h264",
      encoderLabel: "H.264",
      pipedFrames: 45,
      encodedFrames: 30,
      totalFrames: 45,
      speed: "2.1x",
      finalizing: false,
    });
    assert.match(stdout.output, /67% \(30\/45f · 2\.1x\)/);

    clock = 3600;
    const align = { labelWidth: 13, targetWidth: 19, gap: 2 };
    job.completePhase("encodeH264", "Encoded H.264", {
      target: { text: "./coverflow.mp4", style: "file", ...align },
      detail: "(412 KB)",
    });
    job.completePhase("encodeAv1", "Encoded AV1", {
      target: { text: "./coverflow-av1.mp4", style: "file", ...align },
      detail: "(168 KB)",
    });
    job.completePhase("poster", "Saved poster", {
      target: { text: "./coverflow.avif", style: "file", ...align },
      detail: "(24 KB)",
    });
    job.onComplete("./coverflow.mp4 (H.264 412 KB, AV1 168 KB, poster 24 KB)", 4900);
    manager.dispose();

    // Replay single-line clears (\r\x1b[2K) to inspect the final settled lines
    const settled = stdout.output
      .split("\n")
      .map((line) => line.split("\r\x1b[2K").pop())
      .join("\n");

    assert.equal(
      settled,
      [
        "✔ Loaded coverflow.recording.json (6 steps, ~4.0s)",
        "✔ Resolved CodePen 2.0 → 8f3a9c.codepen.dev",
        "✔ Launched Chrome 153 (headless, 960×540 @ 2×, 60 fps)",
        "✔ Recorded 6/6 steps via Page.startScreenRecording",
        "✔ Encoded H.264  → ./coverflow.mp4      (412 KB)",
        "✔ Encoded AV1    → ./coverflow-av1.mp4  (168 KB)",
        "✔ Saved poster   → ./coverflow.avif     (24 KB)",
        "",
        "Done in 4.9s",
        "",
      ].join("\n")
    );
    assert.doesNotMatch(settled, /Page ready/);
  });

  it("sanitizes untrusted fields before applying ANSI colors", () => {
    const stdout = createMockStream({ isTTY: true, columns: 120 });
    const manager = new ProgressManager({
      totalJobs: 1,
      workerCount: 1,
      verbosity: "normal",
      stdout,
      isTTY: false,
      useColor: true,
      tickIntervalMs: 0,
    });

    const job = manager.createJobReporter(1, "evil.json");
    job.onJobLoaded({
      label: "evil\x1b[2J.recording.json",
      enabledStepsCount: 1,
      totalStepsCount: 1,
      estimatedDurationMs: 500,
    });
    job.completePhase("resolve", "Resolved URL", {
      target: { text: "example.com/\x1b]52;c;abc\x07ok", style: "plain" },
      detail: "(\x1b[31mprivate\x1b[0m)",
    });
    job.onComplete("./evil.mp4 (H.264 10 KB)", 1200);
    manager.dispose();

    assert.equal(stdout.output.includes("\x1b[2J"), false);
    assert.equal(stdout.output.includes("\x1b]52"), false);
    assert.equal(stdout.output.includes("\x1b[31m"), false);
    assert.match(stdout.output, /\x1b\[32m✔\x1b\[0m Loaded \x1b\[36mevil\.recording\.json\x1b\[0m/);
    assert.match(stdout.output, /\x1b\[1;33mDone in 1\.2s\x1b\[0m/);
  });

  it("emits clean plain-text milestones without ANSI codes in non-TTY verbose mode", () => {
    let clock = 0;
    const stdout = createMockStream({ isTTY: false });
    const stderr = createMockStream({ isTTY: false });

    const manager = new ProgressManager({
      totalJobs: 1,
      workerCount: 1,
      verbosity: "verbose",
      stdout,
      stderr,
      isTTY: false,
      now: () => clock,
    });

    const job = manager.createJobReporter(1, "demo.json");
    job.onJobLoaded({
      label: "demo.json",
      name: "Demo Title",
      enabledStepsCount: 1,
      totalStepsCount: 1,
      estimatedDurationMs: 600,
    });
    job.completePhase("resolve", "Resolved URL", {
      target: { text: "example.com", style: "plain" },
    });
    job.startPhase("prepare", "Loading page...");
    clock = 400;
    job.completePhase("prepare", "Page ready", { verboseOnly: true });
    job.startPhase("record", "Recording 1 step (~600ms)...");
    job.onStepStart({
      index: 1,
      total: 1,
      action: "wait",
      actionLabel: "Wait",
      summary: "600ms",
      estimatedMs: 600,
      completedEstimatedMs: 0,
      totalEstimatedMs: 600,
      recordingElapsedMs: 0,
      rawFrames: 1,
    });
    clock = 1000;
    job.onStepEnd(
      {
        index: 1,
        total: 1,
        action: "wait",
        actionLabel: "Wait",
        summary: "600ms",
        estimatedMs: 600,
        completedEstimatedMs: 0,
        totalEstimatedMs: 600,
        recordingElapsedMs: 600,
        rawFrames: 18,
      },
      600
    );
    job.completePhase("record", "Recorded 1/1 step", {
      detail: "via Page.startScreenRecording",
    });
    job.startPhase("encodeH264", "Encoding H.264...");
    job.onEncodeProgress({
      codec: "h264",
      encoderLabel: "H.264",
      pipedFrames: 18,
      encodedFrames: 10,
      totalFrames: 18,
      speed: "3.0x",
      finalizing: false,
    });
    clock = 1300;
    job.completePhase("encodeH264", "Encoded H.264", {
      target: { text: "./demo.mp4", style: "file" },
      detail: "(40 KB)",
    });
    job.onComplete("./demo.mp4 (H.264 40 KB)", 1300);
    manager.dispose();

    assert.equal(stdout.output.includes("\x1b"), false);
    assert.equal(stdout.output.includes("\r"), false);
    assert.match(stdout.output, /✔ Loaded demo\.json \(1 step, ~600ms\)/);
    assert.match(stdout.output, /  · Name: Demo Title/);
    assert.match(stdout.output, /✔ Resolved URL → example\.com\n/);
    assert.match(stdout.output, /✔ Page ready · 0\.4s/);
    assert.match(stdout.output, /• Recording 1 step \(~600ms\)\.\.\./);
    assert.match(stdout.output, /  · \[1\/1\] Wait 600ms/);
    assert.match(stdout.output, /  · H\.264: 50% \(10\/18f, 3\.0x\)/);
    assert.match(stdout.output, /✔ Encoded H\.264 → \.\/demo\.mp4 \(40 KB\) · 0\.3s/);
    assert.match(stdout.output, /\nDone in 1\.3s\n$/);
  });

  it("suppresses intermediate progress in quiet mode while preserving completion and errors", () => {
    const stdout = createMockStream({ isTTY: true });
    const stderr = createMockStream({ isTTY: true });

    const manager = new ProgressManager({
      totalJobs: 2,
      workerCount: 1,
      verbosity: "quiet",
      stdout,
      stderr,
      isTTY: true,
      useColor: false,
      tickIntervalMs: 0,
    });

    const job1 = manager.createJobReporter(1, "ok.json");
    job1.onStart("Loading...");
    job1.startPhase("launch", "Launching...");
    job1.completePhase("launch", "Launched Chrome 153");
    job1.onComplete("./ok.mp4 (H.264 90 KB)", 1200);

    const job2 = manager.createJobReporter(2, "bad.json");
    job2.startPhase("prepare", "Loading page...");
    job2.failPhase();
    job2.onFail("Timed out");
    manager.dispose();

    assert.doesNotMatch(stdout.output, /Launching|Launched Chrome/);
    assert.match(stdout.output, /✔ \.\/ok\.mp4 \(H\.264 90 KB\) · 1\.2s/);
    assert.match(stderr.output, /✗ Failed recording bad\.json: Timed out/);
  });

  it("separates sequential multi-job checklists and adds batch indices", () => {
    const stdout = createMockStream({ isTTY: false });
    const manager = new ProgressManager({
      totalJobs: 2,
      workerCount: 1,
      verbosity: "normal",
      stdout,
      isTTY: false,
      useColor: false,
      tickIntervalMs: 0,
    });

    const job1 = manager.createJobReporter(1, "a.recording.json");
    job1.onStart("Loading a.recording.json...");
    job1.onJobLoaded({
      label: "a.recording.json",
      enabledStepsCount: 2,
      totalStepsCount: 2,
      estimatedDurationMs: 1000,
    });
    job1.onComplete("./a.mp4 (H.264 50 KB)", 1500);

    const job2 = manager.createJobReporter(2, "b.recording.json");
    job2.onStart("Loading b.recording.json...");
    job2.onJobLoaded({
      label: "b.recording.json",
      enabledStepsCount: 3,
      totalStepsCount: 4,
      estimatedDurationMs: 2500,
    });
    job2.onComplete("./b.mp4 (H.264 80 KB)", 2800);
    manager.dispose();

    assert.equal(
      stdout.output,
      [
        "✔ [1/2] Loaded a.recording.json (2 steps, ~1.0s)",
        "",
        "✔ [2/2] Loaded b.recording.json (3/4 steps, ~2.5s)",
        "",
      ].join("\n")
    );
  });

  it("renders a multi-line concurrent TTY dashboard and reports failed step context", () => {
    const stdout = createMockStream({ isTTY: true, columns: 90 });
    const stderr = createMockStream({ isTTY: true, columns: 90 });

    const manager = new ProgressManager({
      totalJobs: 2,
      workerCount: 2,
      verbosity: "normal",
      stdout,
      stderr,
      isTTY: true,
      useColor: false,
      columns: 90,
      tickIntervalMs: 0,
    });

    const job1 = manager.createJobReporter(1, "a.json");
    const job2 = manager.createJobReporter(2, "b.json");

    job1.startPhase("launch", "Launching headless Chrome...");
    job2.startPhase("record", "Recording 3 steps...");
    job2.onStepStart({
      index: 2,
      total: 3,
      action: "click",
      actionLabel: "Click",
      summary: "#missing",
      estimatedMs: 400,
      completedEstimatedMs: 200,
      totalEstimatedMs: 1000,
      recordingElapsedMs: 250,
      rawFrames: 8,
    });

    // Multi-line redraw should use cursor-up escape when 2 active slots are rendered
    assert.ok(stdout.output.includes("\x1b[1A\r\x1b[0J"));
    assert.match(stdout.output, /\[1\/2\] a\.json/);
    assert.match(stdout.output, /\[2\/2\] b\.json · Recording/);

    job1.onComplete("./a.mp4 (H.264 90 KB)", 2500);
    job2.failPhase();
    job2.onFail('Could not find target element "#missing".');
    manager.dispose();

    assert.match(stdout.output, /✔ \[1\/2\] \.\/a\.mp4 \(H\.264 90 KB\) · 2\.5s/);
    assert.match(
      stderr.output,
      /✗ Failed recording b\.json \(Step 2\/3: Click #missing\): Could not find target element "#missing"\./
    );
  });

  it("falls back to 80 columns when stdout.columns is 0", () => {
    const stdout = createMockStream({ isTTY: true, columns: 0 });
    const manager = new ProgressManager({
      totalJobs: 1,
      workerCount: 1,
      verbosity: "normal",
      stdout,
      isTTY: true,
      useColor: false,
      tickIntervalMs: 0,
    });
    const job = manager.createJobReporter(1, "demo.json");
    job.startPhase("launch", "Launching headless Chrome...");
    manager.dispose();

    assert.match(stdout.output, /Launching headless Chrome\.\.\./);
  });
});
