import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, "..");
const distDir = path.join(rootDir, "dist");
const cliDir = path.join(distDir, "cli");
const vendoredLibDir = path.join(cliDir, "lib");

if (!fs.existsSync(cliDir)) {
  throw new Error("Expected ./dist/cli to exist after TypeScript compilation.");
}

// 1. Resolve compiled democorder-lib and build an export -> defining-module map
const libEntryPath = fileURLToPath(import.meta.resolve("democorder-lib"));
const libDistDir = path.dirname(libEntryPath);
const libEntryRel = path.basename(libEntryPath);

if (!fs.existsSync(libDistDir)) {
  throw new Error(`Expected compiled democorder-lib at ${libDistDir}`);
}

const REEXPORT_STAR_RE = /\bexport\s+\*\s+from\s*(["'])(\.\.?\/[^"']+)\1/g;
const RELATIVE_IMPORT_RE =
  /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)(["'])(\.\.?\/[^"']+)\1/g;

const symbolToModule = new Map();

async function indexLibExports(modRelPath, visited = new Set()) {
  const normalized = path.posix.normalize(modRelPath);
  if (visited.has(normalized)) return;
  visited.add(normalized);

  const fullPath = path.join(libDistDir, normalized);
  const source = fs.readFileSync(fullPath, "utf8");

  let hasStarReexport = false;
  for (const match of source.matchAll(REEXPORT_STAR_RE)) {
    hasStarReexport = true;
    const targetRel = path.posix.normalize(
      path.posix.join(path.posix.dirname(normalized), match[2])
    );
    await indexLibExports(targetRel, visited);
  }

  // Record runtime exports defined directly by leaf modules (skips empty type-only files)
  if (!hasStarReexport) {
    const mod = await import(pathToFileURL(fullPath).href);
    for (const exportName of Object.keys(mod)) {
      if (!symbolToModule.has(exportName)) {
        symbolToModule.set(exportName, normalized);
      }
    }
  }
}

await indexLibExports(libEntryRel);

// 2. Rewrite "democorder-lib" imports in dist/cli/*.js directly to owning ./lib/*.js modules
const NAMED_LIB_IMPORT_RE =
  /\bimport\s*\{([^}]*)\}\s*from\s*(["'])democorder-lib\2\s*;?/g;
const SUBPATH_LIB_IMPORT_RE =
  /(\bfrom\s*|\bimport\s*\(\s*)(["'])democorder-lib\/([^"']+)\2/g;
const BARE_LIB_IMPORT_RE =
  /(\bfrom\s*|\bimport\s*\(\s*)(["'])democorder-lib\2/g;

const neededLibModules = new Set();

function rewriteDistImports(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (fullPath === vendoredLibDir) continue;
      rewriteDistImports(fullPath);
      continue;
    }
    if (!entry.name.endsWith(".js")) continue;

    const original = fs.readFileSync(fullPath, "utf8");
    const relLibDir = path
      .relative(path.dirname(fullPath), vendoredLibDir)
      .split(path.sep)
      .join("/");
    const relPrefix = relLibDir.startsWith(".") ? relLibDir : `./${relLibDir}`;

    // Rewrite named imports from "democorder-lib" to their exact owning module(s)
    let rewritten = original.replace(
      NAMED_LIB_IMPORT_RE,
      (_match, clause, quote) => {
        const specifiers = clause
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean);
        if (specifiers.length === 0) return "";

        const byModule = new Map();
        for (const spec of specifiers) {
          const aliasMatch = spec.match(/^([^\s]+)\s+as\s+([^\s]+)$/);
          const importedName = aliasMatch ? aliasMatch[1] : spec;
          const modFile = symbolToModule.get(importedName);
          if (!modFile) {
            throw new Error(
              `Unable to locate runtime export "${importedName}" in ${libDistDir}`
            );
          }
          neededLibModules.add(modFile);
          if (!byModule.has(modFile)) byModule.set(modFile, []);
          byModule.get(modFile).push(spec);
        }

        return [...byModule.entries()]
          .map(
            ([modFile, specs]) =>
              `import { ${specs.join(", ")} } from ${quote}${relPrefix}/${modFile}${quote};`
          )
          .join("\n");
      }
    );

    // Rewrite explicit subpath imports (e.g. "democorder-lib/validation")
    rewritten = rewritten.replace(
      SUBPATH_LIB_IMPORT_RE,
      (_match, prefix, quote, subpath) => {
        const targetFile = subpath.endsWith(".js") ? subpath : `${subpath}.js`;
        if (!fs.existsSync(path.join(libDistDir, targetFile))) {
          throw new Error(
            `democorder-lib subpath module not found: ${targetFile}`
          );
        }
        neededLibModules.add(path.posix.normalize(targetFile));
        return `${prefix}${quote}${relPrefix}/${targetFile}${quote}`;
      }
    );

    // Fallback for namespace or dynamic "democorder-lib" imports
    rewritten = rewritten.replace(
      BARE_LIB_IMPORT_RE,
      (_match, prefix, quote) => {
        neededLibModules.add(libEntryRel);
        return `${prefix}${quote}${relPrefix}/${libEntryRel}${quote}`;
      }
    );

    if (rewritten !== original) {
      fs.writeFileSync(fullPath, rewritten, "utf8");
    }
  }
}

rewriteDistImports(cliDir);

// 3. Walk transitive runtime imports inside democorder-lib and copy ONLY reachable .js files
const queue = [...neededLibModules];
while (queue.length > 0) {
  const modRel = queue.shift();
  const fullPath = path.join(libDistDir, modRel);
  const source = fs.readFileSync(fullPath, "utf8");

  for (const match of source.matchAll(RELATIVE_IMPORT_RE)) {
    const depRel = path.posix.normalize(
      path.posix.join(path.posix.dirname(modRel), match[2])
    );
    if (
      !neededLibModules.has(depRel) &&
      fs.existsSync(path.join(libDistDir, depRel))
    ) {
      neededLibModules.add(depRel);
      queue.push(depRel);
    }
  }
}

if (neededLibModules.size > 0) {
  for (const modRel of [...neededLibModules].sort()) {
    const srcPath = path.join(libDistDir, modRel);
    const destPath = path.join(vendoredLibDir, modRel);
    fs.mkdirSync(path.dirname(destPath), { recursive: true });
    const content = fs
      .readFileSync(srcPath, "utf8")
      .replace(/\r?\n?\/\/# sourceMappingURL=[^\r\n]*$/, "\n");
    fs.writeFileSync(destPath, content, "utf8");
  }
}

// 4. Copy essential metadata files from root into dist/
const filesToCopy = ["README.md", "LICENSE"];
for (const file of filesToCopy) {
  const srcPath = path.join(rootDir, file);
  if (fs.existsSync(srcPath)) {
    fs.copyFileSync(srcPath, path.join(distDir, file));
  }
}

// 5. Ensure CLI entrypoint in dist/cli/ is executable
const cliEntry = path.join(cliDir, "index.js");
if (fs.existsSync(cliEntry)) {
  fs.chmodSync(cliEntry, 0o755);
}

// 6. Prepare and rewrite package.json for dist/
const pkgPath = path.join(rootDir, "package.json");
const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"));

// Strip repo-only fields so consumers get a clean package manifest
delete pkg.scripts;
delete pkg.devDependencies;
delete pkg.files;

// Remove democorder-lib from published dependencies since it is bundled in ./lib/
if (pkg.dependencies && typeof pkg.dependencies === "object") {
  delete pkg.dependencies["democorder-lib"];
}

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
