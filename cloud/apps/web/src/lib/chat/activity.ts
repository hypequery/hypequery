export const TOOL_ACTIVITY: Record<string, string> = {
  get_model: "Reading the published model",
  propose_draft: "Preparing a draft",
  request_metric: "Asking your team",
  run_query: "Running a query",
  run_event_analysis: "Analyzing events",
  resolve_question: "Matching the question",
  get_draft: "Reading the data model",
  suggest_fields: "Reading the suggested fields",
  diff_production: "Comparing with Production",
  upsert_dataset: "Updating the data model",
  remove_dataset: "Updating the data model",
  update_copy: "Updating the wording",
  add_example: "Saving the idea",
  update_business_profile: "Noting what I learned",
  check_gates: "Checking the data model",
  upsert_measure: "Updating a measure",
  remove_measure: "Removing a measure",
  upsert_dimension: "Updating a dimension",
  remove_dimension: "Removing a dimension",
  upsert_filter: "Updating a filter",
  remove_filter: "Removing a filter",
  upsert_relationship: "Joining datasets",
  check_join: "Checking a join",
  confirm_measures: "Accepting measures",
  remove_relationship: "Removing a join",
  set_access: "Updating access",
  set_dataset_options: "Updating dataset settings",
  list_analyses: "Reading your dashboards",
  get_analysis: "Reading the dashboard",
  create_analysis: "Building a dashboard",
  update_analysis: "Changing the dashboard",
  open_analysis: "Opening the dashboard",
};

/** A model-chosen name, only when it is a plain identifier: labels never echo free text. */
function identifier(value: unknown): string | undefined {
  return typeof value === "string" && /^[A-Za-z_][A-Za-z0-9_.]{0,127}$/.test(value)
    ? value
    : undefined;
}

/**
 * What the assistant is doing while a tool runs, named from its input, e.g.
 * "Querying orders" or "Updating a measure: orders.revenue".
 */
export function toolActivity(name: string, input: unknown): string {
  const fields = (input ?? {}) as Record<string, unknown>;
  const whole = name.endsWith("_dataset");
  const dataset = identifier(whole ? fields.name : fields.dataset);
  if (name === "run_query") return dataset ? `Querying ${dataset}` : "Running a query";
  if (name === "check_join") {
    const target = identifier(fields.target);
    return dataset && target ? `Checking the join ${dataset} → ${target}` : "Checking a join";
  }
  const label = TOOL_ACTIVITY[name] ?? "Working";
  if (!dataset) return label;
  const item = whole ? undefined : identifier(fields.name ?? fields.dimension);
  return `${label}: ${[dataset, item].filter(Boolean).join(".")}`;
}

const STEP_VERBS: Record<string, string> = {
  upsert_dataset: "Updated dataset",
  remove_dataset: "Removed dataset",
  upsert_measure: "Updated measure",
  remove_measure: "Removed measure",
  upsert_dimension: "Updated dimension",
  remove_dimension: "Removed dimension",
  upsert_filter: "Updated filter",
  remove_filter: "Removed filter",
  upsert_relationship: "Joined",
  remove_relationship: "Removed join",
  set_access: "Updated access for",
  set_dataset_options: "Updated settings for",
  update_copy: "Updated wording of",
};

/**
 * A plain-language line for one tool call, from the model's input. Only
 * identifiers that passed validation are shown; failed calls stay generic.
 */
export function toolStep(name: string, input: unknown, ok: boolean): string | null {
  if (name === "get_draft") return "Read the data model";
  if (name === "suggest_fields") return "Read the suggested fields";
  if (name === "diff_production") return "Compared the draft with Production";
  if (name === "check_gates") return "Checked the data model";
  if (name === "update_business_profile") return "Noted what I learned";
  if (name === "add_example") return "Saved an example question";
  if (name === "get_model") return "Read the live model";
  if (name === "resolve_question") return ok ? "Matched the question" : null;
  // Dashboard edits show their own change card; a refused one says so here.
  if (name === "list_analyses" || name === "get_analysis") return null;
  if (name === "create_analysis" || name === "update_analysis")
    return ok ? null : "A dashboard change was refused; the reason went back to the assistant";
  if (name === "run_query") {
    const dataset = identifier((input as { dataset?: unknown } | null)?.dataset);
    if (!ok) return "A query did not run; the reason went back to the assistant";
    return dataset ? `Queried ${dataset}` : "Ran a query";
  }
  // Offering a draft shows no step: the offer says it.
  if (name === "propose_draft") return null;
  if (name === "request_metric")
    return ok
      ? "Asked your team for this metric"
      : "The request wasn't sent; the reason went back to the assistant";
  if (name === "confirm_measures")
    return ok
      ? "Accepted measures, as you asked"
      : "Measures weren't accepted; the reason went back to the assistant";
  if (name === "check_join") {
    const fields = (input ?? {}) as Record<string, unknown>;
    const from = identifier(fields.dataset),
      to = identifier(fields.target);
    if (!ok) return "A join couldn't be checked; the reason went back to the assistant";
    return from && to ? `Checked the join ${from} → ${to}` : "Checked a join";
  }
  const verb = STEP_VERBS[name];
  if (!verb) return null;
  if (!ok) return "An edit was refused; its reasons went back to the assistant";
  const fields = (input ?? {}) as Record<string, unknown>;
  const datasetName = typeof fields.dataset === "string" ? fields.dataset : undefined;
  const item = typeof fields.name === "string" ? fields.name : undefined;
  if (name === "upsert_relationship" && typeof fields.target === "string")
    return `${verb} ${datasetName} → ${fields.target}`;
  const path = [datasetName, name.endsWith("_dataset") ? undefined : item]
    .filter(Boolean)
    .join(".");
  return `${verb} ${path || item || ""}`.trim();
}

/**
 * The schema and current project sample policy define the cached prefix.
 * Re-filter every turn, including old stored discovery snapshots. `<` is escaped so no comment can close the block.
 */
