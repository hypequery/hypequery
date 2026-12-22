import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";

import { isSameOriginRequest } from "@/lib/http/same-origin";
import { readBoundedBody, RequestBodyTooLargeError } from "@/lib/http/bounded-body";
import { can } from "@/lib/organizations/capabilities";
import { getOrganizationRequestContext } from "@/lib/organizations/request-context";
import { getDefaultDeploymentTarget } from "@/lib/projects/provisioning";
import { uiFeedbackInput } from "@/lib/agent-feedback/ui-input";
import type { RecordFeedbackResult } from "@/lib/agent-feedback/store";
import { serverEnvironment } from "@/lib/config/server-environment";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const NO_STORE = { "Cache-Control": "no-store" };
// Room for the form's own limits (300 + 4,000 characters) in any script: a
// character is up to three bytes of UTF-8, or six escaped in JSON.
const MAX_BODY_BYTES = 32_000;

function json(body: unknown, status = 200, headers: Readonly<Record<string, string>> = {}) {
  return NextResponse.json(body, { status, headers: { ...NO_STORE, ...headers } });
}

/**
 * A safe page label from the browser-provided Referer. Query and fragment are
 * never kept; known identifiers and opaque path segments become placeholders.
 */
export function feedbackRoute(request: Request): string | undefined {
  const raw = request.headers.get("referer");
  if (!raw) return undefined;
  try {
    const referrer = new URL(raw);
    const expected = new URL(process.env.BETTER_AUTH_URL ?? request.url);
    if (referrer.origin !== expected.origin) return undefined;
    const templated = referrer.pathname
      .replace(/^\/logs\/[^/]+/, "/logs/:requestId")
      // The static pages beside `[tenantId]` keep their own names.
      .replace(
        /^\/settings\/customers\/(?!(?:limits|mcp|permission-sets|setup)(?:\/|$))[^/]+/,
        "/settings/customers/:tenantId",
      )
      .replace(/^\/dashboards\/[^/]+/, "/dashboards/:dashboardId")
      .replace(/^\/chat\/trace\/[^/]+/, "/chat/trace/:answerId")
      .replace(/^\/deployments\/versions\/[^/]+/, "/deployments/versions/:version")
      .replace(/\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?=\/|$)/gi, "/:id");
    return templated.length <= 300 ? templated : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The web build a report came from. Vercel sets the commit; on Cloud Run the
 * release sets `service.version` in OTEL_RESOURCE_ATTRIBUTES,
 * and the revision name is the fallback.
 */
export function feedbackBuild(
  env: Readonly<Record<string, string | undefined>> = process.env,
): string | undefined {
  const fromOtel = (env.OTEL_RESOURCE_ATTRIBUTES ?? "")
    .split(",")
    .map((pair) => pair.trim().split("="))
    .find(([key]) => key === "service.version")?.[1];
  const build = env.VERCEL_GIT_COMMIT_SHA || fromOtel || env.K_REVISION;
  return build ? build.slice(0, 64) : undefined;
}

/** Seam for route tests; production delegates to the shared rate-limited store. */
export const cloudFeedbackRecorder = {
  async record(
    input: Parameters<typeof import("@/lib/agent-feedback/store").recordAgentFeedback>[0],
  ): Promise<RecordFeedbackResult> {
    const { recordAgentFeedback } = await import("@/lib/agent-feedback/store");
    return recordAgentFeedback(input);
  },
};

/** Seam for route tests; the activation registry resolves revision to immutable release identity. */
export const cloudFeedbackRelease = {
  async current(target: NonNullable<Awaited<ReturnType<typeof getDefaultDeploymentTarget>>>) {
    const { postgresDeploymentActivationRegistry } = await import("@/lib/control-plane/postgres");
    return (await postgresDeploymentActivationRegistry.current(target.target))?.releaseIdentity;
  },
};

export async function POST(request: Request) {
  if (!serverEnvironment().betaFeedbackEnabled) return json({ error: "Not found." }, 404);
  if (!isSameOriginRequest(request)) return json({ error: "Invalid request origin." }, 403);
  const context = await getOrganizationRequestContext(request);
  if (!context) return json({ error: "Sign in to send feedback." }, 401);
  if (!can(context.membership.role, "feedback:create")) {
    return json({ error: "You cannot send feedback from this workspace." }, 403);
  }

  let text: string;
  try {
    text = await readBoundedBody(request, MAX_BODY_BYTES);
  } catch (error) {
    return error instanceof RequestBodyTooLargeError
      ? json({ error: "Feedback is too long." }, 413)
      : json({ error: "Enter feedback before sending it." }, 400);
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return json({ error: "Enter feedback before sending it." }, 400);
  }
  const parsed = uiFeedbackInput.safeParse(raw);
  if (!parsed.success) return json({ error: "Check the feedback fields and try again." }, 400);

  const target = await getDefaultDeploymentTarget(context.organization.id, request.headers);
  const releaseIdentity =
    target?.project.currentRevision == null
      ? undefined
      : await cloudFeedbackRelease.current(target).catch((error: unknown) => {
          console.error("Reading the active release for feedback failed.", error);
          return undefined;
        });
  const requestId = `req_${randomUUID().replaceAll("-", "")}`;
  const build = feedbackBuild();
  const outcome = await cloudFeedbackRecorder.record({
    reporter: {
      kind: "member",
      userId: context.session.user.id,
      organizationId: context.organization.id,
      projectId: target?.project.id ?? null,
    },
    surface: "cloud_ui",
    report: {
      kind: parsed.data.kind,
      summary: parsed.data.summary,
      details: parsed.data.details,
      severity: parsed.data.blocked ? "high" : undefined,
    },
    context: {
      ...(feedbackRoute(request) ? { route: feedbackRoute(request) } : {}),
      ...(parsed.data.context?.viewport ? { viewport: parsed.data.context.viewport } : {}),
      ...(build ? { build } : {}),
      ...(releaseIdentity ? { releaseIdentity } : {}),
    },
    requestId,
    userAgent: request.headers.get("user-agent"),
  });
  if (outcome.ok) return json({ id: outcome.id, received: true }, 201);
  if (outcome.reason === "rate-limited") {
    return json({ error: "Too many feedback reports. Try again shortly." }, 429, {
      "Retry-After": String(outcome.retryAfterSeconds),
    });
  }
  return json({ error: "This project no longer exists. Reload and try again." }, 409);
}
