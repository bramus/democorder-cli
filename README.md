# 🌸 The Democorder CLI (`democorder`)

> Scripted, reproducible web demo recordings.

Headless Chrome CDP video recorder CLI for portable `recording.json` files created with [The Democorder](https://democorder.app).

Reads the target `"url"` stored in each recording JSON (auto-converting CodePen 2.0 URLs to `*.codepen.dev`), runs the scripted interactions in headless Chrome, and outputs an H.264 `.mp4`, a companion AV1 `-av1.mp4` (when supported by `ffmpeg`), and an `.avif` poster image.

## Requirements

- **Node.js** 22 or newer
- **Google Chrome** or **Chromium** (auto-detected, or set `CHROME_BIN` / `--chrome`)
- **`ffmpeg`** (auto-detected, or set `FFMPEG_BIN` / `--ffmpeg`)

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
npx democorder https://democorder.app/r/<recording-id>/demo.recording.json
npx democorder https://democorder.app/r/<recording-id>/<share-token>/demo.recording.json

# Or directly when installed
democorder path/to/recording.json
democorder https://democorder.app/r/<recording-id>/demo.recording.json
democorder https://democorder.app/r/<recording-id>/<share-token>/demo.recording.json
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
| `--no-poster` | Skip companion `.avif` poster generation. |
| `--dry-run` | Validate `recording.json` file(s) and resolved URLs without launching Chrome. |
| `--keep-frames` | Save resampled frames alongside output for debugging. |
| `--capture-speed <n\|auto>` | Capture speed factor (`0.1`–`1`, or `auto`, default: `auto` — records at `0.5×` when `fps > 30` and `1×` otherwise, resampling back to 1× real-time). Pass `1` for demos using JS timers or `<video>`. |
| `--chrome <path>` | Custom Chrome/Chromium binary (or `CHROME_BIN`). |
| `--ffmpeg <path>` | Custom `ffmpeg` binary (or `FFMPEG_BIN`). |
| `--concurrency <n>` | Parallel recordings when passing multiple JSON files (`1`–`8`, default: `1`). |
| `--verbose` | Log each individual step and detailed progress milestones. |
| `-q, --quiet` | Suppress progress output; show only final results and errors. |
| `-h, --help` | Show help message. |

## License

MIT
