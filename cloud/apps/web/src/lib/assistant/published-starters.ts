import { isDeploymentEndpointAuthorized } from "@hypequery/deployment";
import { can } from "@/lib/organizations/capabilities";
import type { ProtocolDeploymentContractAnyVersion } from "@hypequery/protocol";
import type { TurnAnswer } from "@hypequery/embed/internal/ui";
import { memberQueryableDatasets } from "@/lib/analyses/member-query";
import type { AnyMeasure } from "@/lib/contracts";

type Dataset = ProtocolDeploymentContractAnyVersion["datasets"][number];

/** A single-number card for one measure over the whole dataset. */
function totalAnswer(dataset: Dataset, measure: Dataset["measures"][number]): TurnAnswer {
  const label = measure.label ?? measure.name;
  return {
    answerId: `published:${dataset.name}:${measure.name}`,
    title: `What is ${label} in ${dataset.name}?`,
    dataset: String(dataset.name),
    query: { dimensions: [], measures: [measure.name], limit: 1 },
    chart: { type: "kpi", y: [measure.name], labels: { [measure.name]: label } },
  };
}

/** The datasets this member can ask about: queryable for them and open to their role. */
function askable(deployment: ProtocolDeploymentContractAnyVersion, role: string) {
  const queryable = new Set(memberQueryableDatasets(deployment, can(role, "data:all-customers")));
  const principal = { roles: [role], scopes: [] };
  return deployment.datasets.filter(
    (dataset) =>
      queryable.has(String(dataset.name)) &&
      isDeploymentEndpointAuthorized(dataset.endpoint, principal),
  );
}

/** A field's name as people read it: its label, else its identifier with spaces. */
const spoken = (field: { readonly name: string; readonly label?: string }) =>
  field.label ?? String(field.name).replaceAll("_", " ");

/**
 * The chat's suggestion chips on Production: questions about this model's
 * own measures, at most one per dataset (a trend when it has a time field,
 * else a breakdown, else the total). Each is sent as written, so it reads as
 * a question someone would ask. Chips that would read the same name their
 * dataset, so each asks about one thing. "What can I ask about?" is the data
 * summary card's (`publishedDataSummary`).
 */
export function publishedStarterChips(
  deployment: ProtocolDeploymentContractAnyVersion,
  role: string,
): { readonly label: string }[] {
  const chips: { label: string; labelInDataset: string }[] = [];
  for (const dataset of askable(deployment, role)) {
    const measure = dataset.measures[0];
    if (!measure) continue;
    const dimension = dataset.dimensions.find(
      (field) => field.groupable && field.type !== "timestamp",
    );
    const question = (subject: string) =>
      dataset.timeField
        ? `${capitalised(subject)} over the last 12 months`
        : dimension
          ? `${capitalised(subject)} by ${spoken(dimension)}`
          : `Total ${subject}`;
    const label = spoken(measure);
    chips.push({
      label: question(label),
      labelInDataset: question(`${label} in ${String(dataset.name).replaceAll("_", " ")}`),
    });
    if (chips.length === 3) break;
  }
  return chips.map(({ label, labelInDataset }) => ({
    label: chips.filter((chip) => chip.label === label).length > 1 ? labelInDataset : label,
  }));
}

/** What the chat's "What's in your data" card says: how many measures, and a few by name. */
export type PublishedDataSummary = {
  readonly measures: number;
  readonly examples: readonly string[];
};

/**
 * The measures this member can ask about, counted and named in plain words,
 * one example per dataset first. Never dataset, table or column names: an
 * Analyst sees the questions, not the model. Null when there is nothing to ask.
 */
export function publishedDataSummary(
  deployment: ProtocolDeploymentContractAnyVersion,
  role: string,
): PublishedDataSummary | null {
  const datasets = askable(deployment, role);
  const measures = datasets.flatMap((dataset): readonly AnyMeasure[] => dataset.measures);
  if (measures.length === 0) return null;
  const firsts = datasets.flatMap((dataset): readonly AnyMeasure[] => dataset.measures.slice(0, 1));
  const examples = [...new Set([...firsts, ...measures].map(spoken))].slice(0, 3);
  return { measures: measures.length, examples };
}

const capitalised = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** Deterministic semantic queries, not generated facts. The answer route rechecks live access. */
export function publishedStarters(
  deployment: ProtocolDeploymentContractAnyVersion,
  role: string,
): TurnAnswer[] {
  const answers: TurnAnswer[] = [];
  const datasets = askable(deployment, role);
  // Prefer different datasets before filling spare cards with another measure or breakdown.
  for (const dataset of datasets) {
    const measure = dataset.measures[0];
    if (!measure) continue;
    answers.push(totalAnswer(dataset, measure));
    if (answers.length === 3) return answers;
  }
  for (const dataset of datasets) {
    for (const measure of dataset.measures.slice(1)) {
      answers.push(totalAnswer(dataset, measure));
      if (answers.length === 3) return answers;
    }
    const measure = dataset.measures[0];
    const dimension = dataset.dimensions.find(
      (field) => field.groupable && field.type !== "timestamp",
    );
    if (!measure || !dimension) continue;
    answers.push({
      answerId: `published:${dataset.name}:${measure.name}:${dimension.name}`,
      title: `How does ${measure.label ?? measure.name} vary by ${dimension.label ?? dimension.name}?`,
      dataset: String(dataset.name),
      query: {
        dimensions: [dimension.name],
        measures: [measure.name],
        orderBy: [{ field: measure.name, direction: "desc" }],
        limit: 10,
      },
      chart: { type: "bar", x: dimension.name, y: [measure.name] },
    });
    if (answers.length === 3) return answers;
  }
  return answers;
}
