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

const DAY_MS = 24 * 60 * 60 * 1_000;
/** Enterprise features stay on this long after a licence ends, so a late renewal costs nobody access. */
export const LICENSE_GRACE_DAYS = 14;
/** How long before the end Admins are told in the app. */
export const LICENSE_WARNING_DAYS = 30;

const licensePayload = z.object({
  version: z.literal(1),
  /** Names the licence in telemetry and support, without giving the key away. */
  id: z.string().min(1),
  customer: z.string().min(1),
  plan: z.literal("self-hosted:enterprise"),
  issuedAt: z.iso.datetime(),
  /** The licence is valid before this instant. */
  expiresAt: z.iso.datetime(),
  /** The agreement lets this customer turn telemetry off (`lib/self-hosted/telemetry.ts`). */
  telemetryOptional: z.boolean().optional(),
});
export type License = z.output<typeof licensePayload>;

export type LicenseStatus =
  | { readonly status: "none" }
  /** Not a key we signed: mistyped, cut short or altered. */
  | { readonly status: "invalid" }
  | { readonly status: "active"; readonly license: License }
  /** Ended less than `LICENSE_GRACE_DAYS` ago: its features are still on. */
  | { readonly status: "grace"; readonly license: License }
  | { readonly status: "expired"; readonly license: License };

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
  const sinceEnd = now.getTime() - Date.parse(license.expiresAt);
  if (sinceEnd < 0) return { status: "active", license };
  return { status: sinceEnd < LICENSE_GRACE_DAYS * DAY_MS ? "grace" : "expired", license };
}

/** Whether a licence's features are on: until it ends, and for the grace period after. */
export function licenseInForce(status: LicenseStatus): boolean {
  return status.status === "active" || status.status === "grace";
}

/** The last whole day (UTC) before an instant, as YYYY-MM-DD. */
function lastDayBefore(instant: number): string {
  return new Date(instant - 1).toISOString().slice(0, 10);
}

/** A licence as the app shows it. Leaves out the customer's name: any organisation's Admin may read it. */
export type LicenseSummary = {
  readonly status: "active" | "ending" | "grace" | "expired";
  readonly id: string;
  /** The licence's last day, as YYYY-MM-DD in UTC. */
  readonly lastDay: string;
  /** The last day its features stay on. */
  readonly featuresLastDay: string;
};

/** What the app shows about this instance's licence; null without one. */
export function licenseSummary(
  environment: Environment = process.env,
  now: Date = new Date(),
): LicenseSummary | null {
  const current = licenseStatus(environment, now);
  if (current.status === "none" || current.status === "invalid") return null;
  const { id, expiresAt } = current.license;
  const end = Date.parse(expiresAt);
  const ending =
    current.status === "active" && end - now.getTime() <= LICENSE_WARNING_DAYS * DAY_MS;
  return {
    status: ending ? "ending" : current.status,
    id,
    lastDay: lastDayBefore(end),
    featuresLastDay: lastDayBefore(end + LICENSE_GRACE_DAYS * DAY_MS),
  };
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

/** A licence worth telling Admins about: it ends soon, or has ended and its features go off soon. */
export type LicenseWarning = LicenseSummary & { readonly status: "ending" | "grace" };

export function licenseWarning(license: LicenseSummary | null): LicenseWarning | null {
  return license?.status === "ending" || license?.status === "grace"
    ? { ...license, status: license.status }
    : null;
}

/** What start-up prints about the licence; null without a key. Never contains the key. */
export function licenseNotice(
  environment: Environment = process.env,
  now: Date = new Date(),
): string | null {
  const current = licenseStatus(environment, now);
  const summary = licenseSummary(environment, now);
  if (!summary || !("license" in current)) return null;
  const { id, lastDay, featuresLastDay } = summary;
  const licence = `Enterprise licence ${id} (${current.license.customer})`;
  switch (summary.status) {
    case "active":
      return `${licence} is valid through ${lastDay}.`;
    case "ending":
      return `${licence} is valid through ${lastDay}: renew it soon. Enterprise features stay on through ${featuresLastDay}.`;
    case "grace":
      return `${licence} ended on ${lastDay}: enterprise features turn off after ${featuresLastDay} unless it is renewed.`;
    case "expired":
      return `${licence} ended on ${lastDay}: enterprise features are off, and everything else keeps working.`;
  }
}
