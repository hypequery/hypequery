// Shared by server checks and browser components: no server imports.
import type { ProtocolDeploymentContractAnyVersion } from "@hypequery/protocol";
import type { FirstPassFinding } from "@hypequery/onboard-engine/first-pass";
import {
  measureFindingDetail,
  spoken,
  type MeasureFindingDetail,
} from "@hypequery/onboard-engine/measure-finding-types";

type Dataset = ProtocolDeploymentContractAnyVersion["datasets"][number];
type Measure = Dataset["measures"][number];

/** A finding's choices: what each option does, as a request to the assistant. */
export type MeasureFindingChoices = {
  readonly question: string;
  readonly options: readonly string[];
  readonly recommended: string;
  readonly explains: Readonly<Record<string, string>>;
  readonly requests: Readonly<Record<string, string>>;
};

/** A dataset field's column: its dimension's column, or the field itself. */
function columnOf(dataset: Dataset, field: string) {
  const dimension = dataset.dimensions.find((item) => item.name === field);
  if (!dimension) return field;
  return dimension.source.kind === "column" ? dimension.source.column : null;
}
/** Columns (or `relationship.field` names) a base measure's fixed filters compare. */
function filtered(dataset: Dataset, measure: Measure) {
  if ("kind" in measure) return [];
  return measure.filters.flatMap((filter) =>
    filter.kind === "comparison" && filter.left.kind === "reference"
      ? [columnOf(dataset, filter.left.name) ?? filter.left.name]
      : [],
  );
}

/** `dataset.measure` names whose numbers a finding changes, in the current draft. */
export function affectedMeasures(
  finding: FirstPassFinding,
  contract: ProtocolDeploymentContractAnyVersion,
): string[] {
  const detail = measureFindingDetail(finding);
  if (!detail) return [];
  return contract.datasets
    .filter((dataset) => dataset.source === finding.table)
    .flatMap((dataset) =>
      dataset.measures
        .filter((measure) => affects(detail, dataset, measure))
        .map((measure) => `${dataset.name}.${measure.name}`),
    );
}

function affects(detail: MeasureFindingDetail, dataset: Dataset, measure: Measure) {
  if ("kind" in measure) return false;
  const column = columnOf(dataset, measure.field);
  const filters = filtered(dataset, measure);
  switch (detail.kind) {
    case "mixed-scale": {
      const split = detail.split.via
        ? `${detail.split.via.relationship ?? ""}.${detail.split.column}`
        : detail.split.column;
      if (filters.includes(split)) return false;
      return detail.ranges.length
        ? column === detail.column && ["avg", "sum"].includes(measure.aggregation)
        : column === detail.column || filters.includes(detail.column);
    }
    case "snapshot":
      return column === detail.column && measure.aggregation === "sum";
    case "flag-rows":
      return detail.parent ? true : !filters.includes(detail.column);
    case "rollup":
      return true;
  }
}

const listed = (names: readonly string[], fallback: string) =>
  !names.length
    ? fallback
    : names.length <= 3
      ? names.join(", ")
      : `${names.slice(0, 3).join(", ")} and ${names.length - 3} more`;

