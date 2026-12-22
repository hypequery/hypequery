import { tupleElementColumns } from "@hypequery/onboard-engine/tuple-elements";
import type { ProtocolDeploymentContractAnyVersion } from "@hypequery/protocol";
import type { DiscoveredSchema } from "@hypequery/onboard-engine/introspection";
import type { JoinCheck } from "@hypequery/onboard-engine/join-check";
import { candidateEvidence, relationshipRefusal } from "./relationship-guard";
import { suggestDatasetFields } from "../contract/field-suggestions";
import { measureEditOf } from "../contract/measure-input";
import { dimensionEditOf } from "../contract/dimension-input";
import {
  gateCopy,
  gateProtocol,
  gateSchemaReferences,
  mergeStateOf,
  staticGates,
  type GateIssue,
  type GateResult,
} from "../checks/gates";
import type { BusinessProfile } from "../draft/business-profile";
import {
  DATASET_EDITS,
  buildDataset,
  compact,
  editDataset,
  replaceDataset,
  unique,
} from "./dataset-tool-edits";
import { TOOL_INPUTS, type SemanticDraftToolName, type ToolInput } from "./tool-inputs";
import {
  type DraftContract,
  type DraftDataset,
  isBaseMeasure,
  upgradeContract2To3,
} from "@/lib/contracts";

// Call sites move to the new homes gradually.
export { EMPTY_CONTRACT } from "../contract/draft-contract";
export { SEMANTIC_DRAFT_TOOLS } from "./tool-schemas";
export { withEndpointPaths } from "@hypequery/onboard-engine/endpoint-paths";
export type { BusinessProfile } from "../draft/business-profile";
export type { SemanticDraftToolName } from "./tool-inputs";

export type ToolOutcome = {
  /** The draft after the call; unchanged unless the call applied. */
  readonly contract: ProtocolDeploymentContractAnyVersion;
  /** Whether the contract changed and should be saved. */
  readonly changed: boolean;
  /** Set when the call changed the business profile, which the caller saves. */
  readonly profile?: BusinessProfile;
  /** JSON text for the `tool_result` block. */
  readonly content: string;
  readonly isError: boolean;
};

function failure(contract: ProtocolDeploymentContractAnyVersion, error: unknown): ToolOutcome {
  return { contract, changed: false, content: JSON.stringify({ error }), isError: true };
}

function summarize(gates: GateResult[]) {
  return gates.map(({ gate, ok, issues }) => ({ gate, ok, issues }));
}

/**
 * Gate 2 issues the edit introduced anywhere in the contract, matched by
 * dataset name so a reordered list is not a change. Problems that were already
 * there (say, a column dropped since the last scan) don't block an edit; they
 * still block publishing. An edit to one dataset can break another's join, so
 * every dataset is compared.
 */
function newReferenceIssues(
  before: ProtocolDeploymentContractAnyVersion,
  after: ProtocolDeploymentContractAnyVersion,
  schema: DiscoveredSchema,
): GateIssue[] {
  const keyed = (contract: ProtocolDeploymentContractAnyVersion) =>
    gateSchemaReferences(contract, schema).issues.map((issue) => ({
      issue,
      key: `${issue.path.replace(
        /^\$\.datasets\[(\d+)\]/,
        (_, index: string) => contract.datasets[Number(index)]?.name ?? index,
      )}\n${issue.message}`,
    }));
  const known = new Set(keyed(before).map(({ key }) => key));
  return keyed(after)
    .filter(({ key }) => !known.has(key))
    .map(({ issue }) => issue);
}

/**
 * Applies one tool call to the draft. Pure: the caller saves `contract` when
 * `changed`. A change applies only if the result passes gate 1 (protocol) and
 * adds no gate 2 (schema reference) issue to the dataset it touched; otherwise
 * the model gets the reasons as an error.
 * Gate 4 needs ClickHouse, so `check_gates` reports gates 1–3 only. The
 * business profile is passed in and returned the same way, outside the contract.
 */
