const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SAFE_SUBDOMAIN_RE = /^[a-z0-9-]+$/i;
const CODEPEN_URL_RE =
  /^https?:\/\/(?:www\.)?codepen\.io\/(?:editor\/)?([^/?#]+)\/(pen|embed|full|debug|live|details)\/([^/?#]+)(?:\/([^/?#]+))?/i;
const CODEPEN_DEV_HOST_RE = /^([a-z0-9-]+)\.codepen\.dev$/i;

export type SourceUrlKind =
  | "codepen-v2"
  | "codepen-dev"
  | "codepen-v1"
  | "generic"
  | "relative";

export interface ConvertedUrlResult {
  /**
   * Normalized URL to store and display. Preserves full CodePen URLs as entered
   * rather than destructively rewriting them on input or import.
   */
  url: string;
  originalUrl: string;
  /**
   * Primary direct preview/recording URL resolved behind the scenes
   * (for CodePen 2.0 pens, `https://<penId>.codepen.dev/?animations=run&type=embed`).
   */
  previewUrl: string;
  /**
   * Ordered candidate URLs to attempt behind the scenes when presenting or recording:
   * - CodePen 2.0 with `<penId>` + `<secretHash>`:
   *   1. `https://<penId>.codepen.dev/?animations=run&type=embed` (public pens)
   *   2. `https://<secretHash>.codepen.dev/?animations=run&type=embed` (fallback when private / 404)
   * - All other URLs: `[previewUrl]`.
   */
  previewUrls: string[];
  /** Whether the behind-the-scenes `previewUrl` differs from the stored `url`. */
  converted: boolean;
  kind: SourceUrlKind;
  editUrl?: string;
  user?: string;
  penId?: string;
  secretHash?: string;
  note?: string;
}

export interface ConvertUrlOptions {
  /** Allow relative paths like `./sample-demo.html` or `/sample-demo.html`. */
  allowRelative?: boolean;
}

/**
 * Validates and inspects a demo source URL while preserving full CodePen URLs
 * as entered/stored. Behind-the-scenes preview/recording targets are returned in
 * `previewUrl` and `previewUrls`:
 *
 * - CodePen 2.0 with `<uuid>/<secretHash>`:
 *   stores the full `codepen.io` URL as-is;
 *   `previewUrls` = `[https://<uuid>.codepen.dev/?animations=run&type=embed, https://<secretHash>.codepen.dev/?animations=run&type=embed]`
 * - CodePen 2.0 with `<uuid>`:
 *   stores the full `codepen.io` URL as-is;
 *   `previewUrls` = `[https://<uuid>.codepen.dev/?animations=run&type=embed]`
 * - Already `*.codepen.dev`: preserved as-is.
 * - Classic CodePen 1.0 (short slug):
 *   stores the full `codepen.io` URL as-is;
 *   `previewUrls` = `[https://codepen.io/<user>/embed/<slug>?default-tab=result]` (or debug URL as-is).
 */
export function convertSourceUrl(
  rawInput: string,
  options: ConvertUrlOptions = {}
): ConvertedUrlResult {
  const trimmed = rawInput.trim();
  if (!trimmed) {
    throw new Error("Please enter a demo URL.");
  }

  // Allow relative local URLs when explicitly enabled (e.g. built-in sample demo or CLI --base-url).
  if (
    options.allowRelative &&
    (trimmed.startsWith("./") || trimmed.startsWith("/")) &&
    !trimmed.startsWith("//")
  ) {
    return {
      url: trimmed,
      originalUrl: trimmed,
      previewUrl: trimmed,
      previewUrls: [trimmed],
      converted: false,
      kind: "relative",
    };
  }

  let candidate = trimmed;
  if (
    /^(?:www\.)?codepen\.io\//i.test(candidate) ||
    /^[a-z0-9-]+\.codepen\.dev(?:\/|$|\?)/i.test(candidate)
  ) {
    candidate = `https://${candidate}`;
  } else if (/^(?:localhost|127\.0\.0\.1)(?::\d+)?(?:\/|$|\?)/i.test(candidate)) {
    candidate = `http://${candidate}`;
  }

  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    throw new Error(`Invalid URL: "${trimmed}". Expected an http(s):// URL.`);
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(
      `Unsupported URL protocol "${parsed.protocol}". Only http:// and https:// URLs are allowed.`
    );
  }

  const normalizedUrl = parsed.toString();

  // Already a *.codepen.dev preview URL
  const devHostMatch = parsed.hostname.match(CODEPEN_DEV_HOST_RE);
  if (devHostMatch) {
    return {
      url: normalizedUrl,
      originalUrl: trimmed,
      previewUrl: normalizedUrl,
      previewUrls: [normalizedUrl],
      converted: false,
      kind: "codepen-dev",
      penId: devHostMatch[1],
    };
  }

  // Standard codepen.io URL — keep full URL as stored, resolve *.codepen.dev behind the scenes
  const match = candidate.match(CODEPEN_URL_RE);
  if (match) {
    const [, user, modeRaw, penId, secretHash] = match;
    const mode = modeRaw.toLowerCase();
    const hashParts = [penId, secretHash].filter((p): p is string => Boolean(p));
    const isCodePenV2 = Boolean(penId && UUID_RE.test(penId));

    if (isCodePenV2) {
      if (!SAFE_SUBDOMAIN_RE.test(penId)) {
        throw new Error(`Invalid CodePen identifier "${penId}".`);
      }
      if (secretHash && !SAFE_SUBDOMAIN_RE.test(secretHash)) {
        throw new Error(`Invalid CodePen secret hash "${secretHash}".`);
      }
      const primaryUrl = `https://${penId}.codepen.dev/?animations=run&type=embed`;
      const previewUrls = [primaryUrl];
      if (secretHash && secretHash.toLowerCase() !== penId.toLowerCase()) {
        previewUrls.push(`https://${secretHash}.codepen.dev/?animations=run&type=embed`);
      }
      const editUrl = `https://codepen.io/editor/${encodeURIComponent(user)}/pen/${hashParts.map(encodeURIComponent).join("/")}`;
      return {
        url: normalizedUrl,
        originalUrl: trimmed,
        previewUrl: primaryUrl,
        previewUrls,
        converted: true,
        kind: "codepen-v2",
        editUrl,
        user,
        penId,
        ...(secretHash ? { secretHash } : {}),
        note: secretHash
          ? `Resolves via ${penId}.codepen.dev (falls back to ${secretHash}.codepen.dev if private)`
          : `Resolves via ${penId}.codepen.dev`,
      };
    }

    // Classic CodePen 1.0 (short slug) — not served on *.codepen.dev
    const editUrl = `https://codepen.io/${encodeURIComponent(user)}/pen/${hashParts.map(encodeURIComponent).join("/")}`;
    const previewUrl =
      mode === "debug"
        ? normalizedUrl
        : `https://codepen.io/${encodeURIComponent(user)}/embed/${hashParts.map(encodeURIComponent).join("/")}?default-tab=result`;

    return {
      url: normalizedUrl,
      originalUrl: trimmed,
      previewUrl,
      previewUrls: [previewUrl],
      converted: previewUrl !== normalizedUrl,
      kind: "codepen-v1",
      editUrl,
      user,
      penId,
      note:
        mode === "debug"
          ? "Classic CodePen 1.0 debug URL."
          : "Classic CodePen 1.0 pen resolves via embed result URL (only CodePen 2.0 pens use *.codepen.dev).",
    };
  }

  return {
    url: normalizedUrl,
    originalUrl: trimmed,
    previewUrl: normalizedUrl,
    previewUrls: [normalizedUrl],
    converted: false,
    kind: "generic",
  };
}

/**
 * Returns the ordered candidate preview/recording URLs for a stored source URL.
 */
export function getPreviewUrlCandidates(
  rawInput: string,
  options: ConvertUrlOptions = {}
): string[] {
  return convertSourceUrl(rawInput, options).previewUrls;
}

/**
 * Checks whether a string is a safe http/https URL (or optional relative path).
 */
export function isSafeDemoUrl(raw: string, allowRelative = false): boolean {
  try {
    convertSourceUrl(raw, { allowRelative });
    return true;
  } catch {
    return false;
  }
}

/**
 * Returns true when an input argument looks like an http(s):// URL rather than
 * a local filesystem path.
 */
export function isRemoteRecordingUrl(rawInput: string): boolean {
  return /^https?:\/\//i.test(rawInput.trim());
}

/**
 * Parses and validates a remote recording JSON URL (`http://` or `https://`,
 * without embedded credentials).
 */
export function validateRemoteRecordingUrl(rawInput: string): URL {
  const trimmed = rawInput.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(`Invalid recording URL: "${trimmed}".`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(
      `Unsupported recording URL protocol "${parsed.protocol}". Only http:// and https:// URLs are supported.`
    );
  }
  if (parsed.username || parsed.password) {
    throw new Error("Recording URLs with embedded credentials are not allowed.");
  }
  return parsed;
}

/**
 * Extracts a safe filesystem stem from a recording JSON URL path (e.g.
 * `.../raw/my-demo.recording.json` -> `"my-demo"`). Returns `null` when the URL
 * path does not end with a descriptive `.json` filename.
 */
export function extractRecordingStemFromUrl(rawUrl: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return null;
  }
  const segments = parsed.pathname.split("/").filter(Boolean);
  if (segments.length === 0) return null;
  let lastSeg = segments[segments.length - 1];
  try {
    lastSeg = decodeURIComponent(lastSeg);
  } catch {
    // Keep undecoded segment if percent-encoding is malformed
  }
  // Use only the final basename after any encoded slashes/backslashes
  const baseName = lastSeg.split(/[/\\]/).pop() ?? "";
  if (!/\.json$/i.test(baseName)) return null;

  const stripped = baseName
    .replace(/\.json$/i, "")
    .replace(/\.recording$/i, "");
  const safe = stripped
    .replace(/[^a-zA-Z0-9._-]+/g, "-")
    .replace(/^[.-]+|[.-]+$/g, "")
    .replace(/-+/g, "-")
    .slice(0, 64);

  return safe || null;
}

