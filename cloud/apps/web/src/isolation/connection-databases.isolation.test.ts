import { sql } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { db } from "@/db";
import {
  getClickHouseConnection,
  saveClickHouseConnection,
} from "@/lib/clickhouse/connection-store";
import { sourceDatabaseWarnings } from "@/lib/control-plane/source-databases";
import { createAesGcmSecretCipher } from "@/lib/secrets/cipher";
import { purgeIsolationRows, seedOrganisation, type SeededOrganisation } from "./fixtures";

/**
 * Decision 0018: a connection's `databases` list names an organisation's
 * ClickHouse databases. It is read and copied only within the organisation
 * that owns the connection, and code intake's warning reads only the
 * deploying organisation's list.
 */

const cipher = createAesGcmSecretCipher({ "1": Buffer.alloc(32, 7).toString("base64") }, 1);
const connection = (database: string, databases: string[]) => ({
  host: "https://clickhouse.example",
  database,
  databases,
  username: "reader",
  password: "fixture-password",
});

let acme: SeededOrganisation;
let globex: SeededOrganisation;

async function cleanup() {
  await db.execute(
    sql`DELETE FROM clickhouse_connection c USING encrypted_secret s WHERE c.credentials_secret_id = s.id AND s.organization_id LIKE 'iso-org-%'`,
  );
  await purgeIsolationRows();
}

beforeEach(async () => {
  await cleanup();
  acme = await seedOrganisation("databases-acme");
  globex = await seedOrganisation("databases-globex");
  await saveClickHouseConnection(
    acme.organizationId,
    acme.production.id,
    connection("a_analytics", ["a_analytics", "a_crm"]),
    cipher,
  );
  await saveClickHouseConnection(
    globex.organizationId,
    globex.production.id,
    connection("b_analytics", ["b_analytics", "b_crm"]),
    cipher,
  );
});
afterAll(cleanup);

describe("connection databases across organisations", () => {
  it("reads a connection's databases only through its own organisation", async () => {
    expect(
      (await getClickHouseConnection(acme.organizationId, acme.production.id))?.databases,
    ).toEqual(["a_analytics", "a_crm"]);
    expect(await getClickHouseConnection(globex.organizationId, acme.production.id)).toBeNull();
    expect(await getClickHouseConnection(acme.organizationId, globex.production.id)).toBeNull();
  });

  it("never shows one project's databases through a sibling or another organisation's project", async () => {
    // One connection per project: a sibling project has none until it saves its own.
    expect(await getClickHouseConnection(acme.organizationId, acme.staging.id)).toBeNull();
    expect(await getClickHouseConnection(acme.organizationId, acme.other.id)).toBeNull();
    expect(await getClickHouseConnection(globex.organizationId, globex.staging.id)).toBeNull();

    await saveClickHouseConnection(
      acme.organizationId,
      acme.staging.id,
      connection("a_staging", ["a_staging"]),
      cipher,
    );
    expect(
      (await getClickHouseConnection(acme.organizationId, acme.staging.id))?.databases,
    ).toEqual(["a_staging"]);
    expect(
      (await getClickHouseConnection(acme.organizationId, acme.production.id))?.databases,
    ).toEqual(["a_analytics", "a_crm"]);
    expect(await getClickHouseConnection(globex.organizationId, acme.staging.id)).toBeNull();
  });

  it("warns at intake from the deploying organisation's list, never another's", async () => {
    const datasets = [
      { name: "accounts", source: "a_crm.accounts" },
      { name: "rivals", source: "b_crm.accounts" },
    ];
    // What intake reads for acme's deploy: acme's own connection.
    const own = await getClickHouseConnection(acme.organizationId, acme.production.id);
    const warnings = sourceDatabaseWarnings(datasets, own);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("Dataset rivals reads b_crm.accounts");
    expect(warnings[0]).toContain("lists only a_analytics and a_crm");
    // Acme can't learn globex's list by deploying against globex's project.
    expect(
      sourceDatabaseWarnings(
        datasets,
        await getClickHouseConnection(acme.organizationId, globex.production.id),
      ),
    ).toEqual([]);
  });
});