export function applyTool(
  name: string,
  input: unknown,
  current: ProtocolDeploymentContractAnyVersion,
  schema: DiscoveredSchema,
  profile: BusinessProfile = {},
  /** check_join results from this turn; measured join candidates are read from the schema. */
  options: { joinChecks?: readonly JoinCheck[] } = {},
): ToolOutcome {
  // Edited in the contract 3 shape drafts use (decision 0014 as amended).
  const contract = upgradeContract2To3(current);
  if (!(name in TOOL_INPUTS)) return failure(contract, `Unknown tool "${name}".`);
  const parsed = TOOL_INPUTS[name as SemanticDraftToolName].safeParse(input);
  if (!parsed.success) {
    return failure(
      contract,
      parsed.error.issues.map((issue) => `${issue.path.join(".") || "input"}: ${issue.message}`),
    );
  }

  const find = (dataset: string) => contract.datasets.find((item) => item.name === dataset);
  let next: DraftContract;
  /** The dataset the edit changed, or null when it only removed one. */
  let touched: string | null = null;

  if (DATASET_EDITS.has(name as SemanticDraftToolName)) {
    const data = parsed.data as { dataset: string };
    const dataset = find(data.dataset);
    if (!dataset) return failure(contract, `No dataset "${data.dataset}".`);
    const edited = editDataset(
      name as SemanticDraftToolName,
      parsed.data,
      dataset,
      contract,
      schema,
    );
    if (typeof edited === "string") return failure(contract, edited);
    const outcome = finish(
      contract,
      replaceDataset(contract, dataset.name, edited),
      dataset.name,
      schema,
    );
    if (name !== "upsert_relationship" || outcome.isError) return outcome;
    const join = parsed.data as ToolInput<"upsert_relationship">;
    const refusal = relationshipRefusal({
      before: contract,
      after: outcome.contract,
      dataset: dataset.name,
      relationship: edited.relationships.find((item) => item.name === join.name)!,
      evidence: [...candidateEvidence(schema), ...(options.joinChecks ?? [])],
      userConfirmed: join.user_confirmed,
    });
    return refusal ? failure(contract, refusal) : outcome;
  }

  switch (name as SemanticDraftToolName) {
    case "suggest_fields": {
      const name = (parsed.data as { dataset: string }).dataset;
      const dataset = find(name);
      if (!dataset) return failure(contract, `No dataset "${name}".`);
      const columns = schema.tables.find((table) => table.name === dataset.source)?.columns ?? [];
      const suggestions = suggestDatasetFields(
        dataset,
        [...columns, ...tupleElementColumns(columns)],
        dataset.measures.map(measureEditOf),
        dataset.dimensions.map(dimensionEditOf),
      ).map((suggestion) =>
        suggestion.kind === "measure"
          ? {
              kind: "measure",
              name: suggestion.edit.name,
              label: suggestion.edit.label,
              definition: `${suggestion.edit.type}(${suggestion.column})`,
              reason: suggestion.reason,
            }
          : {
              kind: "dimension",
              name: suggestion.edit.name,
              label: suggestion.edit.label,
              column: suggestion.column,
              type: suggestion.edit.type,
              reason: suggestion.reason,
            },
      );
      return {
        contract,
        changed: false,
        content: JSON.stringify({ dataset: name, suggestions }),
        isError: false,
      };
    }
    case "get_draft":
    case "check_gates": {
      const gates = summarize(staticGates(contract, schema));
      const body = name === "get_draft" ? { contract, businessProfile: profile, gates } : { gates };
      return { contract, changed: false, content: JSON.stringify(body), isError: false };
    }
    case "update_business_profile": {
      const { business_model, ...data } = parsed.data as ToolInput<"update_business_profile">;
      const updated = compact({
        ...profile,
        ...data,
        businessModel: business_model ?? profile.businessModel,
      });
      return { contract, changed: false, profile: updated, content: '{"ok":true}', isError: false };
    }
    case "upsert_dataset": {
      const data = parsed.data as ToolInput<"upsert_dataset">;
      const dataset = buildDataset(data, schema, find(data.name));
      if (typeof dataset === "string") return failure(contract, dataset);
      next = replaceDataset(contract, data.name, dataset);
      touched = data.name;
      break;
    }
    case "remove_dataset": {
      const data = parsed.data as ToolInput<"remove_dataset">;
      if (!find(data.name)) return failure(contract, `No dataset "${data.name}".`);
      next = replaceDataset(contract, data.name, null);
      break;
    }
    case "update_copy": {
      const data = parsed.data as ToolInput<"update_copy">;
      const dataset = find(data.dataset);
      if (!dataset) return failure(contract, `No dataset "${data.dataset}".`);
      const edit = compact({
        label: data.label,
        description: data.description,
        synonyms: unique(data.synonyms),
        unit: data.unit,
        currency: data.currency,
        format: data.format,
        timezone: data.timezone,
        sensitivity: data.sensitivity,
      });
      // `synonyms: []` clears this optional discovery metadata.
      const apply = <T extends { synonyms?: readonly string[] }>(item: T) =>
        data.synonyms?.length === 0
          ? (compact({ ...item, ...edit, synonyms: undefined }) as unknown as T)
          : { ...item, ...edit };
      if (data.target === "dataset") {
        if (edit.label !== undefined) return failure(contract, "Datasets have no label.");
        next = replaceDataset(contract, dataset.name, apply(dataset));
        touched = dataset.name;
        break;
      }
      // A draft is in the contract 3 shape, whose filter allow-list is `allowedFilters`.
      const key =
        data.target === "filter"
          ? "allowedFilters"
          : (`${data.target}s` as "dimensions" | "measures");
      const items: readonly { name: string; synonyms?: readonly string[] }[] = dataset[key];
      if (!data.name || !items.some((item) => item.name === data.name)) {
        return failure(contract, `No ${data.target} "${data.name ?? ""}" in ${dataset.name}.`);
      }
      next = replaceDataset(contract, dataset.name, {
        ...dataset,
        [key]: items.map((item) => (item.name === data.name ? apply(item) : item)),
      } as DraftDataset);
      touched = dataset.name;
      break;
    }
    case "add_example": {
      const data = parsed.data as ToolInput<"add_example">;
      const dataset = find(data.dataset);
      if (!dataset) return failure(contract, `No dataset "${data.dataset}".`);
      const add = (examples: readonly string[] | undefined) => [
        ...new Set([...(examples ?? []), data.example]),
      ];
      if (data.measure === undefined) {
        next = replaceDataset(contract, dataset.name, {
          ...dataset,
          examples: add(dataset.examples),
        });
        touched = dataset.name;
        break;
      }
      if (!dataset.measures.some((item) => item.name === data.measure)) {
        return failure(contract, `No measure "${data.measure}" in ${dataset.name}.`);
      }
      next = replaceDataset(contract, dataset.name, {
        ...dataset,
        measures: dataset.measures.map((item) =>
          item.name === data.measure ? { ...item, examples: add(item.examples) } : item,
        ),
      });
      touched = dataset.name;
      break;
    }
    default:
      return failure(contract, `Unknown tool "${name}".`);
  }

  return finish(contract, next, touched, schema);
}

