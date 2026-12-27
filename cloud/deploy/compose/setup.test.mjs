// setup.sh writes a new instance's keys and settings, once. Run with
//   node --test deploy/compose/setup.test.mjs
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createPrivateKey, createPublicKey } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const SOURCE = path.dirname(fileURLToPath(import.meta.url));

/** A copy of the scripts in a directory of its own, removed after the test. */
function instance(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "hypequery-setup-"));
  t.after(() => fs.rmSync(directory, { recursive: true }));
  for (const file of ["setup.sh", "generate-env.mjs"])
    fs.copyFileSync(path.join(SOURCE, file), path.join(directory, file));
  const run = (...args) =>
    spawnSync("sh", [path.join(directory, "setup.sh"), ...args], { encoding: "utf8" });
  const written = () => fs.readdirSync(directory).filter((file) => file.endsWith(".env"));
  const raw = (file) => fs.readFileSync(path.join(directory, file), "utf8");
  /** A file's settings, as Compose reads them. */
  const read = (file) =>
    Object.fromEntries(
      raw(file)
        .split("\n")
        .filter((line) => line && !line.startsWith("#"))
        .map((line) => {
          const at = line.indexOf("=");
          return [line.slice(0, at), line.slice(at + 1).replace(/^'(.*)'$/, "$1")];
        }),
    );
  return { directory, run, written, raw, read };
}

test("sets up one machine, with keys that match across the services", (t) => {
  const { directory, run, written, read } = instance(t);
  const result = run();
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(written().sort(), [
    ".env",
    "executor.env",
    "postgres.env",
    "shared.env",
    "web.env",
  ]);
  for (const file of written())
    assert.equal(fs.statSync(path.join(directory, file)).mode & 0o077, 0, `${file} is private`);

  const [compose, postgres, web, executor] = [
    ".env",
    "postgres.env",
    "web.env",
    "executor.env",
  ].map(read);
  assert.equal(web.BETTER_AUTH_URL, "http://localhost:3000");
  assert.equal(web.HYPEQUERY_CUSTOMER_DOMAIN, "projects.localhost:3000");
  assert.equal(compose.COMPOSE_PROFILES, undefined);
  assert.equal(web.HYPEQUERY_EXECUTOR_TOKEN, executor.HYPEQUERY_EXECUTOR_TOKEN);
  assert.equal(new URL(web.DATABASE_URL).password, postgres.POSTGRES_PASSWORD);
  assert.equal(
    new URL(executor.EXECUTOR_DATABASE_URL).password,
    postgres.HYPEQUERY_EXECUTOR_DATABASE_PASSWORD,
  );
  const privateKey = createPrivateKey({
    key: Buffer.from(executor.HYPEQUERY_SEALING_PRIVATE_KEYS, "base64"),
    format: "der",
    type: "pkcs8",
  });
  assert.equal(
    createPublicKey(privateKey).export({ type: "spki", format: "der" }).toString("base64"),
    web.HYPEQUERY_SEALING_PUBLIC_KEY,
  );
  assert.equal(web.HYPEQUERY_SEALING_PRIVATE_KEYS, undefined);
  assert.ok(web.EMBED_TOKEN_CURRENT_KEY_ID in JSON.parse(web.EMBED_TOKEN_SIGNING_KEYS));
});

test("sets up a public instance behind the bundled proxy, or your own", (t) => {
  const hosts = ["--app-host", "app.example.com", "--customer-domain", "customers.example.com"];
  const bundled = instance(t);
  assert.equal(bundled.run(...hosts).status, 0);
  assert.equal(bundled.read("web.env").BETTER_AUTH_URL, "https://app.example.com");
  assert.equal(bundled.read(".env").COMPOSE_PROFILES, "proxy");
  assert.equal(bundled.read(".env").HYPEQUERY_APP_HOST, "app.example.com");

  const own = instance(t);
  assert.equal(own.run(...hosts, "--own-proxy", "--port", "8088").status, 0);
  assert.equal(own.read(".env").COMPOSE_PROFILES, undefined);
  assert.equal(own.read(".env").HYPEQUERY_PORT, "8088");
});

test("connects the demo's project to the demo's ClickHouse", (t) => {
  const { run, read } = instance(t);
  const result = run("--demo");
  assert.equal(result.status, 0, result.stderr);
  const [web, clickhouse] = [read("web.env"), read("clickhouse.env")];
  assert.equal(read(".env").COMPOSE_PROFILES, "demo");
  assert.equal(web.HYPEQUERY_INIT_CLICKHOUSE_USERNAME, clickhouse.CLICKHOUSE_USER);
  assert.equal(web.HYPEQUERY_INIT_CLICKHOUSE_PASSWORD, clickhouse.CLICKHOUSE_PASSWORD);
  assert.equal(read("shared.env").HYPEQUERY_CLICKHOUSE_ALLOWED_HOSTS, "clickhouse");
  assert.ok(result.stdout.includes(web.HYPEQUERY_INIT_USER_PASSWORD));
});

test("leaves port 80 out of the addresses, as browsers do", (t) => {
  const { run, read } = instance(t);
  assert.equal(run("--port", "80").status, 0);
  assert.equal(read("web.env").BETTER_AUTH_URL, "http://localhost");
  assert.equal(read("web.env").HYPEQUERY_CUSTOMER_DOMAIN, "projects.localhost");
  assert.equal(read(".env").HYPEQUERY_PORT, "80");
});

test("never overwrites an instance's files", (t) => {
  const { run, raw } = instance(t);
  run();
  const before = raw("executor.env");
  const again = run("--demo");
  assert.equal(again.status, 1);
  assert.match(again.stderr, /already set up/);
  assert.equal(raw("executor.env"), before);
});

for (const [name, args, message] of [
  ["the app's host alone", ["--app-host", "app.example.com"], /together/],
  ["the customer domain alone", ["--customer-domain", "example.net"], /together/],
  ["your own proxy without hosts", ["--own-proxy"], /--own-proxy needs/],
  ["an option without its value", ["--app-host"], /needs a value/],
  ["an unknown option", ["--demos"], /Unknown option/],
  ["a port that isn't a number", ["--port", "3000/tcp"], /must be a number/],
  ["port 0", ["--port", "0"], /from 1 to 65535/],
  ["a port past the last one", ["--port", "65536"], /from 1 to 65535/],
  ["a padded port", ["--port", "03000"], /from 1 to 65535/],
  [
    "a URL where a host belongs",
    ["--app-host", "https://app.example.com", "--customer-domain", "example.net"],
    /host name alone/,
  ],
  [
    "the app under the customer domain",
    ["--app-host", "app.example.com", "--customer-domain", "example.com"],
    /must not be on or under/,
  ],
])
  test(`refuses ${name}, writing nothing`, (t) => {
    const { run, written } = instance(t);
    const result = run(...args);
    assert.equal(result.status, 2);
    assert.match(result.stderr, message);
    assert.deepEqual(written(), []);
  });
