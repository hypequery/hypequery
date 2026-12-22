/**
 * Licence keys (decision 0034 §5): `hq_ee_<payload>.<signature>`, where the
 * payload is base64url JSON and the signature is Ed25519 over everything
 * before the dot. Checked offline against `license-public-keys.ts`, so an
 * instance with no route out can still be licensed.
 *
 * It names the customer and an end date. It is not copy protection: the code
 * is open, and the licence agreement is what binds. Issued by
 * `scripts/license-key.mjs`.
 */

import { createPublicKey, verify } from "node:crypto";
import { z } from "zod";

import { LICENSE_PUBLIC_KEYS } from "./license-public-keys";

type Environment = Readonly<Record<string, string | undefined>>;

export const LICENSE_KEY_VARIABLE = "HYPEQUERY_EE_LICENSE_KEY";
export const LICENSE_KEY_PREFIX = "hq_ee_";

const licensePayload = z.object({
  version: z.literal(1),
  /** Names the licence in telemetry and support, without giving the key away. */
  id: z.string().min(1),
  customer: z.string().min(1),
  plan: z.literal("self-hosted:enterprise"),
  issuedAt: z.iso.datetime(),
  /** The licence is valid before this instant. */
  expiresAt: z.iso.datetime(),
});
export type License = z.output<typeof licensePayload>;

export type LicenseStatus =
  | { readonly status: "none" }
  /** Not a key we signed: mistyped, cut short or altered. */
  | { readonly status: "invalid" }
  | { readonly status: "expired"; readonly license: License }
  | { readonly status: "active"; readonly license: License };

export function licenseKey(environment: Environment = process.env): string | undefined {
  return environment[LICENSE_KEY_VARIABLE]?.trim() || undefined;
}

function signedByUs(signed: string, signature: Buffer): boolean {
  return LICENSE_PUBLIC_KEYS.some((x) =>
    verify(
      null,
      Buffer.from(signed),
      createPublicKey({ key: { kty: "OKP", crv: "Ed25519", x }, format: "jwk" }),
      signature,
    ),
  );
}

/** The licence a key carries, or null when we didn't sign it. Says nothing about its dates. */
function openLicense(key: string): License | null {
  const [signed = "", signature = "", ...rest] = key.split(".");
  if (!signed.startsWith(LICENSE_KEY_PREFIX) || !signature || rest.length) return null;
  if (!signedByUs(signed, Buffer.from(signature, "base64url"))) return null;
  try {
    const payload = signed.slice(LICENSE_KEY_PREFIX.length);
    const parsed = licensePayload.safeParse(
      JSON.parse(Buffer.from(payload, "base64url").toString("utf8")),
    );
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

// The key is fixed for the life of the process and asked about on every
// request, so its signature is checked once. Its end date is checked every time.
let opened: { readonly key: string; readonly license: License | null } | undefined;

export function licenseStatus(
  environment: Environment = process.env,
  now: Date = new Date(),
): LicenseStatus {
  const key = licenseKey(environment);
  if (!key) return { status: "none" };
  if (opened?.key !== key) opened = { key, license: openLicense(key) };
  const { license } = opened;
  if (!license) return { status: "invalid" };
  return { status: now.getTime() < Date.parse(license.expiresAt) ? "active" : "expired", license };
}

/**
 * Why a key stops the boot, or null. A key we didn't sign is a mistake worth
 * stopping for; an expired one is not, because a lapsed licence only turns
 * enterprise features off (`licenseNotice`).
 */
export function licenseProblem(environment: Environment = process.env): string | null {
  return licenseStatus(environment).status === "invalid"
    ? `${LICENSE_KEY_VARIABLE} is not a licence key we issued: check it was copied whole, or unset it.`
    : null;
}

/** What start-up prints about the licence; null without a key. Never contains the key. */
export function licenseNotice(
  environment: Environment = process.env,
  now: Date = new Date(),
): string | null {
  const current = licenseStatus(environment, now);
  if (current.status !== "active" && current.status !== "expired") return null;
  const { id, customer, expiresAt } = current.license;
  const lastDay = new Date(Date.parse(expiresAt) - 1).toISOString().slice(0, 10);
  return current.status === "active"
    ? `Enterprise licence ${id} (${customer}) is valid through ${lastDay}.`
    : `Enterprise licence ${id} (${customer}) ended on ${lastDay}: enterprise features are off, and everything else keeps working.`;
}
