#!/usr/bin/env node
/**
 * Generates JSON Schema (Draft 2020-12) for `recording.json` directly from
 * `lib/types.ts` using the TypeScript Compiler API (zero external dependencies).
 *
 * Emits `dist/recording.schema.json`.
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, "..");
const typesPath = path.join(rootDir, "lib", "types.ts");
const outPath = path.join(rootDir, "dist", "recording.schema.json");

const program = ts.createProgram([typesPath], {
  target: ts.ScriptTarget.ES2023,
  module: ts.ModuleKind.NodeNext,
  moduleResolution: ts.ModuleResolutionKind.NodeNext,
  strict: true,
  noEmit: true,
});
const checker = program.getTypeChecker();
const sourceFile = program.getSourceFile(typesPath);

if (!sourceFile) {
  throw new Error(`Could not load ${typesPath}`);
}

const declarations = new Map();
for (const stmt of sourceFile.statements) {
  if (
    (ts.isInterfaceDeclaration(stmt) || ts.isTypeAliasDeclaration(stmt)) &&
    stmt.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)
  ) {
    declarations.set(stmt.name.text, stmt);
  }
}

function parseJsDoc(node) {
  const result = {};
  const docs = ts.getJSDocCommentsAndTags(node);
  const descParts = [];
  for (const doc of docs) {
    if (ts.isJSDoc(doc)) {
      if (typeof doc.comment === "string") {
        descParts.push(doc.comment.trim());
      } else if (Array.isArray(doc.comment)) {
        descParts.push(
          doc.comment
            .map((part) => (typeof part === "string" ? part : part.text ?? ""))
            .join("")
            .trim()
        );
      }
      if (doc.tags) {
        for (const tag of doc.tags) {
          const name = tag.tagName.text;
          const rawVal =
            typeof tag.comment === "string"
              ? tag.comment.trim()
              : Array.isArray(tag.comment)
                ? tag.comment.map((p) => p.text ?? "").join("").trim()
                : "";
          if (name === "default" && rawVal !== "") {
            try {
              result.default = JSON.parse(rawVal);
            } catch {
              result.default = rawVal;
            }
          } else if (name === "minimum" && rawVal !== "") {
            const n = Number(rawVal);
            if (Number.isFinite(n)) result.minimum = n;
          } else if (name === "maximum" && rawVal !== "") {
            const n = Number(rawVal);
            if (Number.isFinite(n)) result.maximum = n;
          } else if (name === "deprecated") {
            result.deprecated = true;
            if (rawVal && descParts.length === 0) {
              descParts.push(rawVal);
            }
          }
        }
      }
    }
  }
  const description = descParts.filter(Boolean).join("\n").trim();
  if (description) {
    result.description = description;
  }
  return result;
}

const defs = {};
const visitedDefs = new Set();

function ensureDef(name) {
  if (visitedDefs.has(name)) return;
  const decl = declarations.get(name);
  if (!decl) {
    throw new Error(`Unknown exported type "${name}" in lib/types.ts`);
  }
  visitedDefs.add(name);

  if (ts.isInterfaceDeclaration(decl)) {
    defs[name] = convertInterface(decl);
  } else if (ts.isTypeAliasDeclaration(decl)) {
    const doc = parseJsDoc(decl);
    const body = convertTypeNode(decl.type);
    defs[name] = { ...doc, ...body };
  }
}

function collectInterfaceProperties(ifaceDecl) {
  const properties = {};
  const required = [];

  if (ifaceDecl.heritageClauses) {
    for (const clause of ifaceDecl.heritageClauses) {
      if (clause.token !== ts.SyntaxKind.ExtendsKeyword) continue;
      for (const expr of clause.types) {
        const baseName = expr.expression.getText(sourceFile);
        const baseDecl = declarations.get(baseName);
        if (baseDecl && ts.isInterfaceDeclaration(baseDecl)) {
          const inherited = collectInterfaceProperties(baseDecl);
          Object.assign(properties, inherited.properties);
          for (const req of inherited.required) {
            if (!required.includes(req)) required.push(req);
          }
        }
      }
    }
  }

  for (const member of ifaceDecl.members) {
    if (!ts.isPropertySignature(member) || !member.type) continue;
    const propName = ts.isIdentifier(member.name) || ts.isStringLiteral(member.name)
      ? member.name.text
      : member.name.getText(sourceFile);
    const doc = parseJsDoc(member);
    const propSchema = convertTypeNode(member.type);
    properties[propName] = { ...propSchema, ...doc };
    if (!member.questionToken && !required.includes(propName)) {
      required.push(propName);
    }
  }

  return { properties, required };
}

function convertInterface(ifaceDecl) {
  const doc = parseJsDoc(ifaceDecl);
  const { properties, required } = collectInterfaceProperties(ifaceDecl);
  const schema = {
    ...doc,
    type: "object",
    properties,
  };
  if (required.length > 0) {
    schema.required = required;
  }
  return schema;
}

function convertLiteralNode(node) {
  const lit = node.literal;
  if (ts.isStringLiteral(lit)) return { const: lit.text };
  if (ts.isNumericLiteral(lit)) return { const: Number(lit.text) };
  if (lit.kind === ts.SyntaxKind.TrueKeyword) return { const: true };
  if (lit.kind === ts.SyntaxKind.FalseKeyword) return { const: false };
  if (lit.kind === ts.SyntaxKind.NullKeyword) return { type: "null" };
  return {};
}

function convertTypeNode(node) {
  if (ts.isParenthesizedTypeNode(node)) {
    return convertTypeNode(node.type);
  }

  if (node.kind === ts.SyntaxKind.StringKeyword) return { type: "string" };
  if (node.kind === ts.SyntaxKind.NumberKeyword) return { type: "number" };
  if (node.kind === ts.SyntaxKind.BooleanKeyword) return { type: "boolean" };

  if (ts.isLiteralTypeNode(node)) {
    return convertLiteralNode(node);
  }

  if (ts.isArrayTypeNode(node)) {
    return {
      type: "array",
      items: convertTypeNode(node.elementType),
    };
  }

  if (ts.isTupleTypeNode(node)) {
    const prefixItems = node.elements.map((el) => convertTypeNode(el));
    return {
      type: "array",
      prefixItems,
      minItems: prefixItems.length,
      maxItems: prefixItems.length,
    };
  }

  if (ts.isTypeLiteralNode(node)) {
    const properties = {};
    const required = [];
    for (const member of node.members) {
      if (!ts.isPropertySignature(member) || !member.type) continue;
      const propName = member.name.getText(sourceFile);
      const doc = parseJsDoc(member);
      properties[propName] = { ...convertTypeNode(member.type), ...doc };
      if (!member.questionToken) required.push(propName);
    }
    const obj = { type: "object", properties };
    if (required.length > 0) obj.required = required;
    return obj;
  }

  if (ts.isTypeReferenceNode(node)) {
    const refName = node.typeName.getText(sourceFile);
    if (declarations.has(refName)) {
      ensureDef(refName);
      return { $ref: `#/$defs/${refName}` };
    }
    // Fallback for built-in types
    const type = checker.getTypeAtLocation(node);
    const typeStr = checker.typeToString(type);
    if (typeStr === "string") return { type: "string" };
    if (typeStr === "number") return { type: "number" };
    if (typeStr === "boolean") return { type: "boolean" };
    return {};
  }

  if (ts.isUnionTypeNode(node)) {
    const branches = node.types.map((t) => convertTypeNode(t));

    // Collapse string literal unions into { type: "string", enum: [...] }
    if (branches.every((b) => typeof b.const === "string")) {
      return {
        type: "string",
        enum: branches.map((b) => b.const),
      };
    }

    // Collapse primitive type unions (e.g. string | number | boolean) into { type: [...] }
    if (branches.every((b) => typeof b.type === "string" && Object.keys(b).length === 1)) {
      return {
        type: branches.map((b) => b.type),
      };
    }

    return { anyOf: branches };
  }

  return {};
}

// Expand RecordingStep into a clean flat oneOf of individual *Step definitions
function buildRecordingStepDef() {
  const stepDecl = declarations.get("RecordingStep");
  if (!stepDecl || !ts.isTypeAliasDeclaration(stepDecl) || !ts.isUnionTypeNode(stepDecl.type)) {
    throw new Error("Expected RecordingStep union type in lib/types.ts");
  }

  const stepRefs = [];
  function collectStepRefs(unionNode) {
    for (const member of unionNode.types) {
      if (!ts.isTypeReferenceNode(member)) continue;
      const name = member.typeName.getText(sourceFile);
      const decl = declarations.get(name);
      if (decl && ts.isTypeAliasDeclaration(decl) && ts.isUnionTypeNode(decl.type)) {
        collectStepRefs(decl.type);
      } else {
        ensureDef(name);
        stepRefs.push({ $ref: `#/$defs/${name}` });
      }
    }
  }

  collectStepRefs(stepDecl.type);
  defs.RecordingStep = {
    description: "A single timeline step in a recording.json script.",
    oneOf: stepRefs,
  };
  visitedDefs.add("RecordingStep");
}

buildRecordingStepDef();

const rootDecl = declarations.get("RecordingConfig");
if (!rootDecl || !ts.isInterfaceDeclaration(rootDecl)) {
  throw new Error("Expected exported RecordingConfig interface in lib/types.ts");
}

const rootBody = convertInterface(rootDecl);

// Sort $defs keys alphabetically for stable diffs
const sortedDefs = {};
for (const key of Object.keys(defs).sort()) {
  sortedDefs[key] = defs[key];
}

const schema = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  $id: "https://democorder.app/schema/recording.schema.json",
  title: "The Democorder recording.json",
  ...rootBody,
  $defs: sortedDefs,
};

fs.mkdirSync(path.dirname(outPath), { recursive: true });
fs.writeFileSync(outPath, JSON.stringify(schema, null, 2) + "\n", "utf8");
console.log(`Generated ${path.relative(rootDir, outPath)} (${Object.keys(sortedDefs).length} definitions).`);