/**
 * Builds the stable "always latest" GitHub Gist raw file URL
 * (`https://gist.githubusercontent.com/<owner>/<gistId>/raw/<filename>`).
 */
export function buildGistRawUrl(
  ownerLogin: string,
  gistId: string,
  filename: string,
  rawBaseOrigin = "https://gist.githubusercontent.com"
): string {
  const owner = ownerLogin.trim();
  const id = gistId.trim();
  const file = filename.trim();
  if (!owner || !id || !file) {
    throw new Error("ownerLogin, gistId, and filename are required to build a Gist raw URL.");
  }
  if (/[\\/]/.test(file) || file === "." || file === "..") {
    throw new Error(`Invalid Gist filename: "${file}".`);
  }
  const base = rawBaseOrigin.replace(/\/+$/, "");
  return `${base}/${encodeURIComponent(owner)}/${encodeURIComponent(id)}/raw/${encodeURIComponent(file)}`;
}

/**
 * Builds a direct recording JSON URL served by The Democorder Studio:
 * - Private / token-authenticated: `<origin>/r/<recordingId>/<shareToken>/<filename>`
 * - Public shorthand (no token):   `<origin>/r/<recordingId>/<filename>`
 */
export function buildDirectRecordingUrl(
  baseOrigin: string,
  recordingId: string,
  filename: string,
  shareToken?: string | null
): string {
  const origin = baseOrigin.trim().replace(/\/+$/, "");
  const id = recordingId.trim();
  const file = filename.trim();
  const token = shareToken?.trim() ?? "";

  if (!origin || !id || !file) {
    throw new Error(
      "baseOrigin, recordingId, and filename are required to build a direct recording URL."
    );
  }
  let parsedOrigin: URL;
  try {
    parsedOrigin = new URL(origin);
  } catch {
    throw new Error(`Invalid baseOrigin: "${origin}".`);
  }
  if (parsedOrigin.protocol !== "http:" && parsedOrigin.protocol !== "https:") {
    throw new Error(`Unsupported protocol "${parsedOrigin.protocol}" for direct recording URL.`);
  }
  if (!/^[a-zA-Z0-9_-]{3,80}$/.test(id)) {
    throw new Error(`Invalid recordingId: "${id}".`);
  }
  if (/[\\/]/.test(file) || file === "." || file === ".." || !/\.json$/i.test(file)) {
    throw new Error(`Invalid recording filename: "${file}".`);
  }
  if (token && !/^[a-zA-Z0-9_-]{8,128}$/.test(token)) {
    throw new Error("Invalid shareToken format.");
  }

  const encodedId = encodeURIComponent(id);
  const encodedFile = encodeURIComponent(file);
  if (token) {
    return `${parsedOrigin.origin}/r/${encodedId}/${encodeURIComponent(token)}/${encodedFile}`;
  }
  return `${parsedOrigin.origin}/r/${encodedId}/${encodedFile}`;
}

