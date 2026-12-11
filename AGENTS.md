# AGENTS.md — `democorder`

Headless Chrome CDP video recorder CLI for portable `recording.json` files. Consumes the shared schema and helpers from `../democorder-lib` (`file:../democorder-lib`) and pairs with the visual editor in `../democorder-studio`.

## Commands

See `package.json` for scripts (note `prebuild` and `pretypecheck` automatically rebuild `../democorder-lib`):
- `npm run build` — builds `democorder-lib`, cleans and compiles `src/` to `dist/cli/`, then runs `postbuild` (`scripts/postbuild.js`) to rewrite `democorder-lib` imports directly to their owning `./lib/*.js` modules, copy only transitively reachable runtime `.js` modules into `dist/cli/lib/`, copy `README.md`/`LICENSE`, mark `dist/cli/index.js` executable, and emit a clean root-relative `dist/package.json` without `democorder-lib` in `dependencies`.
- `npm run typecheck` — builds `democorder-lib` and runs `tsc --noEmit`.
- `npm test` — builds and runs `node --test test/*.test.mjs`.
- `npm run record -- <args>` — runs `dist/cli/index.js` (also exposed as the `democorder` bin). Accepts local `recording.json` files or remote `http(s)://` JSON URLs (auto-busting GitHub Gist raw CDN cache). Use `--dry-run` to validate JSONs and URL resolution without launching Chrome.
- `npm run pub` — builds and publishes `./dist` as the package root (`npm publish ./dist`). Direct `npm publish` from the repo root is blocked by `prepublishOnly`. Pass `-- --dry-run` to verify the tarball manifest locally.

Requires a local Chrome/Chromium binary (auto-detected or `CHROME_BIN` / `--chrome`) and `ffmpeg` (`FFMPEG_BIN` / `--ffmpeg`), plus `sharp` (in `package.json`) for resizing and AVIF poster encoding.

## Source Map

- `src/index.ts` — CLI argument parser, usage text, job builder, and bounded-concurrency runner.
- `src/recorder.ts` — Core recording orchestrator: JSON loading & validation, behind-the-scenes CodePen candidate probing (`resolveReachableTargetUrl`), CDP session setup, step execution loop, screencast frame capture & constant-FPS resampling, and temp-dir lifecycle.
- `src/bootstrap.ts` — In-page script (`buildPageBootstrapScript`) injected via `Page.addScriptToEvaluateOnNewDocument` so the cursor/overlay and `window.__recordHelpers` survive cross-document navigations.
- `src/cdp.ts` — Zero-dependency Chrome launcher (`findChrome`, `launchChrome`) and raw WebSocket CDP client (`createCdpSession`).
- `src/encode.ts` — `ffmpeg` discovery, AV1 encoder detection, streaming frame piping for H.264 / AV1 MP4 with live `-progress pipe:1` parsing, and `sharp`-based AVIF poster output (`encodeMediaOutputs`).
- `src/progress.ts` — Zero-dependency terminal progress reporter (`ProgressManager`, `createFfmpegProgressParser`, `sanitizeTerminalText`) supporting animated TTY phase/step/encode progress (single-job and concurrent multi-line dashboard) plus clean plain-text milestones for non-TTY/CI.
- `scripts/postbuild.js` — Assembles `./dist` as a minimal, self-contained publishable package root (resolves imported `democorder-lib` symbols to their owning leaf modules, rewrites `dist/cli/*.js` imports to `./lib/<module>.js`, copies only transitively reachable `.js` modules into `dist/cli/lib/`, copies `README.md`/`LICENSE` into `dist/`, marks `dist/cli/index.js` executable, and writes a rewritten `dist/package.json` with `democorder-lib` removed from `dependencies`, `./dist/` stripped, and repo-only fields removed).

## Key Architectural Decisions & Invariants

