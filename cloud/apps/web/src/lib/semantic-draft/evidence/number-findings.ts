import type { ProtocolDeploymentContractAnyVersion } from "@hypequery/protocol";
import type { DiscoveredSchema, DiscoveredTable } from "@hypequery/onboard-engine/introspection";
import { resolveFieldColumn } from "@hypequery/onboard-engine/introspection";
import { nameParts } from "@hypequery/onboard-engine/name-parts";
import { unitRole } from "@hypequery/onboard-engine/column-roles";
import type { BusinessProfile } from "@/lib/semantic-draft/draft/business-profile";
import { sampledValues, currencyColumn } from "@hypequery/onboard-engine/currency-columns";
import type { SampleWithheld } from "@hypequery/onboard-engine/sample-policy";
import type { OnboardingIssue } from "../issues/issues";
import { measureFindingDetail } from "@hypequery/onboard-engine/measure-finding-types";
import { measureFindingChoices, offLiteral } from "../issues/measure-finding-choices";
import { customerScopeFinding } from "./customer-scope";
import {
  convertChoice,
  oneCurrencyFinding,
  ratesTable,
  singleCurrencyPerTenant,
  splitCurrencyRequest,
} from "./currency-findings";

/**
 * A finding that changes a number, with the choice it asks for (B1).
 * Provider-safe: names and counts only, never sampled values or proof.
 */
export type NumberFinding = {
  readonly id: string;
  readonly kind:
    | "internal-rows"
    | "mixed-units"
    | "currency"
    | "versioned"
    | "grain"
    | "customer-scope"
    | "mixed-scale"
    | "snapshot"
    | "flag-rows"
    | "rollup";
  readonly table: string;
  readonly column?: string;
  /** `dataset.measure` names whose numbers it changes. */
  readonly measures: readonly string[];
  /** In plain words, for the member. */
  readonly summary: string;
  readonly effect: string;
  /** The stepper question setup asks; absent when only the app can resolve it or nothing needs choosing (one currency). */
  readonly ask?: {
    readonly question: string;
    readonly options: readonly string[];
    readonly recommended: string;
    /** What each option changes in the model, in a sentence. */
    readonly explains?: Readonly<Record<string, string>>;
    /** What the assistant is asked to do for each option, when it differs from the fix. */
    readonly requests?: Readonly<Record<string, string>>;
  };
  /** The suggested fix, sent to the assistant as a chat request. */
  readonly fix?: { readonly label: string; readonly request: string };
  /** A measure filters on the column, or the business profile records a choice naming it. */
  readonly addressed: boolean;
};

type Dataset = ProtocolDeploymentContractAnyVersion["datasets"][number];

