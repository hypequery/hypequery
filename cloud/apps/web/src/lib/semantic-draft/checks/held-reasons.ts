type ReasonCopy = {
  /** Matches the engine's held reason ("<check>: <check's reason>"). */
  readonly match: RegExp;
  /** A few words, shown wherever the reason is listed; measures are grouped by it. */
  readonly text: string;
  /** More, in a tooltip: why, and what to do when the member can act. */
  readonly detail?: string;
  /** The check didn't finish: running it again may settle it. */
  readonly retry?: true;
  /** Where the member can act on it, shown beside the reason. */
  readonly link?: { readonly href: string; readonly label: string };
};

const ACCEPT = "Accept it if you've checked the number another way.";
const RETRY = "Check again to run it.";
const ASK = "Check again; if it repeats, ask the assistant to look at the measure.";

/**
 * Why the app couldn't verify a measure, in the member's words. The first match
 * wins, so specific causes come before general ones (a J1 cell's own reason
 * before "J1 …"). `$1` is the pattern's first group.
 */
const COPY: readonly ReasonCopy[] = [
  // The check hit one of its caps; the engine names which, and so does the screen.
  {
    match:
      /Too large to check: (?:the table or query exceeds the memory limit|it needs more than the \d+ MiB of memory)/,
    text: "Too much memory to check",
    detail: `Checking it needs more memory than an onboarding check may use. ${ACCEPT}`,
  },
  {
    match: /Too large to check: it runs longer than/,
    text: "Took too long to check",
    detail: `Checking it takes longer than an onboarding check may run. ${ACCEPT}`,
  },
  {
    match: /Too large to check|exceeds the verification read limits/,
    text: "Too much data to check",
    detail: `Checking it would read more rows than a check may. ${ACCEPT}`,
  },
  // Nothing to compare, or no second way to calculate it.
  {
    match: /nothing to cross-check/,
    text: "No values to compare yet",
    detail: `The rows checked had no values for this measure, so there was nothing to cross-check. ${ACCEPT}`,
  },
  {
    match: /Too few distinct rows/,
    text: "Too few rows to cross-check",
    detail: `There aren't enough rows to work out the total a second way. ${ACCEPT}`,
  },
  {
    match: /has no rows this measure counts/,
    text: "No rows yet",
    detail: "Its table has no rows for this measure yet, so there was nothing to check.",
  },
  {
    match: /stores aggregate states, which only a merge measure reads/,
    text: "Pre-aggregated table",
    detail:
      "Its table stores pre-aggregated values, which only a merge measure reads correctly. Ask the assistant to make it a merge measure.",
  },
  {
    match: /merge measure reads stored aggregate states; this source has none/,
    text: "No pre-aggregated values",
    detail: "It reads pre-aggregated values, but its table doesn't store any.",
  },
  {
    match:
      /stored states need a tenant-specific|merge measure with filters|no state function to check/,
    text: "Pre-aggregated values",
    detail: `Pre-aggregated values read this way can't be checked independently yet. ${ACCEPT}`,
  },
  {
    match: /This aggregation (?:has no independent route|needs a dedicated verifier)/,
    text: "No second way to calculate",
    detail: `There's no independent check for this kind of aggregation, such as a percentile, yet. ${ACCEPT}`,
  },
  {
    match: /This table's engine has no independent route|This engine needs a dedicated verifier/,
    text: "Table type can't be checked",
    detail: `There's no independent way to read this kind of table yet. ${ACCEPT}`,
  },
  {
    match: /(?:Derived|Nested|Total) measures need/,
    text: "Calculated from other measures",
    detail: `Measures built on other measures aren't checked independently yet. ${ACCEPT}`,
  },
  {
    match: /(?:Window|Shift) measures need/,
    text: "Calculated over time from another measure",
    detail: `Rolling windows and period shifts aren't checked independently yet. ${ACCEPT}`,
  },
  {
    match: /(?:SQL measures|Computed fields) need a separate verifier/,
    text: "Uses custom SQL",
    detail: `Custom SQL can't be checked independently yet. ${ACCEPT}`,
  },
  {
    match: /Unsupported filter operator/,
    text: "Filter can't be checked",
    detail: `One of its filters can't be checked independently yet. ${ACCEPT}`,
  },
  {
    match: /Without a version column/,
    text: "Row versions can't be checked",
    detail: `Its table keeps several versions of each row without a version column, so there's no second way to count it. ${ACCEPT}`,
  },
  {
    match: /No independent second route/,
    text: "No second way to calculate",
    detail: `There's no independent check for this measure yet. ${ACCEPT}`,
  },
  // Checking within one customer.
  {
    match: /Tenant-scoped joins need/,
    text: "Joins customer-scoped data",
    detail: `Its own table isn't scoped to customers, but the table it joins is, so there's no single customer to check it within. ${ACCEPT}`,
  },
  {
    match: /tenant key needs a plain column/,
    text: "Customer key isn't a column",
    detail:
      "Checks run within one customer through a plain customer column, and this key isn't one.",
  },
  {
    match: /tenant column was not discovered/,
    text: "Customer column not found",
    detail: "The customer column to check within wasn't found. Rescan tables, then check again.",
  },
  {
    match: /no tenant values to check within/,
    text: "No customer values",
    detail: "No rows have a customer value, so there was no customer to check within.",
  },
  {
    match: /No tenant could be picked/,
    text: "Couldn't pick a customer to check",
    detail:
      "Checks run inside one customer's rows. Which customers exist couldn't be read this time, usually because ClickHouse was slow or busy. Check again to retry.",
    retry: true,
  },
  {
    match: /^S1: Required independent proof is missing/,
    text: "Customer scoping not checked",
    retry: true,
    detail: `Not yet checked that every row it counts belongs to a customer. ${RETRY}`,
  },
  // The check didn't finish: running it again may.
  {
    match: /budget exhausted/,
    text: "Checks ran out of time",
    retry: true,
    detail: `The checks ran out of time before reaching this one. ${RETRY}`,
  },
  {
    match: /could not be reached/,
    text: "Lost connection to ClickHouse",
    retry: true,
    detail: `The connection to ClickHouse dropped during the checks. ${RETRY}`,
  },
  {
    match: /rejected the check query \(error (\d+)\)/,
    text: "ClickHouse error $1",
    retry: true,
    detail: `ClickHouse returned error $1 for the check query. ${ASK}`,
  },
  {
    match: /couldn't read as one number|incomplete\/non-numeric/,
    text: "Unexpected check result",
    retry: true,
    detail: `The check ran, but its result wasn't a single number. ${ASK}`,
  },
  {
    match: /could not run|Query refused/,
    text: "Check didn't finish",
    retry: true,
    detail: RETRY,
  },
  {
    // An upload project's reader is hypequery's: nothing for the member to apply.
    match: /hosted store isn't limiting/,
    text: "Checks paused on our side",
    detail:
      "hypequery's hosted store isn't limiting this project's queries yet, so checks don't run. That's ours to fix; confirm the measure if it looks right.",
  },
  {
    match: /settings profile sets no time/,
    text: "No limits on your ClickHouse profile",
    detail:
      "Your ClickHouse user's settings profile sets no limits, so checks don't run on it. Run the recommended settings profile in ClickHouse; Settings › Connection shows the statement.",
    link: { href: "/settings/clickhouse", label: "Settings › Connection" },
  },
  // The check ran and found a problem.
  {
    match: /verification routes disagree/,
    text: "Two calculations disagree",
    detail:
      "It was calculated two ways and the totals differ. Ask the assistant to fix its definition.",
  },
  {
    match: /join changes the measure total or multiplies its base rows/,
    text: "Join changes the total",
    detail: "Joining another dataset changes its total or repeats rows, so the join is held.",
  },
  // Joins and dependencies.
  {
    match: /Relationship (\w+) has no current passed row fan-out proof/,
    text: "Join to $1 not checked",
    retry: true,
    detail: `Not yet checked that joining $1 keeps the total right. ${RETRY}`,
  },
  {
    match: /^J1 /,
    text: "Join not checked",
    retry: true,
    detail: `Not yet checked that joining another dataset keeps the total right. ${RETRY}`,
  },
  { match: /Depends on held measure (\w+\.\w+)/, text: "Uses unverified $1" },
  {
    match: /Required independent proof is missing/,
    text: "Not checked yet",
    detail: RETRY,
    retry: true,
  },
];

