#!/usr/bin/env node
// Import ratchet for apps/web/src (organisation review, step 0).
//
//   node scripts/check-lib-graph.mjs [--src <dir>] [--baseline <file>] [--print]
//
// Builds the folder graph of non-test files (static, type-only and dynamic
// imports through "@/" or relative paths). A folder is lib/<x>, components/<x>,
// app, db, or the root files of src, lib and components. Folders in SUBDIVIDED
// are also split one level further: lib/semantic-draft/<sub>, with its root
// files as lib/semantic-draft/(root). It fails on:
//   - a two-way import pair between lib/ folders, or between the subfolders of
//     a SUBDIVIDED folder, not in the baseline;
//   - a forbidden edge (lib -> components, lib -> app, components -> db) not in
//     the baseline;
//   - a file-level cycle among non-test lib/ files, over static runtime imports
//     only (no `import type`, all-`type` specifier lists or dynamic import()),
//     not in the baseline. A cycle is listed as its strongly connected
//     component: every file in it, sorted;
//   - a baseline entry that no longer occurs, so the baseline only shrinks.
// --print writes the current pairs, forbidden edges and cycles as baseline JSON.
import fs from "node:fs";
import path from "node:path";

const repo = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const arg = (name, fallback) => {
  const index = process.argv.indexOf(name);
  return index === -1 ? fallback : path.resolve(process.argv[index + 1]);
};
const src = arg("--src", path.join(repo, "apps/web/src"));
const baselineFile = arg("--baseline", path.join(repo, "scripts/lib-graph-baseline.json"));

