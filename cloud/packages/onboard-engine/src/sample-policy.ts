import { z } from "zod";
import type { DiscoveredColumn, DiscoveredSchema, DiscoveredTable } from "./introspection";
import { tupleElementsOf } from "./tuple-elements";

export const samplePolicySchema = z
  .object({
    mode: z.enum(["all", "detected", "none"]),
    overrides: z
      .array(
        z
          .object({
            table: z.string().min(1).max(256),
            column: z.string().min(1).max(256),
            send: z.boolean(),
          })
          .strict(),
      )
      .max(5000),
  })
  .strict();
export type SamplePolicy = z.infer<typeof samplePolicySchema>;
export const DEFAULT_SAMPLE_POLICY: SamplePolicy = { mode: "detected", overrides: [] };
export { idLike, nameParts, sensitiveName } from "./name-parts";
import { sensitiveName } from "./name-parts";

// IPv6 needs eight groups or a `::`, so times like 10:00:00 are not addresses.
const IPV6 =
  /(?:^|[^\w:])(?:(?:[\da-f]{1,4}:){7}[\da-f]{1,4}|(?:[\da-f]{1,4}:){1,7}:(?:[\da-f]{1,4}(?::[\da-f]{1,4}){0,6})?|::(?:[\da-f]{1,4}(?::[\da-f]{1,4}){0,6})?)(?![\w:])/i;
// International (+) or separated local formats. Bare digit runs are usually IDs,
// amounts or timestamps, and dates such as 2026-10-23 10:00 are not phones.
const PHONE = /\+\d{1,3}[ .()-]*\d(?:[ .()-]*\d){6,13}|\(?\b\d{3}\)?[ .-]\d{3}[ .-]\d{4}\b/;
// Card issuer prefixes (Visa, Mastercard, Amex, Discover) keep millisecond timestamps out.
const CARD_CANDIDATE = /\b(?:4|5[1-5]|2[2-7]|3[47]|6(?:011|5))\d?(?:[ -]?\d){11,17}\b/g;
const UUID = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;

function luhn(digits: string) {
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let digit = Number(digits[digits.length - 1 - i]);
    if (i % 2) digit = digit * 2 > 9 ? digit * 2 - 9 : digit * 2;
    sum += digit;
  }
  return sum % 10 === 0;
}

/** Detection proposes a column, never alters customer-facing values. */
export function samplePatterns(value: string, depth = 0): string[] {
  const found = new Set<string>();
  if (/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/i.test(value)) found.add("email");
  if (/\b(?:\d{1,3}\.){3}\d{1,3}\b/.test(value) || IPV6.test(value)) found.add("ip");
  if (
    PHONE.test(value) ||
    [...value.matchAll(CARD_CANDIDATE)].some((match) => {
      const digits = match[0].replace(/\D/g, "");
      return digits.length >= 13 && digits.length <= 19 && luhn(digits);
    })
  )
    found.add("phone-or-card");
  if (/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/.test(value)) found.add("jwt");
  if (
    /\b(?:sk|pk|ghp|gho|xoxb|AKIA)[_-]?[A-Za-z0-9_-]{12,}\b/.test(value) ||
    // Long opaque strings with letters and digits; UUIDs are identifiers, not secrets.
    (value.match(/\b[A-Za-z0-9_-]{32,}\b/g) ?? []).some(
      (match) => !UUID.test(match) && /\d/.test(match) && /[A-Za-z]/.test(match),
    )
  )
    found.add("token");
  if (depth < 5) {
    try {
      const parsed: unknown = JSON.parse(value);
      const visit = (item: unknown, level: number) => {
        if (level > 5) return;
        if (typeof item === "string")
          for (const kind of samplePatterns(item, level)) found.add(kind);
        else if (Array.isArray(item)) item.forEach((child) => visit(child, level + 1));
        else if (item && typeof item === "object")
          for (const [key, child] of Object.entries(item)) {
            if (sensitiveName(key)) found.add("sensitive-json-field");
            visit(child, level + 1);
          }
      };
      if (typeof parsed !== "string") visit(parsed, depth + 1);
      else if (parsed !== value)
        for (const kind of samplePatterns(parsed, depth + 1)) found.add(kind);
    } catch {
      /* Plain strings are expected. */
    }
  }
  return [...found];
}