- **Direct CDP over WebSocket (`src/cdp.ts`):** Uses Node's built-in `WebSocket` and `child_process.spawn` directly — do not introduce Puppeteer/Playwright. Chrome remote debugging binds strictly to `127.0.0.1` with an ephemeral per-job profile in `os.tmpdir()` cleaned up in `finally`.
- **Screencast capture, in-page `rAF` animations, and CFR resampling (`src/cdp.ts`, `src/recorder.ts`, `src/bootstrap.ts`):** Launches Chrome with `--disable-frame-rate-limit` and background-throttling disable flags plus `Page.bringToFront()` (never combine `--disable-gpu-vsync` with `--disable-frame-rate-limit`, which causes idle `rAF` runaway). Captures via `Page.startScreencast` (default JPEG quality `88`, deferring base64 decoding until after capture so `Page.screencastFrameAck` flushes immediately), drives `scroll`, `resize`, `changeInput` range sliders, and click rings inside the page on `requestAnimationFrame` (and uses in-page pointer tracking / parallel dispatch for `moveTo`/`drag`), and resamples timestamped frames via bounded nearest-neighbor (`resampleFramesToCfr`) before piping to `ffmpeg` (`src/encode.ts`). Supports time-dilated capture via `--capture-speed <0.1–1|auto>` (default `"auto"`: `0.5×` when `fps > 30`, `1×` otherwise — using `Animation.setPlaybackRate` + scaled step durations, resampled back to 1× real-time). Even output dimensions are enforced via `makeEven()` for video codec compatibility.
- **Top-layer overlay promotion (`src/bootstrap.ts`):** The virtual cursor, click ripple ring, keycap HUD, and optional custom scrollbar live inside a `popover="manual"` overlay (`#__record_overlay`). `HTMLDialogElement.prototype.showModal`, `HTMLElement.prototype.showPopover`, and `toggle` events are hooked so the cursor stays promoted above modals, popovers, and `appearance: base-select` pickers.
- **Behind-the-scenes CodePen candidate fallback (`src/recorder.ts`):** `loadRecordingJsonFile()` resolves ordered candidates via `convertSourceUrl()` from `democorder-lib`. `resolveReachableTargetUrl()` probes `<penId>.codepen.dev` first and falls back to `<secretHash>.codepen.dev` on 404/failure (for private CodePen 2.0 pens) while leaving the stored URL untouched.
- **Step parity with Studio (`src/recorder.ts`):**
  - `eval` (**Execute JavaScript**) awaits a 2-`requestAnimationFrame` paint settle after execution (matching legacy `beforeStartEval`, which `src/recorder.ts` still executes if present in un-migrated JSONs).
  - `type` supports `$0` (`isFocusedElementSelector`) to type into the currently focused editable element (no-op if none).
  - `clickEffect` is read globally from `config.clickEffect` (default `true`).
  - `resize` tracks the element's live bottom-right handle on every animation tick and uses `ns-resize` for height-only resizes (`ew-resize` otherwise).
  - `select` enforces `appearance: base-select` via `buildBaseSelectEnforcementCss()` from `democorder-lib` unless opted out.
  - `drag` supports both mouse and touch input (`input: "touch"`), plus waypoint and circular paths.
- **ESM `.js` extensions:** `tsconfig.json` uses `NodeNext`; keep `.js` extensions on all relative imports inside `src/`.

## Security Rules

- **No shell invocation:** Always launch Chrome and `ffmpeg` with `spawn` / `execFileSync` and `shell: false` (`src/cdp.ts`, `src/encode.ts`).
- **Safe DOM in injected bootstrap (`src/bootstrap.ts`):** Build all injected overlay/alert DOM and SVG via `createElement` / `createElementNS` and `textContent` — never `innerHTML` / `outerHTML` / `insertAdjacentHTML`.
- **Untrusted JSON hardening (`src/recorder.ts`):** Always pass parsed JSON through `stripUnsafeKeys()`, `assertValidRecordingConfig()`, and `validateChromeFlags()` from `democorder-lib`. Reject null bytes in user-supplied file/binary paths (`src/index.ts`, `src/cdp.ts`, `src/encode.ts`).
