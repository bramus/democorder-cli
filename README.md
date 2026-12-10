# 🌸 The Democorder CLI (`democorder-cli`)

> Reproducible web demo recordings.

Headless Chrome CDP video recorder CLI for portable `recording.json` files built with [The Democorder](../democorder-studio) and [`democorder-lib`](../democorder-lib).

## Setup

Make sure `../democorder-lib` is built first, then install and build:

```sh
npm install
npm run build
```

## Usage

```sh
# Using npm script (local file or remote URL)
npm run record -- path/to/recording.json
npm run record -- https://gist.githubusercontent.com/<user>/<gist-id>/raw/demo.recording.json

# Or via installed/linked binary
npx democorder path/to/recording.json
npx democorder https://gist.githubusercontent.com/<user>/<gist-id>/raw/demo.recording.json
```

### Options

| Flag | Description |
| --- | --- |
| `-o, --out <path>` | Output `.mp4` path (single input) or output directory (multiple inputs). Defaults to `<dir>/<stem>.mp4` for local files or `./<stem>.mp4` for URLs. |
| `-u, --url <url>` | Override `"url"` from `recording.json` (auto-converts CodePen 2.0 URLs to `*.codepen.dev`). |
| `--base-url <origin>` | Origin to prepend when `recording.json` uses a relative `url` (e.g. `http://127.0.0.1:5173`). |
| `--no-av1` | Skip companion `-av1.mp4` encode. |
| `--no-poster` | Skip companion `.avif` poster generation. |
| `--dry-run` | Validate `recording.json` file(s) and resolved URLs without launching Chrome. |
| `--keep-frames` | Save resampled frames alongside output for debugging. |
| `--chrome <path>` | Custom Chrome/Chromium binary (or `CHROME_BIN`). |
| `--ffmpeg <path>` | Custom `ffmpeg` binary (or `FFMPEG_BIN`). |
| `--concurrency <n>` | Parallel recordings when passing multiple JSON files (`1`–`8`). |
| `--verbose` | Log each individual step and detailed progress milestones. |
| `-q, --quiet` | Suppress progress output; show only final results and errors. |

## License

Apache-2.0
