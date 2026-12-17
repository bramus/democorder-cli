import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, "..");
const distDir = path.join(rootDir, "dist");
const cliDir = path.join(distDir, "cli");
const libDir = path.join(distDir, "lib");

if (!fs.existsSync(cliDir)) {
  throw new Error("Expected ./dist/cli to exist after TypeScript compilation.");
}

if (!fs.existsSync(libDir)) {
  throw new Error("Expected ./dist/lib to exist after TypeScript compilation.");
}

// 1. Copy essential metadata files from root into dist/
const filesToCopy = ["README.md", "LICENSE"];
for (const file of filesToCopy) {
  const srcPath = path.join(rootDir, file);
  if (fs.existsSync(srcPath)) {
    fs.copyFileSync(srcPath, path.join(distDir, file));
  }
}

// 2. Ensure CLI entrypoint in dist/cli/ is executable
const cliEntry = path.join(cliDir, "index.js");
if (fs.existsSync(cliEntry)) {
  fs.chmodSync(cliEntry, 0o755);
}

// 3. Prepare and rewrite package.json for dist/
const pkgPath = path.join(rootDir, "package.json");
const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"));

// Strip repo-only fields so consumers get a clean package manifest
delete pkg.scripts;
delete pkg.devDependencies;
delete pkg.files;

// Normalize bin paths relative to the published package root (no leading "./" per npm pkg fix)
const normalizeBinPath = (value) =>
  typeof value === "string"
    ? value.replace(/^(?:\.\/)?dist\//, "").replace(/^\.\//, "")
    : value;

if (typeof pkg.bin === "string") {
  pkg.bin = normalizeBinPath(pkg.bin);
} else if (pkg.bin && typeof pkg.bin === "object") {
  for (const [cmd, target] of Object.entries(pkg.bin)) {
    pkg.bin[cmd] = normalizeBinPath(target);
  }
}

// Rewrite ./dist/ paths to ./ so any entry points resolve relative to the published package root
const distPkgContent =
  JSON.stringify(pkg, null, 2).replaceAll("./dist/", "./") + "\n";

fs.writeFileSync(path.join(distDir, "package.json"), distPkgContent, "utf8");
