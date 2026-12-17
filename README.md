# 🌸 The Democorder CLI (`democorder`)

> Scripted, reproducible web demo recordings.

Headless Chrome CDP video recorder CLI for portable [`recording.json`](https://democorder.app/format) files — part of **[The Democorder](https://democorder.app/)**.

Reads the target `"url"` stored in each recording JSON (auto-converting CodePen 2.0 URLs to `*.codepen.dev`), runs the scripted interactions in headless Chrome 153+ via native CDP `Page.startScreenRecording`, and outputs an H.264 `.mp4`, a companion AV1 `-av1.mp4` (when supported by `ffmpeg`), and an `.avif` poster image.

## Links

- **Website:** [democorder.app](https://democorder.app/) — Overview, workflow, and live examples
- **The Democorder Studio:** [studio.democorder.app](https://studio.democorder.app/) — Visual `recording.json` editor with live 1× preview and direct CLI URLs
- **Format Reference:** [democorder.app/format](https://democorder.app/format) — Full `recording.json` schema, options, and 21 step actions ([JSON Schema](https://democorder.app/schema/recording.schema.json))
- **npm:** [npmjs.com/package/democorder](https://www.npmjs.com/package/democorder)

## Creating `recording.json` files

The easiest way to author and fine-tune a `recording.json` is visually in **[The Democorder Studio](https://studio.democorder.app/)**. Paste any demo URL, build your step timeline over a live preview stage, and either export the JSON file or pass its direct Studio URL straight to `democorder`.

To author or edit `recording.json` files by hand, see the **[`recording.json` format reference](https://democorder.app/format)**, add `"$schema": "https://democorder.app/schema/recording.schema.json"` for IDE autocomplete, or import the TypeScript types directly via `import type { RecordingConfig } from "democorder/types"`.

## Requirements

- **Node.js** 22 or newer
- **Google Chrome 153+** or **Chromium 153+** (required for native CDP `Page.startScreenRecording`; auto-detected, or set `CHROME_BIN` / `--chrome`)
- **`ffmpeg`** (auto-detected, or set `FFMPEG_BIN` / `--ffmpeg`; optional when using `--raw-av1`)

## Installation

Install globally with npm:

```sh
npm install -g democorder
```

Or run on demand without installing via `npx`:

```sh
npx democorder <recording.json | url>
```

## Usage

Pass one or more local `recording.json` files or remote `http(s)://` JSON URLs:

```sh
# Using npx (no install required)
npx democorder path/to/recording.json
npx democorder https://studio.democorder.app/r/<recording-id>/demo.recording.json
npx democorder https://studio.democorder.app/r/<recording-id>/<share-token>/demo.recording.json

# Or directly when installed
democorder path/to/recording.json
democorder https://studio.democorder.app/r/<recording-id>/demo.recording.json
democorder https://studio.democorder.app/r/<recording-id>/<share-token>/demo.recording.json
```

You can also record multiple files in one run (optionally in parallel with `--concurrency`):

```sh
democorder recordings/*.recording.json -o ./out/ --concurrency 4
```

### Options

| Flag | Description |
| --- | --- |
| `-o, --out <path>` | Output `.mp4` path (single input) or output directory (multiple inputs, or path ending in `/`). Defaults to `<dir>/<stem>.mp4` for local files or `./<stem>.mp4` for URLs. |
| `-u, --url <url>` | Override `"url"` from `recording.json` (auto-converts CodePen 2.0 URLs to `*.codepen.dev`). |
| `--base-url <origin>` | Origin to prepend when `recording.json` uses a relative `url` (e.g. `http://127.0.0.1:5173`). |
| `--no-av1` | Skip companion `-av1.mp4` encode. |
| `--raw-av1` | Save Chrome's native VFR AV1 MP4 directly to the output `.mp4` path without `ffmpeg` (skips H.264 re-encode; cannot be combined with `--capture-speed < 1` or `--keep-frames`). |
| `--no-poster` | Skip companion `.avif` poster generation. |
| `--headful` | Force a visible Chrome window (auto-enabled above 60 fps on GUI desktops for >60 Hz display VSync, e.g. 120 Hz ProMotion). |
| `--headless` | Force `--headless=new` even when recording above 60 fps. |
| `--dry-run` | Validate `recording.json` file(s) and resolved URLs without launching Chrome. |
| `--keep-frames` | Extract CFR PNG frames next to output video for debugging. |
| `--capture-speed <n\|auto>` | Capture speed factor (`0.1`–`1`, or `auto`, default: `1` real-time). Lower values (e.g. `0.5`) record slow-motion and speed back up to 1× during encode for ultra-heavy 3D/WebGL scenes; avoid `< 1` for demos using JS timers or `<video>`. |
| `--chrome <path>` | Custom Chrome 153+ / Chromium 153+ binary (or `CHROME_BIN`). |
| `--ffmpeg <path>` | Custom `ffmpeg` binary (or `FFMPEG_BIN`). |
| `--concurrency <n>` | Parallel recordings when passing multiple JSON files (`1`–`8`, default: `1`). |
| `--verbose` | Log each individual step and detailed progress milestones. |
| `-q, --quiet` | Suppress progress output; show only final results and errors. |
| `-h, --help` | Show help message. |

## License

MIT
