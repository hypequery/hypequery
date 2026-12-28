#!/usr/bin/env node
/**
 * Local development stack for hosted CSV uploads (decision 0023).
 *
 *   pnpm upload-store:up    start ClickHouse + S3, create the bucket and its
 *                           CORS rule, seed the `upload_store` row `local`
 *   pnpm upload-store:down  stop the stack (data volumes are kept)
 *
 * Run through `node --env-file=apps/web/.env` (the root scripts do) so the
 * seed reaches the local Postgres in DATABASE_URL. The URL is never printed.
 * See docs/csv-uploads-local-dev.md.
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const compose = join(root, "infra/upload-store/local/docker-compose.yml");
// The executor already depends on both clients.
const require = createRequire(join(root, "apps/executor/package.json"));

const LOCAL = Object.freeze({
  storeId: "local",
  clickhouseUrl: "http://localhost:18123",
  clickhouseUser: "hq_ingest",
  clickhousePassword: "local-ingest-admin",
  s3Endpoint: "http://localhost:19000",
  bucket: "hq-uploads-local",
  region: "us-east-1",
  accessKeyId: "hqlocaladmin",
  secretAccessKey: "hqlocaladmin-secret",
  appOrigin: process.env.UPLOAD_LOCAL_APP_ORIGIN ?? "http://localhost:3000",
  maxBytes: 10 * 1024 ** 3,
});

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(name, check, seconds = 60) {
  for (let i = 0; i < seconds * 2; i += 1) {
    try {
      if (await check()) return;
    } catch {
      // not up yet
    }
    await sleep(500);
  }
  throw new Error(`${name} did not become healthy in ${seconds}s.`);
}

async function up() {
  execFileSync("docker", ["compose", "-f", compose, "up", "-d"], { stdio: "inherit" });
  await waitFor("ClickHouse", async () => (await fetch(`${LOCAL.clickhouseUrl}/ping`)).ok);
  await waitFor("S3", async () => (await fetch(`${LOCAL.s3Endpoint}/health`)).status < 500);

  // The reader settings profile and quota, as on every hosted store.
  const profileSql = readFileSync(
    join(root, "infra/upload-store/sql/01-reader-profile.sql"),
    "utf8",
  );
  for (const statement of profileSql
    .replace(/^--.*$/gm, "")
    // The local image has no `default` user once CLICKHOUSE_USER is set.
    .replace("ALL EXCEPT default, ", "ALL EXCEPT ")
    .split(";")
    .map((part) => part.trim())
    .filter(Boolean)) {
    const response = await fetch(LOCAL.clickhouseUrl, {
      method: "POST",
      headers: {
        "X-ClickHouse-User": LOCAL.clickhouseUser,
        "X-ClickHouse-Key": LOCAL.clickhousePassword,
      },
      body: statement,
    });
    if (!response.ok) throw new Error(`ClickHouse: ${(await response.text()).slice(0, 300)}`);
  }
  console.log("ClickHouse: settings profile and quota hq_upload_reader ready.");

  const {
    S3Client,
    CreateBucketCommand,
    HeadBucketCommand,
    PutBucketCorsCommand,
    PutBucketLifecycleConfigurationCommand,
  } = require("@aws-sdk/client-s3");
  const s3 = new S3Client({
    region: LOCAL.region,
    endpoint: LOCAL.s3Endpoint,
    forcePathStyle: true,
    credentials: { accessKeyId: LOCAL.accessKeyId, secretAccessKey: LOCAL.secretAccessKey },
  });
  await waitFor("S3 credentials", async () => {
    try {
      await s3.send(new HeadBucketCommand({ Bucket: LOCAL.bucket }));
    } catch (error) {
      if (error?.$metadata?.httpStatusCode !== 404) throw error;
      await s3.send(new CreateBucketCommand({ Bucket: LOCAL.bucket }));
    }
    return true;
  });
  await s3.send(
    new PutBucketCorsCommand({
      Bucket: LOCAL.bucket,
      CORSConfiguration: {
        CORSRules: [
          {
            AllowedOrigins: [LOCAL.appOrigin],
            AllowedMethods: ["POST", "PUT", "GET"],
            AllowedHeaders: ["*"],
            ExposeHeaders: ["ETag"],
            MaxAgeSeconds: 3000,
          },
        ],
      },
    }),
  );
  try {
    await s3.send(
      new PutBucketLifecycleConfigurationCommand({
        Bucket: LOCAL.bucket,
        LifecycleConfiguration: {
          Rules: [
            {
              ID: "expire-uploads",
              Status: "Enabled",
              Filter: { Prefix: "" },
              Expiration: { Days: 1 },
            },
          ],
        },
      }),
    );
  } catch {
    console.warn("S3: lifecycle rule not supported locally; skipped.");
  }
  console.log(`S3: bucket ${LOCAL.bucket} ready at ${LOCAL.s3Endpoint} (CORS ${LOCAL.appOrigin}).`);

  // UPLOAD_STORE_DATABASE_URL wins, for when apps/web/.env points at a remote database.
  const databaseUrl = process.env.UPLOAD_STORE_DATABASE_URL ?? process.env.DATABASE_URL;
  if (!databaseUrl) {
    console.warn(
      "DATABASE_URL is not set (run through `pnpm upload-store:up`); upload_store not seeded.",
    );
    return;
  }
  const host = new URL(databaseUrl).hostname;
  if (
    !["localhost", "127.0.0.1", "[::1]"].includes(host) &&
    process.env.UPLOAD_STORE_SEED_ALLOW_REMOTE !== "1"
  ) {
    throw new Error(
      "Refusing to seed upload_store: the database is not a local Postgres. Set UPLOAD_STORE_DATABASE_URL to a local one, or UPLOAD_STORE_SEED_ALLOW_REMOTE=1 for a remote development database you own.",
    );
  }
  const { Client } = require("pg");
  const client = new Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    await client.query(
      `INSERT INTO upload_store (id, host, region, max_bytes)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (id) DO UPDATE SET host = EXCLUDED.host, region = EXCLUDED.region, status = 'open'`,
      [LOCAL.storeId, LOCAL.clickhouseUrl, "local", LOCAL.maxBytes],
    );
    console.log(`Postgres: upload_store '${LOCAL.storeId}' -> ${LOCAL.clickhouseUrl}.`);
  } catch (error) {
    if (error?.code === "42P01") {
      throw new Error(
        "upload_store does not exist: run `pnpm --filter @hypequery-app/web db:migrate` first.",
      );
    }
    throw error;
  } finally {
    await client.end();
  }
}

function down() {
  execFileSync("docker", ["compose", "-f", compose, "down"], { stdio: "inherit" });
}

const command = process.argv[2];
if (command === "up") await up();
else if (command === "down") down();
else {
  console.error("Usage: upload-store-local.mjs up|down");
  process.exit(2);
}
