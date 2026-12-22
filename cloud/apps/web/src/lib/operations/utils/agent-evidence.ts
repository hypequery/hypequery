import { z } from "zod";

import type { DiscoveredSchema } from "@hypequery/onboard-engine/introspection";
import { schemaForAssistant, type SamplePolicy } from "@hypequery/onboard-engine/sample-policy";
import type { OnboardingEntry } from "@/lib/semantic-draft/ledger/ledger";

/**
 * A draft's evidence ledger as an agent may see it. Entries cross
 * the same provider boundary as findings (`schemaForAssistant`): proof rows,
 * SQL and fingerprints never leave, and any value the sample policy withholds
 * is cut out of the entry's text, with a marker saying so.
 */

/**
 * Every ledger family, by the prefix of its `logicalKey`, and what its text
 * can carry. A family missing here is never shown: a new kind of entry has to
 * be vetted and added (the test reads every `logicalKey` the code writes).
 */
export const LEDGER_FAMILIES = {
  finding: "A discovery finding's text: names, counts and enum values; sampled values scrubbed.",
  decision: "A member's answer to a finding, in their words; withheld values scrubbed.",
  measure: "A measure check's outcome and reason; the proof (SQL, rows) is withheld.",
  grain: "A grain check's counts; its proof and example rows are withheld.",
  confirmation: "A member's confirmation of a measure; fixed text.",
  semantics: "Column-semantics observations, unit bindings, coverage; value dictionaries withheld.",
  "join-candidate": "A join candidate's outcome, whose reason can name split values; scrubbed.",
  anchor: "The customer's trusted number bound to a measure; the search report is withheld.",
  "number-check": "A member's view of a number on the saved draft (a query result, not a sample).",
  "document-comment": "A member's comment on a customer document; withheld values scrubbed.",
  "document-override": "A member's document override; withheld values scrubbed.",
} as const;
export type LedgerFamily = keyof typeof LEDGER_FAMILIES;

export function ledgerFamily(logicalKey: string): LedgerFamily | null {
  const prefix = logicalKey.split(":", 1)[0] ?? "";
  return Object.hasOwn(LEDGER_FAMILIES, prefix) ? (prefix as LedgerFamily) : null;
}

const WITHHELD = "[withheld]";

export const agentLedgerEntrySchema = z.object({
  id: z.string(),
  logicalKey: z.string(),
  family: z.string(),
  kind: z.enum(["fact", "decision", "assumption", "rejected"]),
  claim: z.string(),
  evidence: z.string(),
  impact: z.string(),
  confidence: z.enum(["high", "medium", "low"]),
  confidenceCeiling: z.enum(["medium", "low"]).optional(),
  appliesTo: z.object({ tables: z.array(z.string()), measures: z.array(z.string()) }),
  status: z.enum(["active", "stale"]),
  recordedAt: z.string(),
  requiredChecks: z.array(z.string()).optional(),
  check: z
    .object({
      id: z.string(),
      outcome: z.enum(["passed", "failed", "skipped"]),
      relationship: z.string().optional(),
      applicable: z.boolean().optional(),
      reason: z.string().optional(),
    })
    .optional(),
  document: z
    .object({
      proposalId: z.string(),
      document: z.string(),
      section: z.string(),
      change: z.string(),
      contradicts: z.array(z.string()),
      state: z.string(),
    })
    .optional(),
  hasProof: z.boolean().describe("Measured proof exists; it stays with the customer."),
  withheld: z
    .array(z.enum(["proof", "sample-values", "error-text"]))
    .describe(
      "What was left out of this entry: its proof, values the sample policy withholds, or a failed check's raw error message.",
    ),
});
export type AgentLedgerEntry = z.infer<typeof agentLedgerEntrySchema>;

/**
 * Every customer value the model must not see: the column and finding samples
 * the provider-safe schema drops under the policy, and the values checks
 * recorded (join splits, grain and finding examples), which it never sends,
 * except where the same value is a sample it does send.
 */
export function withheldValues(schema: DiscoveredSchema, policy: SamplePolicy): Set<string> {
  const safe = schemaForAssistant(schema, policy);
  const sent = new Set<string>([
    ...safe.tables.flatMap((table) =>
      table.columns.flatMap((column) => column.stats?.samples ?? []),
    ),
    ...(safe.analysis?.findings ?? []).flatMap((finding) => finding.samples ?? []),
  ]);
  const customer: (string | null | undefined)[] = [
    ...schema.tables.flatMap((table) =>
      table.columns.flatMap((column) => column.stats?.samples ?? []),
    ),
    ...(schema.analysis?.findings ?? []).flatMap((finding) => finding.samples ?? []),
    ...(schema.joinCandidates?.candidates ?? []).flatMap(
      (candidate) => candidate.split?.groups.map((group) => group.value) ?? [],
    ),
    ...[...(schema.grainChecks ?? []), ...(schema.analysis?.findings ?? [])].flatMap(
      (item) => item.examples?.rows.flat() ?? [],
    ),
  ];
  return new Set(
    customer.filter((value): value is string => typeof value === "string" && !sent.has(value)),
  );
}

