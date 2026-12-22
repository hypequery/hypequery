import { lowestVersionShape } from "@hypequery/onboard-engine/contract-versions";
import type { AnyContract } from "./accessors";

/** Postgres `jsonb` key order: shorter keys first, then bytewise. */
function jsonbOrder(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(jsonbOrder);
  if (typeof value !== "object" || value === null) return value;
  const entries = Object.entries(value).filter(([, item]) => item !== undefined);
  entries.sort(([left], [right]) =>
    left.length !== right.length ? left.length - right.length : left < right ? -1 : 1,
  );
  return Object.fromEntries(entries.map(([key, item]) => [key, jsonbOrder(item)]));
}

/**
 * JSON for fingerprinting a draft's model: the contract at the lowest version
 * that expresses it, with keys in the order Postgres `jsonb` stores them. So a
 * fingerprint recorded against a contract 2 working copy read from the
 * database is unchanged now that drafts are edited in the contract 3 shape,
 * and changes only when the model does. Not a protocol identity: drafts may
 * be invalid while they are edited, so nothing here validates.
 */
export function contractFingerprintJson(contract: AnyContract): string {
  const lowered = lowestVersionShape(contract);
  return JSON.stringify(jsonbOrder(lowered));
}