/** The question, options and what each does, for one measure finding. */
export function measureFindingChoices(
  finding: FirstPassFinding,
  measures: readonly string[],
  /** The flag column's "false" literal: `false` for Bool, `0` for UInt8. */
  off = "false",
): MeasureFindingChoices | undefined {
  const detail = measureFindingDetail(finding);
  if (!detail) return undefined;
  const table = finding.table;
  const record = (what: string) => `record in the business-profile ${what}`;
  const question = finding.question ?? finding.finding;
  if (detail.kind === "rollup") {
    const { source, view, versioned } = detail;
    const instead = `Use ${source} instead`;
    const names = listed(measures, `the measures on ${table}`);
    const again = versioned ? ` and counts every corrected version of a ${source} row again` : "";
    return {
      question,
      options: [instead, "Keep both"],
      recommended: instead,
      explains: {
        [instead]: `Numbers are built from ${source}'s own rows, and ${table} is left out of the model.`,
        "Keep both": `Both tables stay in the model; your choice is noted in Business context.`,
      },
      requests: {
        [instead]: `${table} is filled from ${source} by the materialized view ${view}, so it repeats ${source}'s rows${again}. Leave ${table} out of the model: remove ${names} and any dataset over ${table}, and build the same numbers on the dataset over ${source} (add it if the draft doesn't have one). Then ${record("conventions")} that ${table} is a rollup of ${source} and its numbers are read from ${source}.`,
        "Keep both": `Keep ${names}, and ${record("caveats")} that ${table} is filled from ${source} by ${view}${again ? `, so it counts corrected ${source} rows again,` : ""} and was kept as it is.`,
      },
    };
  }
  const at = `${table}.${detail.column}`;
  const names = listed(measures, `the measures over ${at}`);
  if (detail.kind === "mixed-scale") {
    const split = detail.split;
    const label = spoken(split.column);
    const where = `${split.table}.${split.column}`;
    const separate = `Separate measure per ${label}`;
    const by = `Split by ${label}`;
    const values = split.values?.length ? ` (${split.values.join(", ")})` : "";
    const path = split.via
      ? (split.via.relationship ??
        `a belongsTo relationship ${table}.${split.via.from} → ${split.via.table}.${split.via.to}`)
      : undefined;
    const dimension = path
      ? `Add ${path} if the draft doesn't have it, and expose ${where} as a dimension reached through it.`
      : `Keep ${split.column} as a dimension.`;
    const note = `Add to each measure's description: "Mixes ${label} values; split by ${label}."`;
    return {
      question,
      options: [separate, by, "Leave as is"],
      recommended: separate,
      explains: {
        [separate]: path
          ? `Each ${label} gets its own measure, so no number mixes them. Until a measure's filter can use a field of ${split.table} (a hypequery Core update), answers are split by ${label} instead.`
          : `Each ${label} gets its own measure, filtered on \`${split.column}\`, so no number mixes them.`,
        [by]: `The measures stay as they are, and answers always show one number per ${label}.`,
        "Leave as is": "Numbers keep mixing them; your choice is noted in Business context.",
      },
      requests: {
        [separate]: path
          ? `${names} mix ${label} values (${where}). ${dimension} A fixed measure filter can't reach ${where} through a relationship yet, so for now keep one measure. ${note} Then ${record("conventions")} that ${at} is reported per ${label}, with one measure per ${label}${values} once measure filters can use relationship fields.`
          : `${names} mix ${label} values (${where}). Replace each with one measure per ${label}${values}: the same aggregation over ${at} with a fixed filter ${split.column} = '<value>', named after the value, skipping values with no rows. ${dimension} Then ${record("conventions")} that ${at} is reported per ${label}, never across them.`,
        [by]: `Keep ${names}. ${dimension} ${note} Then ${record("conventions")} that ${at} is always split by ${label}.`,
        "Leave as is": `Leave ${names} as they are, and ${record("caveats")} that ${at} mixes ${label} values (${where}) and was kept as it is.`,
      },
    };
  }
  if (detail.kind === "snapshot") {
    const { entity, date } = detail;
    const period = spoken(date);
    return {
      question,
      options: ["Latest period", "Average over the period", "Add up (it's a flow)"],
      recommended: "Latest period",
      explains: {
        "Latest period": `Reads the value at the latest ${period} instead of adding ${period}s together. Read it per ${spoken(entity)}: across them it gives the latest row's value.`,
        "Average over the period": `Averages the ${period}ly values over the period, per ${spoken(entity)} and ${period}.`,
        "Add up (it's a flow)": `Keeps adding the values up; right only if each ${period}'s value is new activity, not a level.`,
      },
      requests: {
        "Latest period": `${at} is a level recorded once per ${entity} per ${date}. Change ${names} from sum to argMax (aggregation argMax, column ${detail.column}, arg_column ${date}; argMax measures take no filters), so it reads the value at the latest ${date}. Say in the description that it is the latest ${period}'s ${spoken(detail.column)}, best read per ${entity}. Then ${record("conventions")} that ${at} is a snapshot per ${entity} and ${date}, never summed across ${date}.`,
        "Average over the period": `${at} is a level recorded once per ${entity} per ${date}. Change ${names} from sum to avg over ${detail.column}, and say in the description that it is the average per ${entity} per ${date} over the period. Then ${record("conventions")} that ${at} is a snapshot per ${entity} and ${date}, never summed across ${date}.`,
        "Add up (it's a flow)": `Keep ${names} as sums, and ${record("caveats")} that ${at} is a flow per ${date}, so adding it up across ${date}s is intended.`,
      },
    };
  }
  const parent = detail.parent;
  if (parent) {
    const marked = `${parent.table}.${parent.column}`;
    return {
      question,
      options: ["Exclude them", "Include them"],
      recommended: "Exclude them",
      explains: {
        "Exclude them": `I write a ClickHouse view over ${table} that leaves them out; you run it and the measures read the view. Filtering them inside the model waits on a hypequery Core update.`,
        "Include them": `Measures keep counting them; your choice is noted in Business context.`,
      },
      requests: {
        "Exclude them": `${table} rows that belong to ${parent.table} rows marked ${parent.column} (through ${at} → ${parent.table}.${parent.link.to}) are still counted by ${names}. A fixed measure filter can't reach ${marked} through a relationship yet. Propose a ClickHouse view over ${table} that keeps only rows whose ${detail.column} is not in (SELECT ${parent.link.to} FROM ${parent.table} WHERE ${parent.column}), and show the CREATE VIEW SQL for the member to run in ClickHouse; the datasets can read the view once it exists. Until then ${record("caveats")} that ${at} rows on excluded ${marked} rows are still counted.`,
        "Include them": `Leave them in, and ${record("caveats")} that ${at} rows on ${marked} rows were reviewed and are kept.`,
      },
    };
  }
  return {
    question,
    options: ["Exclude them", "Include them"],
    recommended: "Exclude them",
    explains: {
      "Exclude them": `Adds the filter \`${detail.column} = ${off}\` to every measure on ${table}, so counts and totals leave these rows out.`,
      "Include them": `Measures keep counting these rows; your choice is noted in Business context.`,
    },
    requests: {
      "Exclude them": `Exclude rows where ${at} is true from ${names} (a fixed filter ${detail.column} = ${off}; argMax and argMin measures can't take filters, so say in their descriptions that they include these rows), then ${record("caveats")} that ${at} rows are excluded.`,
      "Include them": `Leave ${at} rows in ${names}, and ${record("caveats")} that ${at} was reviewed and its rows are kept.`,
    },
  };
}

