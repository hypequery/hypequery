#!/usr/bin/env node
/**
 * Analysis evals. See README.md.
 *
 *   node evaluation/analysis/run.mjs --coverage [--as-of YYYY-MM-DD] [--output DIR]
 *   node evaluation/analysis/run.mjs --check-sql [--as-of YYYY-MM-DD]
 *   node evaluation/analysis/run.mjs --live     [--as-of YYYY-MM-DD] [--output DIR] [--only id,id]
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { CLASSES, QUESTIONS } from "./questions.mjs";
import { compareRows, dateContext, summarize, toMarkdown } from "./compare.mjs";
import { STAND_INS, forStandIns } from "./stand-ins.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const TRACKER = join(here, "../../plans/chat-redesign.md");

/**
 * Rows of our planning tracker whose status is `Merged`. The tracker is not
 * published, so this is null in the public repository: nothing is waiting there.
 */
export async function mergedRows(trackerPath = TRACKER) {
  let text;
  try {
    text = await readFile(trackerPath, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
  const merged = new Set();
  for (const line of text.split("\n")) {
    const cells = line.split("|").map((cell) => cell.trim());
    if (cells.length > 3 && /^[A-Z$]+-[A-Z0-9-]+$/.test(cells[1]) && /^Merged\b/.test(cells.at(-2)))
      merged.add(cells[1]);
  }
  return merged;
}

/** Coverage: which questions the rows merged so far should make answerable; all of them without a tracker. No network. */
export function coverage(questions, merged) {
  return questions.map((question) => {
    if (question.assistantOnly)
      return {
        id: question.id,
        class: question.class,
        outcome: "skipped",
        detail: "assistant layer",
      };
    const missing = merged ? (question.needs ?? []).filter((row) => !merged.has(row)) : [];
    return missing.length > 0
      ? {
          id: question.id,
          class: question.class,
          outcome: "unsupported",
          detail: `needs ${missing.join(", ")}`,
        }
      : { id: question.id, class: question.class, outcome: "ready" };
  });
}

function required(name) {
  const value = process.env[name];
  if (!value)
    throw new Error(
      `${name} is required for --live and --check-sql (see evaluation/analysis/README.md).`,
    );
  return value;
}

async function tablesFrom(value) {
  const text = value.trim().startsWith("{") ? value : await readFile(value, "utf8");
  const tables = JSON.parse(text);
  for (const name of ["events", "subscriptions", "invoices", "tenants", "users"])
    if (typeof tables[name] !== "string") throw new Error(`HQ_EVAL_TABLES needs "${name}".`);
  return tables;
}

async function oracle(sql, clickhouse) {
  const response = await fetch(clickhouse.url, {
    method: "POST",
    headers: {
      authorization: `Basic ${Buffer.from(`${clickhouse.user}:${clickhouse.password}`).toString("base64")}`,
      "content-type": "text/plain",
    },
    // No SETTINGS clause: a read-only user may not change settings. Use SELECT-only grants.
    body: `${sql} FORMAT JSON`,
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`oracle: ${text.slice(0, 300)}`);
  return JSON.parse(text).data;
}

async function gateway(question, body, live) {
  const response = await fetch(live.executeUrl.replace("{dataset}", question.dataset), {
    method: "POST",
    headers: {
      authorization: `Bearer ${live.apiKey}`,
      "content-type": "application/json",
    },
    body: JSON.stringify(body),
  });
  const payload = await response.json().catch(() => null);
  return { status: response.status, payload };
}

/** Runs every oracle over generated stand-in tables: does the SQL run at all? */
export async function checkSql(questions, ctx, clickhouse) {
  const results = [];
  for (const question of questions) {
    const base = { id: question.id, class: question.class };
    if (!question.sql) {
      results.push({
        ...base,
        outcome: "skipped",
        detail: question.assistantOnly ? "assistant layer" : "no oracle yet",
      });
      continue;
    }
    try {
      const rows = await oracle(forStandIns(question.sql(STAND_INS, ctx)), clickhouse);
      results.push({ ...base, outcome: "pass", detail: `${rows.length} rows on stand-ins` });
    } catch (error) {
      results.push({
        ...base,
        outcome: "error",
        detail: error instanceof Error ? error.message : String(error),
      });
    }
  }
  return results;
}

export async function runLive(questions, ctx, live) {
  const results = [];
  const today = dateContext().today;
  for (const question of questions) {
    const base = { id: question.id, class: question.class };
    if (question.assistantOnly) {
      results.push({ ...base, outcome: "skipped", detail: "assistant layer" });
      continue;
    }
    // Relative ranges resolve on the gateway's clock, so only a run as of today can match.
    if (question.clockRelative && ctx.today !== today) {
      results.push({ ...base, outcome: "skipped", detail: "relative dates run only as of today" });
      continue;
    }
    try {
      const { status, payload } = await gateway(question, question.request(ctx), live);
      if (status !== 200) {
        const code = payload?.error?.details?.code ?? payload?.error?.type ?? status;
        // A refusal is expected while a row it needs is open; otherwise it is a failure.
        results.push({
          ...base,
          outcome: question.needs?.length && status === 400 ? "unsupported" : "fail",
          detail: `${status} ${code}${question.needs?.length ? `; needs ${question.needs.join(", ")}` : ""}`,
        });
        continue;
      }
      if (!question.sql) {
        results.push({ ...base, outcome: "skipped", detail: "ran; no oracle yet" });
        continue;
      }
      const expected = await oracle(question.sql(live.tables, ctx), live.clickhouse);
      // An empty oracle proves nothing: a wrong table or an empty window would pass.
      if (expected.length === 0) {
        results.push({ ...base, outcome: "error", detail: "the oracle returned no rows" });
        continue;
      }
      const verdict = compareRows(expected, payload?.data ?? [], {
        keys: question.keys,
        columns: question.compare,
        tolerance: question.tolerance ?? 1e-9,
        zeroFilled: question.zeroFilled ?? false,
        nullEqualsZero: question.nullEqualsZero ?? [],
      });
      results.push({
        ...base,
        outcome: verdict.passed ? "pass" : "fail",
        detail: verdict.passed
          ? `${expected.length} rows`
          : `${verdict.total} differences, first: ${JSON.stringify(verdict.differences[0])}`,
      });
    } catch (error) {
      results.push({
        ...base,
        outcome: "error",
        detail: error instanceof Error ? error.message : String(error),
      });
    }
  }
  return results;
}

async function main() {
  const { values } = parseArgs({
    options: {
      coverage: { type: "boolean", default: false },
      live: { type: "boolean", default: false },
      "check-sql": { type: "boolean", default: false },
      "as-of": { type: "string" },
      output: { type: "string" },
      only: { type: "string" },
    },
  });
  const modes = ["coverage", "check-sql", "live"].filter((name) => values[name]);
  if (modes.length !== 1) throw new Error("Pass exactly one of --coverage, --check-sql or --live.");
  const ctx = dateContext(values["as-of"] ? new Date(`${values["as-of"]}T00:00:00Z`) : new Date());
  const only = values.only ? new Set(values.only.split(",")) : null;
  const questions = QUESTIONS.filter((question) => !only || only.has(question.id));
  const mode = modes[0];
  const clickhouse = () => ({
    url: required("HQ_EVAL_CLICKHOUSE_URL"),
    user: process.env.HQ_EVAL_CLICKHOUSE_USER ?? "default",
    password: process.env.HQ_EVAL_CLICKHOUSE_PASSWORD ?? "",
  });

  const results =
    mode === "coverage"
      ? coverage(questions, await mergedRows())
      : mode === "check-sql"
        ? await checkSql(questions, ctx, clickhouse())
        : await runLive(questions, ctx, {
            executeUrl: required("HQ_EVAL_EXECUTE_URL"),
            apiKey: required("HQ_EVAL_API_KEY"),
            tables: await tablesFrom(required("HQ_EVAL_TABLES")),
            clickhouse: clickhouse(),
          });

  const summary = summarize(results, CLASSES);
  const output = values.output ?? join(here, "results");
  await mkdir(output, { recursive: true });
  await writeFile(
    join(output, `${mode}.json`),
    `${JSON.stringify({ asOf: ctx.asOf, mode, summary, results }, null, 2)}\n`,
  );
  await writeFile(
    join(output, `${mode}.md`),
    toMarkdown(summary, results, { asOf: ctx.asOf, mode }),
  );
  process.stdout.write(toMarkdown(summary, results, { asOf: ctx.asOf, mode }));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.message : error}\n`);
    process.exit(1);
  });
}
