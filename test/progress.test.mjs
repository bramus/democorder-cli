/**
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  createFfmpegProgressParser,
  formatElapsed,
  formatStepDescription,
  ProgressManager,
  renderProgressBar,
  sanitizeTerminalText,
  truncateAnsiLine,
} from "../dist/progress.js";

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
  it("renders animated single-job progress in TTY mode and settles each phase cleanly", () => {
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

    const job = manager.createJobReporter(1, "demo.recording.json");
    job.onStart("Loading demo.recording.json...");
    assert.match(stdout.output, /Loading demo\.recording\.json\.\.\./);

    clock = 200;
    job.onJobReady({
      label: "demo.recording.json",
      name: "Cover Flow",
      resolvedUrl: "https://example.com/demo",
      viewportWidth: 960,
      viewportHeight: 720,
      outputWidth: 1920,
      outputHeight: 1440,
      fps: 30,
      dpr: 2,
      enabledStepsCount: 2,
      totalStepsCount: 2,
      estimatedDurationMs: 1500,
      outPath: "/tmp/demo.mp4",
    });

    job.startPhase("launch", "Launching headless Chrome...");
    clock = 900;
    job.completePhase("launch", "Chrome ready");

    job.startPhase("record", "Recording 2 steps (~1.50s)...");
    job.onStepStart({
      index: 1,
      total: 2,
      action: "click",
      actionLabel: "Click",
      summary: ".start",
      estimatedMs: 500,
      completedEstimatedMs: 0,
      totalEstimatedMs: 1500,
      recordingElapsedMs: 100,
      rawFrames: 4,
    });
    assert.match(stdout.output, /Recording \[.*\] 1\/2 · Click \.start/);

    clock = 2400;
    job.completePhase("record", "Recorded 2 steps · 1.5s (45 frames, 38 raw)");

    job.startPhase("encodeH264", "Encoding H.264 (45 frames)...");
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
    job.completePhase("encodeH264", "Encoded H.264 · 128.0 KB");
    job.onComplete("demo.mp4 (1920×1440, 1.5s)", 3600);
    manager.dispose();

    assert.match(stdout.output, /▶ Recording demo\.recording\.json — Cover Flow/);
    assert.match(stdout.output, /✓ Chrome ready \(0\.7s\)/);
    assert.match(stdout.output, /✓ Recorded 2 steps · 1\.5s \(45 frames, 38 raw\)/);
    assert.match(stdout.output, /✓ Encoded H\.264 · 128\.0 KB \(1\.2s\)/);
    assert.match(stdout.output, /✓ demo\.mp4 \(1920×1440, 1\.5s\) · 3\.6s total/);
  });

  it("emits clean plain-text milestones without ANSI codes in non-TTY mode", () => {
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
    job.onJobReady({
      label: "demo.json",
      resolvedUrl: "https://example.com/",
      viewportWidth: 960,
      viewportHeight: 720,
      outputWidth: 960,
      outputHeight: 720,
      fps: 30,
      dpr: 1,
      enabledStepsCount: 1,
      totalStepsCount: 1,
      estimatedDurationMs: 600,
      outPath: "/tmp/demo.mp4",
    });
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
    clock = 600;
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
    job.completePhase("record", "Recorded 1 step · 0.6s (18 frames, 18 raw)");
    job.startPhase("encodeH264", "Encoding H.264 (18 frames)...");
    job.onEncodeProgress({
      codec: "h264",
      encoderLabel: "H.264",
      pipedFrames: 18,
      encodedFrames: 10,
      totalFrames: 18,
      speed: "3.0x",
      finalizing: false,
    });
    clock = 900;
    job.completePhase("encodeH264", "Encoded H.264 · 40.0 KB");
    job.onComplete("demo.mp4 (960×720)", 900);
    manager.dispose();

    assert.equal(stdout.output.includes("\x1b"), false);
    assert.equal(stdout.output.includes("\r"), false);
    assert.match(stdout.output, /• Recording 1 step \(~600ms\)\.\.\./);
    assert.match(stdout.output, /· \[1\/1\] Wait 600ms/);
    assert.match(stdout.output, /· H\.264: 50% \(10\/18f, 3\.0x\)/);
    assert.match(stdout.output, /✓ Encoded H\.264 · 40\.0 KB \(0\.3s\)/);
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
    job1.completePhase("launch", "Chrome ready");
    job1.onComplete("ok.mp4 (960×720)", 1200);

    const job2 = manager.createJobReporter(2, "bad.json");
    job2.startPhase("prepare", "Loading page...");
    job2.failPhase();
    job2.onFail("Timed out");
    manager.dispose();

    assert.doesNotMatch(stdout.output, /Launching|Chrome ready/);
    assert.match(stdout.output, /✓ ok\.mp4 \(960×720\) · 1\.2s total/);
    assert.match(stderr.output, /✗ Failed recording bad\.json: Timed out/);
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

    job1.onComplete("a.mp4 (960×720)", 2500);
    job2.failPhase();
    job2.onFail('Could not find target element "#missing".');
    manager.dispose();

    assert.match(stdout.output, /\[1\/2\] ✓ a\.mp4 \(960×720\) · 2\.5s total/);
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
