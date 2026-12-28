import { PLAN_LIMIT_CODES, PLAN_LIMIT_STATUS, planLimitDocsUrl } from "@/lib/billing/plan-limits";
import type { PlanLimit } from "@/lib/billing/plan-limits";
import {
  ACCESS_REFUSAL_CODES,
  CALLER_RESPONSES,
  LIMIT_REFUSAL_CODES,
  REFUSAL_REASONS,
  refusalDocsUrl,
} from "@/lib/request-logs/access-refusals";
import { ERROR_DOCS_BASE, OPERATION_ERRORS, errorDocsUrl } from "./errors";
import type { OperationErrorCode } from "./errors";

/**
 * The error reference at `ERROR_DOCS_BASE`, written from the catalogs the app
 * answers with. `docsUrl` is `<base>/<code>`, which the site redirects to
 * that code's heading here, so every heading must be the URL's last segment.
 */

const PLAN_LIMITS: Readonly<Record<PlanLimit, string>> = {
  aiCredit:
    "The plan's AI credit is used up, so the assistant stops. A paid plan's renews every month; a trial's doesn't, so upgrade or ask support about an extension.",
  executions: "The trial's queries are used up.",
  executionCap: "The organisation reached the most queries a month its plan allows.",
  projects: "The plan has no room for another project.",
  seats: "The plan has no free seat. Pending invitations count.",
  trialEnded: "The trial's days are over.",
};

const heading = (docsUrl: string) => docsUrl.slice(ERROR_DOCS_BASE.length + 1);

/** Text from the catalogs, safe in MDX, where `<` and `{` start code. */
const prose = (text: string) => text.replace(/[<{]/g, "\\$&");

const section = (docsUrl: string, ...paragraphs: readonly string[]) =>
  [`### ${heading(docsUrl)}`, ...paragraphs].join("\n\n");

function operationErrors() {
  return (Object.keys(OPERATION_ERRORS) as OperationErrorCode[]).map((code) => {
    const { status, retryable, hint } = OPERATION_ERRORS[code];
    return section(
      errorDocsUrl(code),
      `\`${code}\`, HTTP ${status}${retryable ? ", safe to retry" : ""}.`,
      prose(hint),
    );
  });
}

function refusals(codes: readonly (keyof typeof REFUSAL_REASONS)[]) {
  return codes.map((code) => {
    const { title, explanation, fix, callerResponse } = REFUSAL_REASONS[code];
    return section(
      refusalDocsUrl(code),
      `\`${code}\`: ${prose(title)}.`,
      prose(explanation),
      `**Fix:** ${prose(fix)}`,
      `**The caller sees:** ${prose(CALLER_RESPONSES[callerResponse])}.`,
    );
  });
}

/** Limits an operation error or a refusal already covers keep that entry. */
function planLimits(covered: ReadonlySet<string>) {
  return (Object.keys(PLAN_LIMIT_CODES) as PlanLimit[])
    .filter((limit) => !covered.has(planLimitDocsUrl(PLAN_LIMIT_CODES[limit])))
    .map((limit) =>
      section(
        planLimitDocsUrl(PLAN_LIMIT_CODES[limit]),
        `\`${PLAN_LIMIT_CODES[limit]}\`, HTTP ${PLAN_LIMIT_STATUS}.`,
        PLAN_LIMITS[limit],
      ),
    );
}

export function errorDocs(): string {
  const covered = new Set([
    ...(Object.keys(OPERATION_ERRORS) as OperationErrorCode[]).map(errorDocsUrl),
    ...LIMIT_REFUSAL_CODES.map(refusalDocsUrl),
  ]);
  return `---
title: Error codes
description: What each error code from the hypequery app, its API and its MCP endpoints means, and how to fix it.
---

{/* Written from the app's error catalogs by cloud/apps/web/src/lib/operations/error-docs.ts. Don't edit it here. */}

An error's \`docsUrl\` links to its entry on this page.

## API, CLI and connector

Errors from \`/v1\`, the CLI and the member connector share one envelope: \`code\`, \`message\`, \`hint\`, \`docsUrl\`, \`category\`, \`retryable\`, \`correctable\` and \`requestId\`. The text under each code is its \`hint\`, written for the agent or script that made the call.

${operationErrors().join("\n\n")}

## Refused customer requests

A project's endpoints answer every refused token or customer the same way, so a caller can't tell which customers or keys exist. The specific code is on the project's Logs page.

${refusals(ACCESS_REFUSAL_CODES).join("\n\n")}

## Limits

${refusals(LIMIT_REFUSAL_CODES).join("\n\n")}

## Plan limits

These apply only where plans are sold. A self-hosted instance has no plan limits.

${planLimits(covered).join("\n\n")}
`;
}
