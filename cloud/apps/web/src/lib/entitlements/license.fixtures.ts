import { generateKeyPairSync, type KeyObject } from "node:crypto";

import { issueLicenseKey } from "../../../scripts/license-key.mjs";

// Made for each run: no licence signed here is worth anything.
const pair = generateKeyPairSync("ed25519");

/** For `LICENSE_PUBLIC_KEYS`, through a mock of `license-public-keys`. */
export const TEST_PUBLIC_KEY = pair.publicKey.export({ format: "jwk" }).x!;

/** A licence key as `scripts/license-key.mjs` issues it, signed by the test key unless told otherwise. */
export function signLicense(
  options: {
    id?: string;
    expiresAt?: string;
    privateKey?: KeyObject;
    telemetryOptional?: boolean;
  } = {},
): string {
  return issueLicenseKey({
    privateKey: options.privateKey ?? pair.privateKey,
    customer: "Acme",
    id: options.id ?? "lic_test",
    issuedAt: new Date("2019-01-01T00:00:00.000Z"),
    expiresAt: new Date(options.expiresAt ?? "2999-01-01T00:00:00.000Z"),
    telemetryOptional: options.telemetryOptional,
  }).key;
}
