// No imports: shared by server checks and browser components.

/**
 * Findings no answer can change until Core reads resolved rows or merges
 * stored aggregates. They are shown as "not included yet", not asked.
 */
const NEEDS_CORE: Readonly<Record<string, string>> = {
  versioned:
    "keeps several versions of each record, and I can't pick the latest one yet, so its totals would count old versions",
  grain:
    "repeats records in a way I can't resolve yet, so its totals would count some records more than once",
  "aggregate-state":
    "stores pre-calculated results that I can't combine yet, so counting its rows wouldn't count real events",
};
export const needsCore = (kind: string) => kind in NEEDS_CORE;
export const notIncludedReason = (kind: string) => NEEDS_CORE[kind];