/**
 * A merge measure's state function is the column's (`AggregateFunction(uniq, …)`
 * merges with `uniq`), so the assistant only says "merge" and never names it.
 */
function withStateFunctions(
  contract: ProtocolDeploymentContractAnyVersion,
  schema: DiscoveredSchema,
) {
  return {
    ...contract,
    datasets: contract.datasets.map((dataset) => ({
      ...dataset,
      measures: dataset.measures.map((measure) => {
        if (!isBaseMeasure(measure) || measure.aggregation !== "merge") return measure;
        const stateFunction = mergeStateOf(schema, dataset, measure.field);
        return stateFunction ? { ...measure, stateFunction } : measure;
      }),
    })),
  } as ProtocolDeploymentContractAnyVersion;
}

/**
 * An edit applies only if the result passes gate 1 (protocol) and adds no
 * gate 2 (schema reference) issue to the dataset it touched.
 */
function finish(
  contract: ProtocolDeploymentContractAnyVersion,
  candidate: ProtocolDeploymentContractAnyVersion,
  touched: string | null,
  schema: DiscoveredSchema,
): ToolOutcome {
  const next = withStateFunctions(candidate, schema);
  const protocol = gateProtocol(next);
  if (!protocol.ok) return failure(contract, summarize([protocol]));
  const introduced = touched === null ? [] : newReferenceIssues(contract, next, schema);
  if (introduced.length > 0) {
    return failure(contract, summarize([{ gate: "schema", ok: false, issues: introduced }]));
  }
  return {
    contract: next,
    changed: true,
    content: JSON.stringify({ ok: true, copyIssues: gateCopy(next).issues }),
    isError: false,
  };
}
