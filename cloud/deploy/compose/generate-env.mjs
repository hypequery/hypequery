// Prints a new instance's env files, each after a "#### <file>" line. setup.sh
// runs this (on Node from Docker when the machine has none) and splits the
// output. Everything secret is generated here, once.
//
//   node generate-env.mjs <app-url> <customer-domain> <port> <proxy: caddy|own|none> [demo]
import { generateKeyPairSync, randomBytes } from "node:crypto";

const [appUrl, customerDomain, port, proxy, demoFlag] = process.argv.slice(2);
const demo = demoFlag === "demo";
if (!appUrl || !customerDomain || !port || !["caddy", "own", "none"].includes(proxy)) {
  console.error(
    "usage: generate-env.mjs <app-url> <customer-domain> <port> <caddy|own|none> [demo]",
  );
  process.exit(2);
}

const hex = (bytes) => randomBytes(bytes).toString("hex");
const base64 = (bytes) => randomBytes(bytes).toString("base64");

// Web seals ClickHouse credentials with the public key. Only the executor
// holds the private key, so only it can read them (decision 0021).
const sealing = generateKeyPairSync("x25519");
const sealingPublicKey = sealing.publicKey.export({ type: "spki", format: "der" });
const sealingPrivateKey = sealing.privateKey.export({ type: "pkcs8", format: "der" });

const databasePassword = hex(24);
const executorDatabasePassword = hex(24);
const executorToken = hex(32);
const embedKeyId = `k${new Date().toISOString().slice(0, 10).replaceAll("-", "")}`;
const appHost = new URL(appUrl).host;
const profiles = [...(proxy === "caddy" ? ["proxy"] : []), ...(demo ? ["demo"] : [])];
const demoClickHousePassword = hex(18);
// Typed by a person at the sign-in page, so shorter and without symbols.
const demoPassword = randomBytes(12).toString("base64url");

const files = {
  ".env": [
    "# Read by docker compose itself. Written by setup.sh.",
    ...(profiles.length ? [`COMPOSE_PROFILES=${profiles.join(",")}`] : []),
    `HYPEQUERY_PORT=${port}`,
    `HYPEQUERY_APP_HOST=${appHost}`,
    `HYPEQUERY_CUSTOMER_DOMAIN=${customerDomain}`,
    "# The release to run. A major version takes its minors and patches on",
    "# `docker compose pull`, never the next major.",
    "# HYPEQUERY_IMAGE_TAG=1",
  ],
  "postgres.env": [
    "# The bundled Postgres. Read once, when its volume is first created.",
    "POSTGRES_USER=hypequery",
    "POSTGRES_DB=hypequery",
    `POSTGRES_PASSWORD=${databasePassword}`,
    `HYPEQUERY_EXECUTOR_DATABASE_PASSWORD=${executorDatabasePassword}`,
  ],
  "web.env": [
    "# The web service. Optional settings (mail, sign-in providers, the",
    "# assistant's API key, a licence key) go at the end: docs/self-hosting.",
    `DATABASE_URL=postgresql://hypequery:${databasePassword}@postgres:5432/hypequery`,
    `BETTER_AUTH_SECRET=${base64(32)}`,
    `BETTER_AUTH_URL=${appUrl}`,
    `HYPEQUERY_CUSTOMER_DOMAIN=${customerDomain}`,
    "",
    "# Seals ClickHouse credentials to the executor. The private half is in",
    "# executor.env and nowhere else.",
    `HYPEQUERY_SEALING_PUBLIC_KEY=${sealingPublicKey.toString("base64")}`,
    "# Encrypts the web service's own secrets. version:key, newest version signs.",
    `HYPEQUERY_WEB_SECRETS_KEYS=1:${base64(32)}`,
    "# Signs embed tokens.",
    `EMBED_TOKEN_SIGNING_KEYS='${JSON.stringify({ [embedKeyId]: base64(32) })}'`,
    `EMBED_TOKEN_CURRENT_KEY_ID=${embedKeyId}`,
    "",
    "HYPEQUERY_EXECUTOR_URL=http://executor:8080",
    `HYPEQUERY_EXECUTOR_TOKEN=${executorToken}`,
    "# The executor's database role, granted read access after each migration.",
    "HYPEQUERY_EXECUTOR_DATABASE_ROLE=hypequery_executor",
    "# How many proxies add their own entry to X-Forwarded-For after the",
    "# caller's: 0 behind one proxy, 1 with a CDN or a load balancer in front",
    "# of it. A number too high trusts an address the caller wrote.",
    "HYPEQUERY_TRUSTED_PROXY_HOPS=0",
    "",
    "# Every 12 hours the instance sends hypequery a random instance id, its",
    "# version and bucketed usage counts: no names, hosts or query text. The",
    "# fields are in docs/self-hosting/telemetry.md. Uncomment to turn it off.",
    "# TELEMETRY_ENABLED=false",
    "",
    "# The AI assistant (drafting a model, chat) needs an Anthropic API key.",
    "# ANTHROPIC_API_KEY=",
    ...(demo
      ? [
          "",
          "# The demo: an account, a project and its connection to the sample",
          "# ClickHouse, created when the web service first starts. Later starts",
          "# change nothing, so these lines can be removed once it is running.",
          "HYPEQUERY_INIT_USER_EMAIL=demo@example.com",
          `HYPEQUERY_INIT_USER_PASSWORD=${demoPassword}`,
          "HYPEQUERY_INIT_USER_NAME=Demo",
          "HYPEQUERY_INIT_ORG_NAME=Demo",
          "HYPEQUERY_INIT_ORG_SLUG=demo",
          "HYPEQUERY_INIT_CLICKHOUSE_URL=http://clickhouse:8123",
          "HYPEQUERY_INIT_CLICKHOUSE_USERNAME=hypequery_demo",
          `HYPEQUERY_INIT_CLICKHOUSE_PASSWORD=${demoClickHousePassword}`,
          "HYPEQUERY_INIT_CLICKHOUSE_DATABASE=hypequery_demo",
        ]
      : []),
  ],
  "executor.env": [
    "# The executor. Keep this file as safe as the database: without the",
    "# sealing key every saved ClickHouse connection must be entered again.",
    `EXECUTOR_DATABASE_URL=postgresql://hypequery_executor:${executorDatabasePassword}@postgres:5432/hypequery`,
    `HYPEQUERY_EXECUTOR_TOKEN=${executorToken}`,
    `HYPEQUERY_SEALING_PRIVATE_KEYS=${sealingPrivateKey.toString("base64")}`,
  ],
  "shared.env": [
    "# Read by the web service and the executor: both must agree on these.",
    "#",
    "# ClickHouse on a private network. Without these only public addresses",
    "# connect. Link-local and cloud metadata addresses never do.",
    "# HYPEQUERY_CLICKHOUSE_ALLOWED_HOSTS=clickhouse.internal.example.com",
    "# HYPEQUERY_CLICKHOUSE_ALLOWED_IP_RANGES=10.0.0.0/8",
    ...(demo
      ? [
          "# The demo's ClickHouse, on this compose network.",
          "HYPEQUERY_CLICKHOUSE_ALLOWED_HOSTS=clickhouse",
        ]
      : []),
  ],
  ...(demo
    ? {
        "clickhouse.env": [
          "# The demo's ClickHouse. Read once, when its volume is first created.",
          "CLICKHOUSE_USER=hypequery_demo",
          `CLICKHOUSE_PASSWORD=${demoClickHousePassword}`,
        ],
      }
    : {}),
};

for (const [name, lines] of Object.entries(files)) {
  console.log(`#### ${name}`);
  console.log(lines.join("\n"));
}