const fill = (template: string, match: RegExpExecArray) => template.replace(/\$1/g, match[1] ?? "");
const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** Each brief text as a pattern, so a listed reason finds its copy again. */
const BY_TEXT = COPY.map((copy) => ({
  copy,
  pattern: new RegExp(`^${escape(copy.text).replace("\\$1", "(.+?)")}$`),
}));
const copyOf = (text: string) => {
  const brief = text.replace(/\.$/, "");
  for (const { copy, pattern } of BY_TEXT) {
    const match = pattern.exec(brief);
    if (match) return { copy, match };
  }
  return undefined;
};

/** A held reason in a few words; reasons nothing here knows keep their wording. */
export function plainHeldReason(reason: string): string {
  for (const copy of COPY) {
    const match = copy.match.exec(reason);
    if (match) return fill(copy.text, match);
  }
  return reason.replace(/^(?:[MSJG]\d)(?: [\w-]+)?: /, "");
}

/** The tooltip for a brief reason: why, and what to do. */
export function heldReasonDetail(text: string): string | undefined {
  const found = copyOf(text);
  return found?.copy.detail ? fill(found.copy.detail, found.match) : undefined;
}

/** Where the member can act on a brief reason, if anywhere. */
export function heldReasonLink(text: string) {
  return copyOf(text)?.copy.link;
}

/** A brief reason a fresh check run may settle (it didn't finish), rather than a change. */
export const retryableReason = (text: string) => Boolean(copyOf(text)?.copy.retry);

export type HeldMeasure = {
  readonly dataset: string;
  readonly measure: string;
  readonly reasons: readonly string[];
};

/** Measures grouped by their first plain reason, largest group first. */
export function heldGroups(measures: readonly HeldMeasure[]) {
  const groups = new Map<string, HeldMeasure[]>();
  for (const item of measures) {
    const reason = plainHeldReason(item.reasons[0] ?? "");
    groups.set(reason, [...(groups.get(reason) ?? []), item]);
  }
  return [...groups]
    .map(([reason, items]) => ({ reason, measures: items }))
    .sort((a, b) => b.measures.length - a.measures.length);
}
