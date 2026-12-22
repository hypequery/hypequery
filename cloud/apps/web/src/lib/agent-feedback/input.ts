import { z } from "zod";

/**
 * What an agent sends when it reports a problem with hypequery
 * (plans/agent-surface.md "Feedback"). One schema for `feedback.create` on
 * `/v1` and the connector and for `hypequery_feedback` on every project MCP
 * endpoint, so a report means the same wherever it was filed.
 *
 * Nothing here names an organisation, project or tenant: those come from the
 * credential that filed the report.
 */
export const FEEDBACK_KINDS = ["bug", "confusing", "missing", "wrong_result", "other"] as const;
export type FeedbackKind = (typeof FEEDBACK_KINDS)[number];

export const FEEDBACK_SEVERITIES = ["low", "medium", "high"] as const;
export type FeedbackSeverity = (typeof FEEDBACK_SEVERITIES)[number];

export const FEEDBACK_TOOL_NAME = "hypequery_feedback";
export const FEEDBACK_TOOL_TITLE = "Send feedback to hypequery";

export const FEEDBACK_TOOL_DESCRIPTION =
  "Report a problem with hypequery to its team: a tool that failed in a way its hint didn't fix, a confusing description or error, something missing, or a wrong result. Never include secrets, credentials or customer data: secret-shaped strings are stripped, but nothing else is promised to be. A report never changes data, and the team reads every one.";

export const feedbackReportShape = {
  kind: z
    .enum(FEEDBACK_KINDS)
    .describe(
      "bug: something failed; confusing: a description, hint or error misled you; missing: a capability you needed; wrong_result: an answer looked wrong; other.",
    ),
  summary: z.string().trim().min(1).max(300).describe("One sentence: what went wrong."),
  details: z
    .string()
    .max(4000)
    .optional()
    .describe("What happened, including the error message or code you saw."),
  attempted: z.string().max(2000).optional().describe("What you tried, in order."),
  expected: z.string().max(2000).optional().describe("What you expected to happen instead."),
  tool: z
    .string()
    .trim()
    .max(100)
    // A name, a route or a command on one line: it is printed in the digest as is.
    .regex(/^[A-Za-z0-9_.:/ -]+$/, "Use the tool or operation name alone, e.g. query_dataset.")
    .optional()
    .describe("The tool or operation the report is about, e.g. query_dataset."),
  errorCode: z
    .string()
    .trim()
    .max(100)
    .regex(/^[A-Za-z0-9_.:-]+$/, "Use the code exactly as the error gave it.")
    .optional()
    .describe("The error code you got, if any, e.g. MCP_INVALID_ARGUMENTS."),
  severity: z
    .enum(FEEDBACK_SEVERITIES)
    .optional()
    .describe("high: it blocked the task; medium: you worked around it; low: a papercut."),
};

/** The report itself; unknown fields are refused, so no argument can name a tenant. */
export const feedbackReportInput = z.strictObject(feedbackReportShape);
export type FeedbackReport = z.output<typeof feedbackReportInput>;

export const feedbackReceipt = z.object({
  id: z.string(),
  received: z.literal(true),
});
export type FeedbackReceipt = z.output<typeof feedbackReceipt>;