/** A flag column's "not flagged" literal, from the discovered column type. */
export function offLiteral(
  schema: {
    readonly tables: readonly {
      name: string;
      columns: readonly { name: string; type: string }[];
    }[];
  },
  finding: FirstPassFinding,
) {
  const type = schema.tables
    .find((table) => table.name === finding.table)
    ?.columns.find((column) => column.name === finding.column)?.type;
  return !type || /Bool/.test(type) ? "false" : "0";
}

/** The option an answer picked: approve and "decide later" take the suggestion, reject its text. */
export function chosenOption(
  choices: MeasureFindingChoices,
  answer: { answer: "approve" | "reject" | "later"; text?: string },
) {
  if (answer.answer !== "reject") return choices.recommended;
  const text = answer.text?.trim().toLowerCase();
  return choices.options.find((option) => option.toLowerCase() === text);
}

/**
 * A child table's flag finding (comments → responses.is_test) is a question
 * only once its parent's rows are excluded: by an answer, or by a filter in the draft.
 */
export function parentExcluded(
  finding: FirstPassFinding,
  contract: ProtocolDeploymentContractAnyVersion,
  resolutions: readonly { issueId: string; answer: string; alternative?: string }[],
) {
  const parent = measureFindingDetail(finding);
  if (parent?.kind !== "flag-rows" || !parent.parent) return true;
  const { table, column } = parent.parent;
  const answer = [...resolutions]
    .reverse()
    .find((item) => item.issueId === `flag-rows:${table}.${column}`);
  if (answer)
    return (
      answer.answer !== "reject" || answer.alternative?.trim().toLowerCase() === "exclude them"
    );
  return contract.datasets.some(
    (dataset) =>
      dataset.source === table &&
      dataset.measures.some((measure) => filtered(dataset, measure).includes(column)),
  );
}