// Own staff, test and demo rows that every count includes unless filtered out.
const INTERNAL_PARTS = new Set([
  "internal",
  "test",
  "demo",
  "sandbox",
  "staff",
  "employee",
  "fake",
  "dummy",
  "qa",
  "seed",
]);
const BOOLEAN = /^(?:Nullable\()?(?:Bool|U?Int8)\b/;
// Name parts of quantities, which a currency column beside them doesn't make money.
const COUNTED = new Set([
  "qty",
  "quantity",
  "count",
  "seats",
  "seat",
  "users",
  "licenses",
  "licences",
  "items",
]);
const counted = (column: string) => nameParts(column).some((part) => COUNTED.has(part));
// Name parts that say a whole number is money (amounts kept in cents, prices in pence).
const MONEY = new Set([
  "amount",
  "amt",
  "price",
  "fare",
  "revenue",
  "cost",
  "fee",
  "fees",
  "charge",
  "total",
  "cents",
  "cent",
  "pence",
  "minor",
  "value",
  "spend",
  "paid",
  "payment",
  "refund",
  "discount",
  "tax",
  "balance",
  "budget",
  "income",
  "profit",
  "margin",
  "sales",
  "gross",
  "net",
  "mrr",
  "arr",
  "gmv",
  "salary",
  "wage",
  "pay",
]);
const WHOLE_NUMBER = /^(?:Nullable\()?(?:LowCardinality\()?U?Int(?:8|16|32|64|128|256)\b/;
/**
 * A column a currency beside it doesn't make money: a quantity by name, or a
 * whole number whose name doesn't say money (`checked_bags` beside `fare` and
 * `currency`). Amounts in cents keep their money name.
 */
const notMoney = (table: DiscoveredTable, column: string) => {
  if (counted(column)) return true;
  const type = table.columns.find((item) => item.name === column)?.type ?? "";
  return WHOLE_NUMBER.test(type) && !nameParts(column).some((part) => MONEY.has(part));
};

function internalFlag(column: DiscoveredTable["columns"][number]) {
  const parts = nameParts(column.name);
  return (
    column.supported &&
    BOOLEAN.test(column.type) &&
    (parts[0] === "is" || /Bool/.test(column.type)) &&
    parts.some((part) => INTERNAL_PARTS.has(part))
  );
}

const measureNames = (
  datasets: readonly Dataset[],
  keep: (measure: Dataset["measures"][number]) => boolean,
) =>
  datasets.flatMap((dataset) =>
    dataset.measures.filter(keep).map((measure) => `${dataset.name}.${measure.name}`),
  );

/** Columns a base measure's fixed filters compare, resolved through dimensions. */
function filteredColumns(dataset: Dataset, measure: Dataset["measures"][number]) {
  if ("kind" in measure) return [];
  return measure.filters.flatMap((filter) =>
    filter.kind === "comparison" && filter.left.kind === "reference"
      ? [resolveFieldColumn(dataset, filter.left.name) ?? filter.left.name]
      : [],
  );
}

/** Everything the member or the assistant recorded in the business profile, as one text. */
function profileText(profile: BusinessProfile) {
  return [
    profile.conventions,
    ...(profile.caveats ?? []),
    ...(profile.glossary ?? []).map((term) => `${term.term} ${term.meaning}`),
    ...(profile.kpis ?? []).map((kpi) => `${kpi.name} ${kpi.definition}`),
  ]
    .filter(Boolean)
    .join("\n");
}

const list = (names: readonly string[]) =>
  names.length <= 3
    ? names.join(", ")
    : `${names.slice(0, 3).join(", ")} and ${names.length - 3} more`;

/** How many distinct units a sample saw: the column check's groups first, then discovery stats. */
function unitCount(schema: DiscoveredSchema, table: DiscoveredTable, column: string) {
  const observed = (schema.columnSemantics?.observations ?? [])
    .filter((item) => item.table === table.name && item.column === column)
    .map((item) =>
      item.check === "M3"
        ? item.groups.filter((group) => group.populatedRows > 0).length
        : item.check === "dictionary"
          ? item.groups.filter((group) => group.value !== null && group.value !== "").length
          : 0,
    );
  const stats = table.columns.find((item) => item.name === column)?.stats?.distinct ?? 0;
  return Math.max(stats, ...observed, 0);
}

export function numberFindings(
  schema: DiscoveredSchema,
  contract: ProtocolDeploymentContractAnyVersion,
  profile: BusinessProfile = {},
  issues: readonly OnboardingIssue[] = [],
  /**
   * For a model provider: columns whose sampled values the sample policy
   * withholds, so no finding names one (a currency code read from them).
   * Members' own views pass nothing and see every finding.
   */
  withheld?: SampleWithheld,
): NumberFinding[] {
  const recorded = profileText(profile);
  const named = (table: string, column: string) => recorded.includes(`${table}.${column}`);
  const findings: NumberFinding[] = [];
  for (const table of schema.tables) {
    const datasets = contract.datasets.filter((dataset) => dataset.source === table.name);
    if (!datasets.length) continue;
    for (const column of table.columns.filter(internalFlag)) {
      // A measured flag finding asks the same question with the rows' share.
      if (issues.some((issue) => issue.id === `flag-rows:${table.name}.${column.name}`)) continue;
      const measures = measureNames(datasets, () => true);
      if (!measures.length) continue;
      const filtered = datasets.every((dataset) =>
        dataset.measures.every((measure) =>
          filteredColumns(dataset, measure).includes(column.name),
        ),
      );
      const off = /Bool/.test(column.type) ? "false" : "0";
      findings.push({
        id: `internal-rows:${table.name}.${column.name}`,
        kind: "internal-rows",
        table: table.name,
        column: column.name,
        measures,
        summary: `Numbers on ${table.name} include rows marked \`${column.name}\`, such as your own staff or test data.`,
        effect: `${list(measures)} count${measures.length === 1 ? "s" : ""} these rows too.`,
        ask: {
          question: `Should numbers on ${table.name} include rows marked \`${column.name}\` (your own staff or test data)?`,
          options: ["Exclude them", "Include them"],
          recommended: "Exclude them",
          explains: {
            "Exclude them": `Adds the filter \`${column.name} = ${off}\` to every measure on ${table.name}, so counts and totals leave these rows out.`,
            "Include them": `Measures stay as they are and keep counting these rows; your choice is noted in Business context.`,
          },
        },
        fix: {
          label: "Exclude these rows",
          request: `Exclude rows where ${table.name}.${column.name} is true from every measure on ${table.name} (a fixed filter ${column.name} = ${off}), then record in the business-profile caveats that ${table.name}.${column.name} rows are excluded.`,
        },
        addressed: filtered || named(table.name, column.name),
      });
    }
    for (const column of table.columns.filter((item) => item.supported)) {
      // Currencies by name or by their values (`ccy` holding EUR, USD); other units by name.
      const unit = unitRole(column.name)
        ? (nameParts(column.name).find((part) => unitRole(part)) ?? "unit")
        : currencyColumn(column, sampledValues(schema, table.name, column))
          ? "currency"
          : null;
      if (!unit) continue;
      const count = unitCount(schema, table, column.name);
      const money = (dataset: Dataset) =>
        dataset.measures
          .filter(
            (measure) =>
              !("kind" in measure) &&
              ["sum", "avg"].includes(measure.aggregation) &&
              !(
                unit === "currency" &&
                notMoney(table, resolveFieldColumn(dataset, measure.field) ?? measure.field)
              ),
          )
          .map((measure) => ({ dataset, measure }));
      if (unit === "currency" && count === 1) {
        const one = oneCurrencyFinding(
          schema,
          table.name,
          column.name,
          datasets.flatMap(money),
          withheld,
          named(table.name, column.name),
        );
        if (one) findings.push(one);
        continue;
      }
      if (count < 2) continue;
      // Tenant-scoped datasets whose tenants each use one currency never sum across currencies.
      const measures = datasets
        .filter(
          (dataset) =>
            unit !== "currency" ||
            !singleCurrencyPerTenant(schema, table.name, column.name, dataset),
        )
        .flatMap(money)
        .map(({ dataset, measure }) => `${dataset.name}.${measure.name}`);
      if (!measures.length) continue;
      const rates = unit === "currency" ? ratesTable(schema, table.name, withheld) : undefined;
      const plural = unit === "currency" ? "currencies" : `${unit}s`;
      const picked = datasets.some((dataset) =>
        dataset.measures.some((measure) => filteredColumns(dataset, measure).includes(column.name)),
      );
      findings.push({
        id: `mixed-units:${table.name}.${column.name}`,
        kind: "mixed-units",
        table: table.name,
        column: column.name,
        measures,
        summary: `${list(measures)} add${measures.length === 1 ? "s" : ""} up ${count} ${plural} (\`${column.name}\`) as if they were one.`,
        effect: `A total across ${plural} isn't a meaningful number unless it is split by ${unit}.`,
        ask: {
          question: `${list(measures)} mix${measures.length === 1 ? "es" : ""} ${count} ${plural} in \`${column.name}\`. How should totals read?`,
          options: [`Split totals by ${unit}`, `Pick one ${unit}`, "Leave as is"],
          recommended: `Split totals by ${unit}`,
          explains: {
            [`Split totals by ${unit}`]: `The measures stay the same. \`${column.name}\` stays a dimension and a convention says these totals are always shown per ${unit}, so answers give one total for each ${unit}.`,
            [`Pick one ${unit}`]: `Adds a filter so these measures count one ${unit} only; the assistant asks which. Rows in other ${plural} are left out.`,
            "Leave as is": `Totals keep adding ${plural} together; your choice is noted in Business context.`,
          },
        },
        fix: {
          label: `Split by ${unit}`,
          request: `${list(measures)} mix ${count} ${plural} in ${table.name}.${column.name}. Keep ${column.name} as a dimension so answers split these totals by it, and record in the business-profile conventions that ${table.name}.${column.name} totals are split by ${unit}, never added across.${unit === "currency" ? splitCurrencyRequest(column.name) : ""}`,
        },
        ...(rates ? convertChoice(rates, table.name, column.name, list(measures), count) : {}),
        addressed: picked || named(table.name, column.name),
      });
    }
  }
  // Mixed scales, snapshot tables and flag columns, measured on the selected tables.
  for (const issue of issues) {
    const detail = measureFindingDetail(issue);
    if (!detail || !issue.measures.length) continue;
    const choices = measureFindingChoices(issue, issue.measures, offLiteral(schema, issue))!;
    const ranges = detail.kind === "mixed-scale" ? detail.ranges.slice(0, 3) : [];
    findings.push({
      id: issue.id,
      kind: issue.kind as NumberFinding["kind"],
      table: issue.table,
      ...(issue.column ? { column: issue.column } : {}),
      measures: issue.measures,
      summary:
        detail.kind === "mixed-scale" && ranges.length
          ? `${list(issue.measures)} mix${issue.measures.length === 1 ? "es" : ""} ${ranges.map(([min, max]) => `${min}–${max}`).join(" and ")} scales (${detail.split.table}.${detail.split.column}).`
          : issue.finding,
      effect: issue.effect,
      ask: {
        question: choices.question,
        options: choices.options,
        recommended: choices.recommended,
        explains: choices.explains,
        requests: choices.requests,
      },
      fix: { label: choices.recommended, request: choices.requests[choices.recommended]! },
      addressed: Boolean(issue.resolution) || named(issue.table, issue.column ?? ""),
    });
  }
  // Versioned rows and repeated keys still change totals on datasets that read raw rows.
  for (const issue of issues) {
    if ((issue.kind !== "versioned" && issue.kind !== "grain") || issue.resolution) continue;
    const raw = contract.datasets.filter(
      (dataset) => dataset.source === issue.table && !dataset.rowResolution,
    );
    const measures = measureNames(raw, () => true);
    if (!measures.length) continue;
    findings.push({
      id: `${issue.kind}:${issue.table}`,
      kind: issue.kind,
      table: issue.table,
      measures,
      summary: issue.finding,
      effect: issue.effect,
      addressed: false,
    });
  }
  // Who can see which rows: asked once when datasets share a customer column.
  const scope = customerScopeFinding(schema, contract, named);
  if (scope) findings.push(scope);
  return findings;
}
