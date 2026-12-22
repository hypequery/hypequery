import { can } from "./capabilities";

/**
 * Where a signed-in member lands. Chat is home for anyone who can use it,
 * Analysts included; `/chat` itself sends code-managed projects to the Data
 * Model, or an Analyst there to their dashboards.
 */
export function workspaceHome(role: string | null | undefined) {
  return can(role, "chat:ask") ? "/chat" : "/datasets";
}