/**
 * Cuts each withheld value out of text where it stands as a whole token. One
 * pattern for every value, longest first so a longer value wins over its own
 * prefix: a pattern per value costs seconds on a full schema's samples.
 */
function scrubber(withheld: ReadonlySet<string>) {
  const values = [...new Set([...withheld].map((value) => value.trim()))]
    // A single character can't identify anything and would shred ordinary text.
    .filter((value) => value.length >= 2)
    .sort((a, b) => b.length - a.length);
  if (!values.length) return (text: string) => ({ text, changed: false });
  const pattern = new RegExp(
    `(?<![\\p{L}\\p{N}_])(?:${values
      .map((value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
      .join("|")})(?![\\p{L}\\p{N}_])`,
    "gu",
  );
  return (text: string) => {
    const scrubbed = text.replace(pattern, WITHHELD);
    return { text: scrubbed, changed: scrubbed !== text };
  };
}

/**
 * A join candidate that couldn't be measured records why in ClickHouse's or
 * the planner's own words (`join-candidates.ts`), which can quote a value no
 * sample lists. The agent gets a fixed sentence; the stored reason is kept.
 */
const UNMEASURED_JOIN = / No relationship was established\.$/;
const UNMEASURED_JOIN_REASON = "The join couldn't be measured. No relationship was established.";
function withoutJoinErrorText(claim: string): string | null {
  if (!UNMEASURED_JOIN.test(claim)) return null;
  const subject = /^.*?: (?:accepted|rejected|proposed|skipped)\. /.exec(claim)?.[0] ?? "";
  return `${subject}${UNMEASURED_JOIN_REASON}`;
}

/**
 * The ledger for an agent: unknown families, superseded and stale entries are left
 * out (counted), proof and fingerprints are dropped, and withheld values are
 * cut from the text.
 */
export function agentLedger(
  entries: readonly OnboardingEntry[],
  schema: DiscoveredSchema,
  policy: SamplePolicy,
): { entries: AgentLedgerEntry[]; omitted: number } {
  const scrub = scrubber(withheldValues(schema, policy));
  let omitted = 0;
  const vetted = entries.flatMap((entry): AgentLedgerEntry[] => {
    const family = ledgerFamily(entry.logicalKey);
    // A superseded or stale entry was written against an earlier schema (or
    // contract), whose samples the current one may no longer list, so its text
    // can't be scrubbed reliably.
    if (!family || entry.status === "superseded" || entry.status === "stale") {
      omitted++;
      return [];
    }
    const joinClaim = family === "join-candidate" ? withoutJoinErrorText(entry.claim) : null;
    let scrubbedValues = false;
    const text = (value: string) => {
      const result = scrub(value);
      scrubbedValues ||= result.changed;
      return result.text;
    };
    const vettedEntry: AgentLedgerEntry = {
      id: entry.id,
      logicalKey: text(entry.logicalKey),
      family,
      kind: entry.kind,
      claim: text(joinClaim ?? entry.claim),
      evidence: text(entry.evidence),
      impact: text(entry.impact),
      confidence: entry.confidence,
      ...(entry.confidenceCeiling ? { confidenceCeiling: entry.confidenceCeiling } : {}),
      appliesTo: { tables: [...entry.appliesTo.tables], measures: [...entry.appliesTo.measures] },
      status: entry.status,
      recordedAt: entry.recordedAt,
      ...(entry.requiredChecks ? { requiredChecks: [...entry.requiredChecks] } : {}),
      ...(entry.check
        ? {
            check: {
              id: entry.check.id,
              outcome: entry.check.outcome,
              ...(entry.check.relationship ? { relationship: entry.check.relationship } : {}),
              ...(entry.check.applicable !== undefined
                ? { applicable: entry.check.applicable }
                : {}),
              ...(entry.check.reason ? { reason: text(entry.check.reason) } : {}),
            },
          }
        : {}),
      ...(entry.document
        ? {
            document: {
              proposalId: entry.document.proposalId,
              document: text(entry.document.document),
              section: text(entry.document.section),
              change: entry.document.change,
              contradicts: [...entry.document.contradicts],
              state: entry.document.state,
            },
          }
        : {}),
      hasProof: entry.proof !== null && entry.proof !== undefined,
      withheld: [],
    };
    vettedEntry.withheld = [
      ...(vettedEntry.hasProof ? (["proof"] as const) : []),
      ...(scrubbedValues ? (["sample-values"] as const) : []),
      ...(joinClaim !== null ? (["error-text"] as const) : []),
    ];
    return [vettedEntry];
  });
  return { entries: vetted, omitted };
}