/**
 * Suggests a safe download filename for exported JSON.
 * Prefers a slugified project `name` when provided, falling back to URL path/host.
 */
export function suggestExportFilename(url?: string, name?: string): string {
  if (name && name.trim()) {
    const slug = name
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 48);
    if (slug) return `${slug}.recording.json`;
  }
  if (!url) return "recording.json";
  try {
    const parsed = new URL(url, "https://example.invalid");
    const devMatch = parsed.hostname.match(CODEPEN_DEV_HOST_RE);
    if (devMatch) {
      return `recording-${devMatch[1].slice(0, 12)}.json`;
    }
    const cpMatch = parsed.toString().match(CODEPEN_URL_RE);
    if (cpMatch && cpMatch[3]) {
      return `recording-${cpMatch[3].slice(0, 12)}.json`;
    }
    const segs = parsed.pathname
      .split("/")
      .map((s) => s.trim())
      .filter((s) => s && s !== "index.html");
    const last = segs[segs.length - 1]?.replace(/\.html?$/i, "");
    if (last) {
      const safe = last.replace(/[^a-zA-Z0-9_-]/g, "-").replace(/-+/g, "-").slice(0, 48);
      if (safe) return `${safe}.recording.json`;
    }
  } catch {
    // Fall back to default
  }
  return "recording.json";
}
