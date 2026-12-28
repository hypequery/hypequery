#!/usr/bin/env node
/**
 * No dashboard action without its registry operation (decision 0019 §7).
 *
 * Every route method under apps/web/src/app/{api,v1,mcp}, every Better Auth
 * organization call from the browser and every page must appear in apps/web/src/lib/operations/parity.json as one of:
 *
 * - `operation`: the registry operation that covers it, which must exist in
 *   specs/cloud-api/operations-v1.json;
 * - `exempt`: why no agent needs it (a reason, never empty);
 * - `pending`: the tracker row that will add it.
 *
 * A page is listed under the main thing it reads on the server, or is exempt
 * when it reads nothing an agent needs.
 *
 * A new route or page with no entry, an entry for one that's gone, or an entry
 * naming an operation that doesn't exist fails `pnpm lint`.
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const repo = join(dirname(fileURLToPath(import.meta.url)), "..");
const web = join(repo, "apps/web/src");
const parity = JSON.parse(readFileSync(join(web, "lib/operations/parity.json"), "utf8"));
const spec = JSON.parse(readFileSync(join(repo, "../specs/cloud-api/operations-v1.json"), "utf8"));
const operations = new Set(spec.operations.map((operation) => operation.name));
const VERB = "GET|POST|PUT|PATCH|DELETE|OPTIONS|HEAD";
// `export async function GET`, `export const GET`, `export { handler as GET }`,
// `export { GET }` and `export const { GET, POST } = …` all mount a method.
const METHOD = new RegExp(`export (?:async function|function|const) (${VERB})\\b`, "g");
const EXPORT_LIST = /export (?:const )?\{([^}]*)\}/g;
const PAGE_FILE = /\/page\.(?:ts|tsx|js|jsx)$/;
const ROUTE_FILE = /\/route\.(?:ts|tsx|js|mjs)$/;

function routeMethods(source) {
  const methods = new Set([...source.matchAll(METHOD)].map((match) => match[1]));
  for (const [, list] of source.matchAll(EXPORT_LIST)) {
    for (const name of list.split(",")) {
      const exported = name
        .trim()
        .split(/\s+as\s+/)
        .pop()
        ?.trim();
      if (exported && new RegExp(`^(?:${VERB})$`).test(exported)) methods.add(exported);
    }
  }
  return methods;
}
const CLIENT_CALL = /authClient\.organization\.[A-Za-z]+/g;

function walk(directory, visit) {
  for (const entry of readdirSync(directory)) {
    const path = join(directory, entry);
    if (statSync(path).isDirectory()) walk(path, visit);
    else visit(path);
  }
}

// Every route handler anywhere under app/, not only api/: a new handler in a
// route group or beside a page must be mapped too.
const found = new Set();
const unreadable = [];
const pages = new Set();
walk(join(web, "app"), (path) => {
  if (PAGE_FILE.test(path)) pages.add(relative(web, path));
  if (!ROUTE_FILE.test(path)) return;
  const route = `/${relative(join(web, "app"), dirname(path))}`;
  const methods = routeMethods(readFileSync(path, "utf8"));
  if (methods.size === 0) unreadable.push(route);
  for (const method of methods) found.add(`${method} ${route}`);
});

const clientCalls = new Set();
for (const top of ["components", "app"]) {
  walk(join(web, top), (path) => {
    if (!/\.(tsx?|jsx?)$/.test(path) || /\.test\./.test(path)) return;
    for (const match of readFileSync(path, "utf8").matchAll(CLIENT_CALL)) clientCalls.add(match[0]);
  });
}

const errors = unreadable.map(
  (route) =>
    `route ${route} exports no method this check can read: export GET/POST/… by name, so it can be mapped.`,
);
const counts = { operation: 0, exempt: 0, pending: 0 };

function check(kind, key, entry) {
  const kinds = ["operation", "exempt", "pending"].filter(
    (name) => typeof entry?.[name] === "string",
  );
  if (kinds.length !== 1 || !entry[kinds[0]].trim()) {
    errors.push(
      `${kind} ${key}: give exactly one of operation, exempt (with a reason) or pending (a row).`,
    );
    return;
  }
  counts[kinds[0]] += 1;
  if (kinds[0] === "operation" && !operations.has(entry.operation)) {
    errors.push(`${kind} ${key}: operation "${entry.operation}" isn't in operations-v1.json.`);
  }
}

for (const key of found) {
  if (!(key in parity.routes)) {
    errors.push(
      `route ${key} has no entry in parity.json: map it to an operation, an exemption with a reason, or a pending row.`,
    );
  }
}
for (const [key, entry] of Object.entries(parity.routes)) {
  if (!found.has(key)) errors.push(`route ${key} is in parity.json but no longer exists.`);
  else check("route", key, entry);
}
for (const call of clientCalls) {
  if (!(call in parity.clientCalls))
    errors.push(`client call ${call} has no entry in parity.json.`);
}
for (const [call, entry] of Object.entries(parity.clientCalls)) {
  if (!clientCalls.has(call))
    errors.push(`client call ${call} is in parity.json but no longer used.`);
  else check("client call", call, entry);
}
for (const page of pages) {
  if (!(page in parity.pages)) {
    errors.push(
      `page ${page} has no entry in parity.json: map it to the operation that reads the same data, or an exemption with a reason.`,
    );
  }
}
for (const [page, entry] of Object.entries(parity.pages)) {
  if (!pages.has(page)) errors.push(`page ${page} is in parity.json but doesn't exist.`);
  else check("page", page, entry);
}

if (errors.length) {
  console.error(`Operation parity failed:\n- ${errors.join("\n- ")}`);
  process.exit(1);
}
console.log(
  `Operation parity: ${counts.operation} covered by operations, ${counts.exempt} exempt, ${counts.pending} pending.`,
);
