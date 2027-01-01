#!/usr/bin/env node
// Issues self-hosted enterprise licence keys (decision 0034 §5). The app
// checks them in src/lib/entitlements/license.ts.
//
//   node scripts/license-key.mjs keygen --private-key <new file>
//   node scripts/license-key.mjs issue --private-key <file> --customer <name> --until <YYYY-MM-DD> [--telemetry-optional]
//
// A trial is a licence with a near end date. `--telemetry-optional` lets the
// customer's TELEMETRY_ENABLED=false count, for agreements that need it.
//
// Keep a record of what `issue` prints on stderr: nothing else lists the
// licences that exist, and one can't be revoked before its end date.
//
// Keep the private key outside the repository: whoever holds it can issue
// licences.
import { createPrivateKey, generateKeyPairSync, randomUUID, sign } from "node:crypto";
import fs from "node:fs";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

const DAY_MS = 24 * 60 * 60 * 1000;

/** The instant a licence valid through `day` (UTC) ends. */
export function endOfDay(day) {
  const start = /^\d{4}-\d{2}-\d{2}$/.test(day ?? "") ? new Date(`${day}T00:00:00.000Z`) : null;
  if (!start || Number.isNaN(start.getTime()) || start.toISOString().slice(0, 10) !== day) {
    throw new Error("--until must be a date, as YYYY-MM-DD.");
  }
  return new Date(start.getTime() + DAY_MS);
}

export function issueLicenseKey({
  privateKey,
  customer,
  expiresAt,
  id = `lic_${randomUUID().replaceAll("-", "").slice(0, 16)}`,
  issuedAt = new Date(),
  telemetryOptional = false,
}) {
  if (!customer?.trim()) throw new Error("--customer is required.");
  if (expiresAt <= issuedAt) throw new Error("The licence would already have ended.");
  const payload = {
    version: 1,
    id,
    customer: customer.trim(),
    plan: "self-hosted:enterprise",
    issuedAt: issuedAt.toISOString(),
    expiresAt: expiresAt.toISOString(),
    ...(telemetryOptional ? { telemetryOptional: true } : {}),
  };
  const signed = `hq_ee_${Buffer.from(JSON.stringify(payload)).toString("base64url")}`;
  const signature = sign(null, Buffer.from(signed), privateKey).toString("base64url");
  return { key: `${signed}.${signature}`, payload };
}

function required(values, name) {
  if (!values[name]) throw new Error(`--${name} is required.`);
  return values[name];
}

function keygen(values) {
  const file = required(values, "private-key");
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  // `wx`: replacing a private key would orphan every licence it signed.
  fs.writeFileSync(file, privateKey.export({ type: "pkcs8", format: "pem" }), {
    flag: "wx",
    mode: 0o600,
  });
  console.log(`Private key written to ${file}. Back it up, and keep it out of the repository.`);
  console.log("Add this to LICENSE_PUBLIC_KEYS in src/lib/entitlements/license-public-keys.ts:");
  console.log(`  "${publicKey.export({ format: "jwk" }).x}",`);
}

function issue(values) {
  const { key, payload } = issueLicenseKey({
    privateKey: createPrivateKey(fs.readFileSync(required(values, "private-key"))),
    customer: required(values, "customer"),
    expiresAt: endOfDay(required(values, "until")),
    telemetryOptional: values["telemetry-optional"] ?? false,
  });
  // The key alone on stdout, so it can be piped; the record of it on stderr.
  console.error(JSON.stringify(payload, null, 2));
  console.log(key);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const { positionals, values } = parseArgs({
      allowPositionals: true,
      options: {
        "private-key": { type: "string" },
        customer: { type: "string" },
        until: { type: "string" },
        "telemetry-optional": { type: "boolean" },
      },
    });
    if (positionals[0] === "keygen") keygen(values);
    else if (positionals[0] === "issue") issue(values);
    else throw new Error("Usage: license-key.mjs keygen | issue (see the top of this file)");
  } catch (error) {
    console.error(`license-key: ${error.message}`);
    process.exit(1);
  }
}
