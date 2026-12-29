import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

/**
 * Launch gate: no production web bundle contains the semantic
 * ClickHouse execution path.
 *
 * Semantic execution belongs to `apps/executor`. This check runs
 * after `next build` and fails if the web output — browser chunks, server
 * chunks, or the files Next traces for its server functions — contains the
 * ClickHouse client, the hypequery query builder or planner, the portable
 * semantic executor, or executor-service code.
 *
 * Markers are strings that survive minification (header names, error class
 * names, error codes, span names, and method names used by property access). The
 * accompanying test proves each one still occurs in the package it stands
 * for, so a dependency upgrade cannot silently turn this check into a no-op.
 */

export const FORBIDDEN_MARKERS = Object.freeze([
  { surface: "ClickHouse client", marker: "clickhouse-js" },
  { surface: "ClickHouse client", marker: "X-ClickHouse-User" },
  { surface: "ClickHouse client", marker: "X-ClickHouse-Key" },
  { surface: "ClickHouse client", marker: "X-ClickHouse-Summary" },
  { surface: "query builder or planner", marker: "toSQLWithPlaceholders" },
  { surface: "query builder or planner", marker: "leftAnyJoin" },
  { surface: "portable semantic executor", marker: "PortableExecutionUnsupportedError" },
  { surface: "portable semantic executor", marker: "PortableExecutionBudgetError" },
  { surface: "portable semantic executor", marker: "HQ_SEMANTIC_TENANT_UNENFORCEABLE" },
  // The executor's own span names. Its failure codes (HQ_EXEC_*) are not
  // markers: they are public, returned to callers, and the Logs page and
  // dashboard tiles explain them in the browser.
  { surface: "executor service", marker: "executor.resolve_target" },
  { surface: "executor service", marker: "executor.semantic_query" },
]);

/**
 * Packages a server function must never trace. Matched on the package's own
 * `node_modules/<name>/` path, which pnpm and hoisted layouts both have, not on
 * a store folder name: `@hypequery+datasets@x_@hypequery+clickhouse@y` names
 * only a peer, and its files are not the query builder.
 */
export const FORBIDDEN_TRACED_PACKAGES = Object.freeze([
  { surface: "ClickHouse client", pattern: /node_modules\/@clickhouse\/client\// },
  { surface: "query builder or planner", pattern: /node_modules\/@hypequery\/clickhouse\// },
  {
    surface: "executor service",
    pattern: /node_modules\/@hypequery-cloud\/executor\/|apps\/executor\//,
  },
]);

const MIN_SERVER_FILES = 10;
const MIN_STATIC_FILES = 10;
const MIN_TRACES = 5;

async function filesUnder(root, predicate) {
  const found = [];
  let entries;
  try {
    entries = await readdir(root, { withFileTypes: true, recursive: true });
  } catch (error) {
    if (error?.code === "ENOENT") return found;
    throw error;
  }
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const file = path.join(entry.parentPath ?? entry.path, entry.name);
    if (predicate(file)) found.push(file);
  }
  return found;
}

const isScript = (file) => /\.(c|m)?js$/.test(file);

/**
 * Scans a Next build directory. Returns findings (relative file and surface,
 * never file contents) plus how much was scanned, so an empty or partial
 * build cannot pass by having nothing to look at.
 */
export async function scanWebBuild(buildDir) {
  const serverFiles = await filesUnder(path.join(buildDir, "server"), isScript);
  const staticFiles = await filesUnder(path.join(buildDir, "static"), isScript);
  const traces = await filesUnder(buildDir, (file) => file.endsWith(".nft.json"));

  const findings = [];
  for (const file of [...serverFiles, ...staticFiles]) {
    const source = await readFile(file, "utf8");
    for (const { surface, marker } of FORBIDDEN_MARKERS) {
      if (source.includes(marker)) {
        findings.push({ file: path.relative(buildDir, file), surface, evidence: marker });
      }
    }
  }
  for (const file of traces) {
    const { files = [] } = JSON.parse(await readFile(file, "utf8"));
    for (const { surface, pattern } of FORBIDDEN_TRACED_PACKAGES) {
      const hit = files.find((traced) => pattern.test(traced));
      if (hit) {
        findings.push({ file: path.relative(buildDir, file), surface, evidence: `traces ${hit}` });
      }
    }
  }

  const problems = [];
  if (serverFiles.length < MIN_SERVER_FILES) problems.push("too few server files scanned");
  if (staticFiles.length < MIN_STATIC_FILES) problems.push("too few browser files scanned");
  if (traces.length < MIN_TRACES) problems.push("too few server traces scanned");

  return Object.freeze({
    passed: findings.length === 0 && problems.length === 0,
    scanned: {
      serverFiles: serverFiles.length,
      staticFiles: staticFiles.length,
      traces: traces.length,
    },
    problems,
    findings,
  });
}

async function main() {
  const buildDir = process.argv[2] ?? fileURLToPath(new URL("../.next", import.meta.url));
  const result = await scanWebBuild(buildDir);
  console.log(JSON.stringify({ event: "web_bundle_check_complete", ...result }, null, 2));
  if (!result.passed) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
