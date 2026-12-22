import type { ProtocolDeploymentContractAnyVersion } from "@hypequery/protocol";
import type { DiscoveredSchema } from "@hypequery/onboard-engine/introspection";
import { protocolTypeOf } from "@hypequery/onboard-engine/field-type";
import { nameParts } from "@hypequery/onboard-engine/name-parts";
import type { SampleWithheld } from "@hypequery/onboard-engine/sample-policy";
import {
  currencyCodes,
  currencyColumn,
  isCurrencyCode,
  sampledValues,
  tenantKeyColumn,
} from "@hypequery/onboard-engine/currency-columns";
import type { NumberFinding } from "./number-findings";

type Dataset = ProtocolDeploymentContractAnyVersion["datasets"][number];
type Measure = Dataset["measures"][number];

/** How answers read an amount in one currency, e.g. €12,044. */
export const moneyExample = (code: string) =>
  new Intl.NumberFormat("en", {
    style: "currency",
    currency: code,
    currencyDisplay: "narrowSymbol",
    maximumFractionDigits: 0,
  }).format(12_044);

/**
 * A tenant-scoped dataset whose bounded check (T1) saw one currency per
 * tenant: every request sums one tenant, so its totals never mix currencies.
 */
export function singleCurrencyPerTenant(
  schema: DiscoveredSchema,
  table: string,
  column: string,
  dataset: Dataset,
) {
  const tenant = tenantKeyColumn(dataset);
  return Boolean(
    tenant &&
    schema.columnSemantics?.observations.some(
      (item) =>
        item.check === "T1" &&
        item.status === "observed" &&
        item.table === table &&
        item.column === column &&
        item.perTenant?.column === tenant &&
        item.perTenant.tenants > 0 &&
        item.perTenant.maxDistinct <= 1,
    ),
  );
}

/** One currency in the column: record it on the money measures; nothing to ask. */
export function oneCurrencyFinding(
  schema: DiscoveredSchema,
  table: string,
  column: string,
  money: readonly { dataset: Dataset; measure: Measure }[],
  withheld?: SampleWithheld,
  /** The business profile records a choice naming the column ("kept as it is"). */
  recorded = false,
): NumberFinding | undefined {
  // The code is a sampled value: never name it where the sample policy withholds the column.
  if (withheld?.(table, column)) return undefined;
  const tableColumn = schema.tables
    .find((item) => item.name === table)
    ?.columns.find((item) => item.name === column);
  const [code, other] = tableColumn ? currencyCodes(sampledValues(schema, table, tableColumn)) : [];
  if (!code || other) return undefined;
  const measures = money
    .filter(({ measure }) => (measure as { currency?: string }).currency !== code)
    .map(({ dataset, measure }) => `${dataset.name}.${measure.name}`);
  if (!measures.length) return undefined;
  const names = measures.join(", ");
  return {
    id: `currency:${table}.${column}`,
    kind: "currency",
    table,
    column,
    measures,
    summary: `\`${column}\` holds one currency, ${code}, so ${names} ${measures.length === 1 ? "is" : "are"} in ${code}.`,
    effect: `Recording ${code} on ${measures.length === 1 ? "it" : "them"} makes answers read ${moneyExample(code)} instead of a plain number.`,
    fix: {
      label: `Record ${code}`,
      request: `${table}.${column} holds one currency, ${code}. Without asking, set currency ${code} and format currency on ${names} with upsert_measure, keeping everything else about each measure as it is.`,
    },
    // A recorded choice stops the question coming back, as for every other finding.
    addressed: recorded,
  };
}

// Name parts of a table of exchange rates, its rate column and its currency columns.
const RATES_TABLE = new Set(["fx", "rate", "rates", "exchange", "forex", "currency", "currencies"]);
const RATE = new Set(["rate", "rates", "fx"]);
const CURRENCY_KEY = new Set([
  "currency",
  "ccy",
  "from",
  "to",
  "base",
  "quote",
  "source",
  "target",
]);

export type RatesTable = {
  readonly table: string;
  readonly rate: string;
  readonly date: string;
  readonly currencies: readonly string[];
  /** The currency rates convert to, when the table says (`to_currency` = EUR, `rate_to_eur`). */
  readonly code?: string;
};

