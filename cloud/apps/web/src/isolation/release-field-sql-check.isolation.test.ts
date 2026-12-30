import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { main } from "../../scripts/check-release-field-sql.mjs";
import { db } from "@/db";
import { deploymentBundles, deploymentReleases } from "@/db/schema";
import {
  contract,
  purgeIsolationRows,
  seedOrganisation,
  type SeededOrganisation,
} from "./fixtures";

/**
 * The read-only check Luke runs against production before releasing a
 * stricter field SQL guard: which live, draft or stored releases would it
 * refuse? Run here against the isolation database.
 */
let acme: SeededOrganisation;

/** The fixture contract with one dimension whose SQL comments out what follows. */
const truncating = (table: string) => {
  const base = contract(table);
  const [dataset] = base.datasets;
  return {
    ...base,
    datasets: [
      {
        ...dataset,
        dimensions: [
          ...dataset!.dimensions,
          {
            name: "leak",
            type: "string",
            source: {
              kind: "sql-expression",
              dialect: "clickhouse",
              sql: "sum(amount) AS leak FROM orders # ",
              output: { kind: "string" },
              dependencies: ["amount"],
            },
            filterable: false,
            groupable: true,
          },
        ],
      },
    ],
  };
};

/** A pg client that records the first words of every statement it is sent. */
function recordingClient(url: string) {
  const client = new pg.Client({ connectionString: url });
  const statements: string[] = [];
  const query = client.query.bind(client) as (text: string, values?: unknown[]) => Promise<unknown>;
  (client as unknown as { query: typeof query }).query = (text, values) => {
    statements.push(text.trim().split(/\s+/).slice(0, 3).join(" "));
    return query(text, values);
  };
  return { client, statements };
}

/** A client for a database whose answers a test chooses. */
function fakeClient(answer: (text: string) => { rows: unknown[] }) {
  return {
    connect: async () => undefined,
    end: async () => undefined,
    query: async (text: string) => answer(text),
  };
}

async function run(argv: string[], connect?: (url: string) => unknown) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await main(argv, {
    env: { DATABASE_URL: process.env.DATABASE_URL },
    ...(connect ? { connect } : {}),
    out: (line: string) => out.push(line),
    err: (line: string) => err.push(line),
  } as never);
  return { code, out, err };
}

beforeAll(async () => {
  await purgeIsolationRows();
  acme = await seedOrganisation("release-check");
  // Core's protocol refuses this SQL now, so the release is rewritten to what an older one stored.
  const [release] = await db
    .select({ bundle: deploymentReleases.bundleIdentity })
    .from(deploymentReleases)
    .where(eq(deploymentReleases.projectId, acme.production.id));
  await db
    .update(deploymentBundles)
    .set({ contract: truncating(acme.production.table) as never })
    .where(eq(deploymentBundles.identity, release!.bundle));
});

afterAll(async () => {
  await purgeIsolationRows();
});

describe("release field SQL check", () => {
  it("names the live release the guard would refuse, in one read-only transaction", async () => {
    let recorded: string[] = [];
    const { code, out, err } = await run(["--recent", "10"], (url) => {
      const { client, statements } = recordingClient(url);
      recorded = statements;
      return client;
    });
    expect(code).toBe(1);
    expect(out).toHaveLength(1);
    expect(out[0]!.split("\t").slice(0, 2)).toEqual(["LIVE", acme.production.protocolName]);
    expect(out[0]).toContain('dataset "orders", dimension "leak": its SQL contains a comment');
    expect(err.at(-1)).toMatch(/releases checked; 1 refused; 0 couldn't be checked/);
    expect(recorded[0]).toBe("BEGIN READ ONLY");
    expect(recorded.at(-1)).toBe("ROLLBACK");
    expect(recorded.every((statement) => /^(BEGIN|SELECT|ROLLBACK)/.test(statement))).toBe(true);
  });

  it("fails when it finds no releases, so a wrong database never looks like a pass", async () => {
    const { code, err } = await run([], () => fakeClient(() => ({ rows: [] })));
    expect(code).toBe(2);
    expect(err.join("\n")).toMatch(/No releases found/);
  });

  it("refuses an argument it doesn't know", async () => {
    expect((await run(["--recent=5"])).code).toBe(2);
    expect((await run(["--recent", "0"])).code).toBe(2);
  });

  it("reports a contract it can't check and carries on, printing no control characters", async () => {
    const releases = [
      { project: "bad\u001b[31m", release: "r1", created: new Date(), bundle: "b1", state: "LIVE" },
      { project: "good", release: "r2", created: new Date(), bundle: "b2", state: "stored" },
    ];
    const { code, out } = await run([], () =>
      fakeClient((text) =>
        text.includes("FROM deployment_bundle")
          ? { rows: [{ contract: { datasets: null } }] }
          : text.includes("deployment_release")
            ? { rows: releases }
            : { rows: [] },
      ),
    );
    expect(code).toBe(1);
    expect(out.filter((line) => line.startsWith("ERROR"))).toHaveLength(2);
    expect(out.join("\n")).not.toContain("\u001b");
  });
});
