import { eq } from "drizzle-orm";
import { db } from "@/db";
import { projects } from "@/db/schema";
import { projectProtocolTarget } from "@/lib/projects/protocol-target";
import { LimitedHistoryError } from "@/lib/dataset-access/history-error";
import { limitsAgainst } from "@/lib/dataset-access/limits-against";
import { mentionsClosedData, summaryMentions, type OpenData } from "@/lib/dataset-access/mentions";
import { closedDatasets } from "@/lib/dataset-access/rules";
import { readActiveDeploymentContract } from "./active-contract";

/**
 * Throws `LimitedHistoryError` when stored chat content came from a dataset
 * that is closed to the member now, whatever they could see when it ran. Asked
 * where chats and traces are read, so no route can show one without it.
 */
export async function assertOpenHistory(
  member: { readonly projectId: string; readonly userId: string },
  content: unknown,
  /** The model's summary of messages since dropped, which is prose. */
  summary = "",
): Promise<void> {
  const limits = await limitsAgainst(member.projectId, member.userId);
  if (limits.length === 0) return;
  const [project] = await db
    .select({ protocolName: projects.protocolName })
    .from(projects)
    .where(eq(projects.id, member.projectId))
    .limit(1);
  const deployment = project
    ? (await readActiveDeploymentContract(projectProtocolTarget(project.protocolName)))?.deployment
    : undefined;
  const datasets = deployment?.datasets ?? [];
  const closed = closedDatasets({ datasets }, limits);
  const known: OpenData = {
    closed,
    open: new Set(
      datasets.map((dataset) => String(dataset.name)).filter((name) => !closed.has(name)),
    ),
    closedJoins: new Set(
      datasets.flatMap((dataset) =>
        dataset.relationships
          .filter((relationship) => closed.has(String(relationship.target)))
          .map((relationship) => String(relationship.name)),
      ),
    ),
  };
  if (mentionsClosedData(content, known) || summaryMentions(summary, closed))
    throw new LimitedHistoryError();
}