/** A discovered table that looks like exchange rates: currency, rate and date columns. */
export function ratesTable(
  schema: DiscoveredSchema,
  except: string,
  withheld?: SampleWithheld,
): RatesTable | undefined {
  for (const table of schema.tables) {
    if (!table.supported || table.name === except) continue;
    if (!nameParts(table.name).some((part) => RATES_TABLE.has(part))) continue;
    const columns = table.columns.filter((column) => column.supported);
    const rate = columns.find(
      (column) =>
        protocolTypeOf(column.type) === "number" &&
        nameParts(column.name).some((part) => RATE.has(part)),
    );
    const date = columns.find((column) => protocolTypeOf(column.type) === "timestamp");
    const currencies = columns.filter(
      (column) =>
        protocolTypeOf(column.type) === "string" &&
        (nameParts(column.name).some((part) => CURRENCY_KEY.has(part)) ||
          currencyColumn(column, sampledValues(schema, table.name, column))),
    );
    if (!rate || !date || !currencies.length) continue;
    const target = currencies
      .filter(
        (column) =>
          nameParts(column.name).some((part) => ["to", "target", "quote"].includes(part)) &&
          !withheld?.(table.name, column.name),
      )
      .map((column) => currencyCodes(sampledValues(schema, table.name, column)))
      .find((codes) => codes.length === 1)?.[0];
    const named = nameParts(rate.name)
      .map((part) => part.toUpperCase())
      .find((part) => isCurrencyCode(part));
    const code = target ?? named;
    return {
      table: table.name,
      rate: rate.name,
      date: date.name,
      currencies: currencies.map((column) => column.name),
      ...(code ? { code } : {}),
    };
  }
  return undefined;
}

/** With a rates table, setup proposes converting: a ClickHouse view until Core can join rates. */
export function convertChoice(
  rates: RatesTable,
  table: string,
  column: string,
  listed: string,
  count: number,
): Pick<NumberFinding, "ask" | "fix"> {
  const target = rates.code ?? "one currency";
  const convert = `Convert to ${target} with ${rates.table}`;
  return {
    ask: {
      question: `${listed} mix ${count} currencies in \`${column}\`, and \`${rates.table}\` looks like exchange rates. How should totals read?`,
      options: [convert, "Split totals by currency", "Leave as is"],
      recommended: convert,
      explains: {
        [convert]: `The assistant writes a ClickHouse view over ${table} that converts each amount with \`${rates.table}\`, matching \`${column}\` and the day. You run it in ClickHouse and these measures read the view. Converting inside the model itself waits on a hypequery Core update.`,
        "Split totals by currency": `The measures stay the same. Answers give one total per currency and never add currencies together.`,
        "Leave as is": `Totals keep adding currencies together; your choice is noted in Business context.`,
      },
    },
    fix: {
      label: `Convert with ${rates.table}`,
      request: `${listed} mix ${count} currencies in ${table}.${column}, and ${rates.table} looks like exchange rates (rate ${rates.rate}, date ${rates.date}, currency columns ${rates.currencies.join(", ")}). Propose a ClickHouse view over ${table} that joins ${rates.table} on the currency and the day (equal keys only, e.g. LEFT ANY JOIN ${rates.table} AS fx ON fx.<currency column> = ${table}.${column} AND fx.${rates.date} = toDate(<${table} date column>)) and adds each amount converted to ${target}. Show the CREATE VIEW SQL for the member to run in ClickHouse: hypequery doesn't run it, and a measure can't convert against a joined rates table yet. Once the view exists, the datasets can read it with currency ${target} on the converted measures. Until then keep ${table}.${column} as a dimension so totals are split by currency, and record that in the business-profile conventions.`,
    },
  };
}

/** What the split fix adds for currencies: descriptions that keep answers split and labelled. */
export const splitCurrencyRequest = (column: string) =>
  ` Add to each of these measures' descriptions: "Amounts are in several currencies (${column}); split by ${column}. A total across currencies is mixed currencies, not converted."`;