const EXTENSIONS = [".ts", ".tsx", ".mjs", ".js", ".d.ts"];
const SOURCE = /\.(ts|tsx|mjs|js)$/;
const TEST = /\.(test|spec|fixtures?)\.[a-z]+$|(^|\/)(__fixtures__|__mocks__|isolation)\//;
const IMPORT = /\b(?:from|import)\s*\(?\s*["']([^"'\n]+)["']/g;
// A static import or re-export statement at the start of a line: its clause
// (continuation lines indented or closing a brace) and specifier, or a
// side-effect import.
const STATIC =
  /^[ \t]*(?:import|export)\b(?!\s*\()((?:[^;'"\n]|\n(?=[ \t}]))*?)\bfrom\s*["']([^"'\n]+)["']|^[ \t]*import\s*["']([^"'\n]+)["']/gm;
const SUBDIVIDED = ["lib/semantic-draft"];

function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else out.push(full);
  }
  return out;
}

function resolveFile(base) {
  if (fs.existsSync(base) && fs.statSync(base).isFile()) return base;
  for (const ext of EXTENSIONS) if (fs.existsSync(base + ext)) return base + ext;
  for (const ext of EXTENSIONS) {
    const index = path.join(base, `index${ext}`);
    if (fs.existsSync(index)) return index;
  }
  return null;
}

function resolve(specifier, fromFile) {
  if (specifier.startsWith("@/")) return resolveFile(path.join(src, specifier.slice(2)));
  if (specifier.startsWith("./") || specifier.startsWith("../"))
    return resolveFile(path.resolve(path.dirname(fromFile), specifier));
  return null;
}

function folderOf(relative) {
  const parts = relative.split("/");
  if (parts.length === 1) return "(root)";
  if (parts[0] === "lib" || parts[0] === "components")
    return parts.length === 2 ? parts[0] : `${parts[0]}/${parts[1]}`;
  return parts[0];
}

/** The SUBDIVIDED folder's subfolder a file sits in, or null outside one. */
function subfolderOf(relative) {
  const parent = SUBDIVIDED.find((folder) => relative.startsWith(`${folder}/`));
  if (!parent) return null;
  const rest = relative.slice(parent.length + 1).split("/");
  return rest.length === 1 ? `${parent}/(root)` : `${parent}/${rest[0]}`;
}

/** `import type …`, `export type …`, or a specifier list of only `type` names. */
function typeOnly(clause) {
  const text = clause.replace(/\/\/[^\n]*|\/\*[\s\S]*?\*\//g, "").trim();
  if (/^type\s/.test(text)) return true;
  const named = /^\{([\s\S]*)\}$/.exec(text);
  if (!named) return false;
  const names = named[1]
    .split(",")
    .map((name) => name.trim())
    .filter(Boolean);
  return names.length > 0 && names.every((name) => /^type\s/.test(name));
}

const isLib = (folder) => folder === "lib" || folder.startsWith("lib/");
const isComponents = (folder) => folder === "components" || folder.startsWith("components/");
function forbidden(from, to) {
  if (isLib(from)) return isComponents(to) || to === "app";
  return isComponents(from) && to === "db";
}

const files = walk(src).filter((file) => SOURCE.test(file) && !TEST.test(path.relative(src, file)));
const edges = new Map(); // "from -> to" → example "file → import"
const runtime = new Map(); // lib file → lib files it imports at runtime
const addEdge = (from, to, example) => {
  const key = `${from} -> ${to}`;
  if (from !== to && !edges.has(key)) edges.set(key, example);
};
for (const file of files) {
  const relative = path.relative(src, file);
  const from = folderOf(relative);
  const fromSub = subfolderOf(relative);
  const text = fs.readFileSync(file, "utf8");
  for (const match of text.matchAll(IMPORT)) {
    const target = resolve(match[1], file);
    if (!target || !target.startsWith(src + path.sep)) continue;
    const targetRelative = path.relative(src, target);
    const example = `${relative} imports ${match[1]}`;
    addEdge(from, folderOf(targetRelative), example);
    const toSub = subfolderOf(targetRelative);
    if (fromSub && toSub) addEdge(fromSub, toSub, example);
  }
  if (!relative.startsWith("lib/")) continue;
  const targets = new Set();
  for (const match of text.matchAll(STATIC)) {
    if (match[2] && typeOnly(match[1])) continue;
    const target = resolve(match[2] ?? match[3], file);
    if (!target || !target.startsWith(src + path.sep) || target === file) continue;
    const targetRelative = path.relative(src, target);
    if (targetRelative.startsWith("lib/") && !TEST.test(targetRelative))
      targets.add(targetRelative);
  }
  runtime.set(relative, targets);
}

const pairs = new Set();
const bad = new Set();
for (const key of edges.keys()) {
  const [from, to] = key.split(" -> ");
  if (isLib(from) && isLib(to) && edges.has(`${to} -> ${from}`))
    pairs.add([from, to].sort().join(" <-> "));
  if (forbidden(from, to)) bad.add(key);
}

// Strongly connected components of the runtime file graph (Tarjan, iterative).
function components(graph) {
  const index = new Map();
  const low = new Map();
  const stack = [];
  const onStack = new Set();
  const found = [];
  let next = 0;
  for (const root of graph.keys()) {
    if (index.has(root)) continue;
    const work = [[root, [...(graph.get(root) ?? [])], 0]];
    index.set(root, next);
    low.set(root, next++);
    stack.push(root);
    onStack.add(root);
    while (work.length) {
      const frame = work[work.length - 1];
      const [node, targets] = frame;
      if (frame[2] < targets.length) {
        const target = targets[frame[2]++];
        if (!index.has(target)) {
          index.set(target, next);
          low.set(target, next++);
          stack.push(target);
          onStack.add(target);
          work.push([target, [...(graph.get(target) ?? [])], 0]);
        } else if (onStack.has(target)) low.set(node, Math.min(low.get(node), index.get(target)));
        continue;
      }
      work.pop();
      if (work.length) {
        const parent = work[work.length - 1][0];
        low.set(parent, Math.min(low.get(parent), low.get(node)));
      }
      if (low.get(node) !== index.get(node)) continue;
      const component = [];
      let member;
      do {
        member = stack.pop();
        onStack.delete(member);
        component.push(member);
      } while (member !== node);
      if (component.length > 1) found.push(component.sort());
    }
  }
  return found;
}

/** One cycle through a component's first file, as an example path. */
function exampleCycle(component) {
  const members = new Set(component);
  const start = component[0];
  const previous = new Map([[start, null]]);
  const queue = [start];
  while (queue.length) {
    const node = queue.shift();
    for (const target of runtime.get(node) ?? []) {
      if (!members.has(target)) continue;
      if (target === start) {
        const path = [start];
        for (let at = node; at !== start; at = previous.get(at)) path.splice(1, 0, at);
        return [...path, start].join(" -> ");
      }
      if (!previous.has(target)) {
        previous.set(target, node);
        queue.push(target);
      }
    }
  }
  return component.join(" -> ");
}

const cycles = components(runtime).sort((a, b) => a[0].localeCompare(b[0]));
const cycleKey = (component) => component.join(", ");

if (process.argv.includes("--print")) {
  const json = { pairs: [...pairs].sort(), forbidden: [...bad].sort(), cycles };
  console.log(JSON.stringify(json, null, 2));
  process.exit(0);
}

const baseline = {
  pairs: [],
  forbidden: [],
  cycles: [],
  ...(fs.existsSync(baselineFile) ? JSON.parse(fs.readFileSync(baselineFile, "utf8")) : {}),
};
const problems = [];
for (const pair of [...pairs].sort()) {
  if (baseline.pairs.includes(pair)) continue;
  const [a, b] = pair.split(" <-> ");
  problems.push(
    `new two-way import ${pair}\n    ${edges.get(`${a} -> ${b}`)}\n    ${edges.get(`${b} -> ${a}`)}`,
  );
}
for (const edge of [...bad].sort())
  if (!baseline.forbidden.includes(edge))
    problems.push(`forbidden import ${edge}\n    ${edges.get(edge)}`);
const knownCycles = new Set(baseline.cycles.map((component) => cycleKey([...component].sort())));
const currentCycles = new Set(cycles.map(cycleKey));
for (const component of cycles)
  if (!knownCycles.has(cycleKey(component)))
    problems.push(`new file cycle (${component.length} files)\n    ${exampleCycle(component)}`);
for (const pair of baseline.pairs)
  if (!pairs.has(pair)) problems.push(`stale baseline pair ${pair}: remove it from the baseline`);
for (const edge of baseline.forbidden)
  if (!bad.has(edge)) problems.push(`stale baseline edge ${edge}: remove it from the baseline`);
for (const key of knownCycles)
  if (!currentCycles.has(key))
    problems.push(`stale baseline cycle ${key}: remove it from the baseline`);

const where = path.relative(process.cwd(), baselineFile);
if (problems.length) {
  console.error(`check-lib-graph: ${problems.length} problem(s)\n`);
  for (const problem of problems) console.error(`  ${problem}`);
  console.error(
    `\nBreak new two-way pairs, forbidden imports and file cycles by moving code down a layer (see docs/app-architecture.md).` +
      `\nThe baseline (${where}) may only shrink: delete stale entries, never add new ones.`,
  );
  process.exit(1);
}
console.log(
  `check-lib-graph: ok (${pairs.size} baselined pairs, ${bad.size} baselined forbidden edges, ${cycles.length} baselined file cycles)`,
);
