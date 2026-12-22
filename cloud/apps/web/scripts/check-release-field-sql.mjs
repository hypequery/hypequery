#!/usr/bin/env node
/**
 * Read-only: which stored releases does the field SQL guard refuse?
 *
 * The guard (`src/lib/control-plane/field-sql-guard.ts`) runs at intake and on
 * activation only. A live release keeps being served whatever its field SQL,
 * a draft's latest release keeps being served on its staging URL, and a
 * stored release the stricter guard refuses can no longer be reactivated. Run
 * this against a database before releasing a guard change, and act on every
 * hit (redeploy the model without it, or accept that the release can't be
 * reactivated).
 *
 *   DATABASE_URL=… node --experimental-strip-types scripts/check-release-field-sql.mjs [--recent 10]
 *
 * It reads in one read-only transaction and changes nothing. It prints one
 * line per refused field (LIVE, DRAFT or stored), and an ERROR line for a
 * contract it couldn't check. Exit codes: 0 nothing refused; 1 something was
 * refused or couldn't be checked; 2 it couldn't run, or found no releases
 * (a wrong DATABASE_URL looks like that).
 */
import { pathToFileURL } from "node:url";
import pg from "pg";

const { fieldSqlIssues } = await import(
  new URL("../src/lib/control-plane/field-sql-guard.ts", import.meta.url).href
);

/** Each project's live release, its drafts' latest releases, and its most recent ones. */
export async function releasesToCheck(client, recent) {
  const { rows } = await client.query(
    `SELECT p.protocol_name AS project, r.identity AS release, r.created_at AS created,
            r.bundle_identity AS bundle,
            CASE WHEN a.revision IS NOT NULL THEN 'LIVE'
                 WHEN d.id IS NOT NULL THEN 'DRAFT'
                 ELSE 'stored' END AS state
       FROM (
         SELECT r.*, row_number() OVER (PARTITION BY r.project_id ORDER BY r.created_at DESC) AS n
           FROM deployment_release r
       ) r
       JOIN project p ON p.id = r.project_id
       LEFT JOIN deployment_activation a
         ON a.revision = p.current_revision AND a.release_identity = r.identity
       LEFT JOIN LATERAL (
         SELECT d.id FROM deployment_draft d
          WHERE d.project_id = r.project_id AND d.latest_release_identity = r.identity
            AND d.archived_at IS NULL
          LIMIT 1
       ) d ON true
      WHERE r.n <= $1 OR a.revision IS NOT NULL OR d.id IS NOT NULL
      ORDER BY p.protocol_name, r.created_at DESC`,
    [recent],
  );
  return rows;
}

/** One bundle's contract at a time, so a large database never loads them all. */
async function contractOf(client, bundle) {
  const { rows } = await client.query(
    "SELECT contract_json AS contract FROM deployment_bundle WHERE identity = $1",
    [bundle],
  );
  return rows[0]?.contract;
}

/**
 * Every refused field in the releases, and every release whose contract
 * couldn't be checked. A bundle shared by several releases is read once.
 */
export async function check(client, rows, issuesOf = fieldSqlIssues) {
  const hits = [];
  const errors = [];
  const issuesByBundle = new Map();
  for (const row of rows) {
    let issues = issuesByBundle.get(row.bundle);
    if (!issues) {
      try {
        issues = issuesOf(await contractOf(client, row.bundle));
      } catch (error) {
        errors.push({ ...row, message: error instanceof Error ? error.message : String(error) });
        continue;
      }
      issuesByBundle.set(row.bundle, issues);
    }
    for (const issue of issues) hits.push({ ...row, path: issue.path, message: issue.message });
  }
  return { hits, errors };
}

/** Names and messages come from customer data: no control characters reach the terminal. */
const printable = (value) => String(value).replace(/[\u0000-\u001f\u007f-\u009f]/g, "?");

function parseArgs(argv) {
  let recent = 10;
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === "--recent") {
      recent = Number(argv[i + 1]);
      i += 1;
      if (!Number.isSafeInteger(recent) || recent < 1)
        throw new Error("--recent takes a whole number.");
    } else {
      throw new Error(`Unknown argument ${printable(argv[i])}. Use: [--recent N]`);
    }
  }
  return { recent };
}

/** Runs the check; returns the exit code. */
export async function main(
  argv,
  {
    env = process.env,
    connect = (url) => new pg.Client({ connectionString: url }),
    out = console.log,
    err = console.error,
  } = {},
) {
  let recent;
  try {
    ({ recent } = parseArgs(argv));
  } catch (error) {
    err(error.message);
    return 2;
  }
  const url = env.DATABASE_URL?.trim();
  if (!url) {
    err("Set DATABASE_URL.");
    return 2;
  }
  const client = connect(url);
  try {
    // Inside the try, so a failed connection still ends the client.
    await client.connect();
    await client.query("BEGIN READ ONLY");
    const rows = await releasesToCheck(client, recent);
    if (rows.length === 0) {
      err("No releases found. Check DATABASE_URL points at the app database.");
      return 2;
    }
    const { hits, errors } = await check(client, rows);
    for (const hit of hits) {
      out(
        [
          hit.state,
          printable(hit.project),
          printable(hit.release).slice(0, 16),
          new Date(hit.created).toISOString().slice(0, 10),
          printable(`${hit.path}: ${hit.message}`),
        ].join("\t"),
      );
    }
    for (const error of errors) {
      out(
        [
          "ERROR",
          printable(error.project),
          printable(error.release).slice(0, 16),
          printable(error.message),
        ].join("\t"),
      );
    }
    const refused = new Set(hits.map((hit) => hit.release)).size;
    err(
      `${rows.length} releases checked; ${refused} refused; ${errors.length} couldn't be checked.`,
    );
    return hits.length || errors.length ? 1 : 0;
  } finally {
    await client.query("ROLLBACK").catch(() => undefined);
    await client.end();
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  // exitCode rather than exit(): exiting at once can cut off output piped to a file.
  main(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code;
    },
    (error) => {
      console.error(error instanceof Error ? error.message : error);
      process.exitCode = 2;
    },
  );
}