export function sendColumnSamples(
  policy: SamplePolicy,
  table: string,
  column: string,
  detected: boolean,
) {
  if (policy.mode === "none") return false;
  const override = [...policy.overrides]
    .reverse()
    .find((item) => item.table === table && item.column === column);
  return override?.send ?? (policy.mode === "all" || !detected);
}

/**
 * Whether the policy keeps a column's sampled values from the provider. Detection
 * runs again here, so schemas stored before detection existed are covered too.
 */
export function samplesWithheld(
  policy: SamplePolicy,
  table: string,
  name: string,
  column: DiscoveredColumn | undefined,
  samples: readonly string[] = column?.stats?.samples ?? [],
) {
  const detected =
    !column ||
    sensitiveName(column.name) ||
    Boolean(column.stats?.patterns?.length) ||
    samples.some((value) => samplePatterns(value).length > 0);
  return !sendColumnSamples(policy, table, name, detected);
}

/**
 * Who may see a column's sampled values, for evidence derived from them (a
 * currency code read from the samples): absent means no policy applies.
 */
export type SampleWithheld = (table: string, column: string) => boolean;

/** `samplesWithheld` for every column of one schema. */
export function withheldBy(schema: DiscoveredSchema, policy: SamplePolicy): SampleWithheld {
  return (table, column) =>
    samplesWithheld(
      policy,
      table,
      column,
      schema.tables
        .find((item) => item.name === table)
        ?.columns.find((item) => item.name === column),
    );
}

/** The final provider boundary, including schemas stored before detection existed. */
export function schemaForAssistant(
  schema: DiscoveredSchema,
  policy: SamplePolicy = DEFAULT_SAMPLE_POLICY,
): DiscoveredSchema {
  const safeSchema = { ...schema };
  delete safeSchema.grainChecks;
  delete safeSchema.columnSemantics;
  safeSchema.columnRoleHints = schema.columnSemantics?.roles.slice(0, 100).map((role) => ({
    table: role.table,
    column: role.column,
    candidates: role.candidates.map((candidate) => ({
      role: candidate.role,
      score: candidate.score,
      evidence: candidate.evidence,
    })),
    ambiguous: role.ambiguous,
    kind: "metadata-hint",
  }));
  delete safeSchema.queryHistory;
  delete safeSchema.joinCandidates;
  // The app's own evidence (declaration merging on DiscoveredSchema): customer-only.
  delete (safeSchema as { anchorSearch?: unknown }).anchorSearch;
  delete (safeSchema as { numberChecks?: unknown }).numberChecks;
  const analysis = schema.analysis;
  const filteredAnalysis = analysis
    ? {
        ...analysis,
        findings: analysis.findings.map((finding) => {
          const safe = { ...finding };
          delete safe.proof;
          delete safe.examples;
          if (!finding.samples) return safe;
          const column = schema.tables
            .find((table) => table.name === finding.table)
            ?.columns.find((column) => column.name === finding.column);
          const withheld = samplesWithheld(policy, finding.table, finding.column ?? "", column, [
            ...(column?.stats?.samples ?? []),
            ...finding.samples,
          ]);
          if (!withheld) return safe;
          delete safe.samples;
          return safe;
        }),
      }
    : undefined;
  const providerSchema = { ...safeSchema };
  delete providerSchema.measureChecks;
  delete (providerSchema as { measureConfirmations?: unknown }).measureConfirmations;
  return {
    ...providerSchema,
    ...(filteredAnalysis ? { analysis: filteredAnalysis } : {}),
    tables: schema.tables.map((table) => ({
      ...withoutViewDefinition(table),
      columns: table.columns.map(withTupleElements).map((column) => {
        if (!column.stats) return column;
        if (!samplesWithheld(policy, table.name, column.name, column)) return column;
        const stats = { ...column.stats };
        delete stats.samples;
        return { ...column, stats };
      }),
    })),
  };
}

/** A view's parsed definition holds its filter literals; only its source name is sent. */
function withoutViewDefinition(table: DiscoveredTable): DiscoveredTable {
  const safe = { ...table };
  delete (safe as { viewDefinition?: unknown }).viewDefinition;
  return safe;
}

/** A named tuple column lists the elements a dimension can read, as `column.element`. */
function withTupleElements(column: DiscoveredColumn): DiscoveredColumn {
  const elements = tupleElementsOf(column);
  return elements.length
    ? {
        ...column,
        tupleElements: elements.map((element) => ({ field: element.field, type: element.type })),
      }
    : column;
}
