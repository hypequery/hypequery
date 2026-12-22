import { z } from "zod";

import {
  FEEDBACK_TOOL_DESCRIPTION,
  FEEDBACK_TOOL_NAME,
  FEEDBACK_TOOL_TITLE,
  feedbackReceipt,
  feedbackReportShape,
} from "@/lib/agent-feedback/input";
import type { RecordFeedbackResult } from "@/lib/agent-feedback/store";
import { defineOperation, type OperationContext } from "./define";
import { OperationError } from "./errors";

/**
 * An agent reports a problem with hypequery (decision 0019 §9). On the
 * connector it is `hypequery_feedback`, offered under any scope and to every
 * role; the CLI's `hypequery feedback` calls it on `/v1`.
 */

const input = z.strictObject({
  ...feedbackReportShape,
  project: z
    .string()
    .trim()
    .min(1)
    .max(100)
    .optional()
    .describe("The project's slug, from projects_list, when the report is about one project."),
});

async function projectFor(
  context: OperationContext<"organization">,
  slug: string | undefined,
): Promise<string | null> {
  const { actor } = context;
  const limit = actor.managementToken?.projectId ?? null;
  if (!slug) return limit;
  const { resolveProjectTarget } = await import("@/lib/projects/project-target");
  const resolution = await resolveProjectTarget(actor.organizationId, slug);
  // A token limited to one project can't report on another; it reads as absent.
  if (
    resolution.status === "not-found" ||
    (limit !== null && resolution.target.project.id !== limit)
  ) {
    throw new OperationError("PROJECT_NOT_FOUND", `There is no project "${slug}" you may use.`);
  }
  return resolution.target.project.id;
}

/** Recording, behind a seam the unit tests replace. */
export const feedbackRecorder = {
  async record(
    input: Parameters<typeof import("@/lib/agent-feedback/store").recordAgentFeedback>[0],
  ): Promise<RecordFeedbackResult> {
    const { recordAgentFeedback } = await import("@/lib/agent-feedback/store");
    return recordAgentFeedback(input);
  },
};

export const feedbackCreate = defineOperation({
  name: "feedback.create",
  summary: FEEDBACK_TOOL_DESCRIPTION,
  scope: "organization",
  capability: "feedback:create",
  destructive: false,
  http: { method: "POST", path: "/feedback" },
  input,
  output: feedbackReceipt,
  surfaces: {
    connectorScope: "any",
    connectorName: FEEDBACK_TOOL_NAME,
    connectorTitle: FEEDBACK_TOOL_TITLE,
  },
  allowProjectLimitedTokens: true,
  errors: ["PROJECT_NOT_FOUND", "RATE_LIMITED"],
  handler: async (context, { project, ...report }) => {
    const { actor } = context;
    const outcome = await feedbackRecorder.record({
      reporter: {
        kind: "member",
        userId: actor.userId,
        organizationId: actor.organizationId,
        projectId: await projectFor(context, project),
      },
      surface: context.channel?.surface ?? "v1",
      report,
      requestId: context.requestId,
      userAgent: context.channel?.userAgent ?? null,
    });
    if (outcome.ok) return { id: outcome.id, received: true as const };
    if (outcome.reason === "rate-limited") {
      throw new OperationError(
        "RATE_LIMITED",
        `Too many feedback reports; try again in ${outcome.retryAfterSeconds} seconds.`,
      );
    }
    throw new OperationError("PROJECT_NOT_FOUND", "That project no longer exists.");
  },
});
