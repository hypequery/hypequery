import { NextResponse } from "next/server";
import { z } from "zod";

import { createCliAuthorizationCode } from "@/lib/cli-auth/store";
import { CLI_ENVIRONMENT_UNSUPPORTED } from "@/lib/cli-auth/policy";
import { canAuthorizeCli } from "@/lib/management-tokens/policy";
import { isCliAuthState, parseLoopbackRedirectUri } from "@/lib/cli-auth/pkce";
import { readCliJson } from "@/lib/cli-auth/request-body";
import { isPkceS256Challenge } from "@/lib/secrets/pkce";
import { isGitBranchName } from "@/lib/projects/branch-target";
import { isSameOriginRequest } from "@/lib/http/same-origin";
import { getOrganizationRequestContext } from "@/lib/organizations/request-context";
import {
  getDefaultDeploymentTarget,
  getDeploymentTargetByProjectId,
} from "@/lib/projects/provisioning";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const noStoreHeaders = { "Cache-Control": "no-store" };
const authorizeSchema = z.object({
  redirectUri: z.string().max(256),
  codeChallenge: z.string().max(128),
  state: z.string().max(128),
  codeChallengeMethod: z.literal("S256"),
  branch: z.string().min(1).max(255).refine(isGitBranchName, "Invalid Git branch name.").optional(),
  /** The project the CLI may deploy to; the selected project when omitted. */
  projectId: z.string().min(1).max(128).optional(),
  /**
   * The page showed the management access row, because the CLI asked
   * for it. Recorded on the code, so the exchange can't issue a management
   * token the member was never shown.
   */
  managementToken: z.boolean().optional(),
});

export async function POST(request: Request) {
  if (!isSameOriginRequest(request)) {
    return NextResponse.json(
      { error: "Invalid request origin." },
      { status: 403, headers: noStoreHeaders },
    );
  }

  const context = await getOrganizationRequestContext(request);
  if (!context) {
    return NextResponse.json(
      { error: "Sign in and select an organisation to continue." },
      { status: 401, headers: noStoreHeaders },
    );
  }
  if (!canAuthorizeCli(context.membership.role)) {
    return NextResponse.json(
      { error: "Your role can't sign in the CLI. Ask an organisation Admin to change it." },
      { status: 403, headers: noStoreHeaders },
    );
  }

  const body: unknown = await readCliJson(request);
  if (typeof body === "object" && body !== null && "environment" in body) {
    return NextResponse.json(
      { error: CLI_ENVIRONMENT_UNSUPPORTED },
      { status: 400, headers: noStoreHeaders },
    );
  }
  const parsed = authorizeSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "The CLI authorization request is invalid." },
      { status: 400, headers: noStoreHeaders },
    );
  }
  const redirectUri = parseLoopbackRedirectUri(parsed.data.redirectUri);
  if (
    !redirectUri ||
    !isPkceS256Challenge(parsed.data.codeChallenge) ||
    !isCliAuthState(parsed.data.state)
  ) {
    return NextResponse.json(
      { error: "The CLI authorization request is invalid." },
      { status: 400, headers: noStoreHeaders },
    );
  }

  // Git branch is source context only. It never creates, selects or changes
  // the project the CLI deploys to.
  const target = parsed.data.projectId
    ? await getDeploymentTargetByProjectId(context.organization.id, parsed.data.projectId)
    : await getDefaultDeploymentTarget(context.organization.id, request.headers);
  if (!target) {
    return parsed.data.projectId
      ? NextResponse.json(
          { error: "That project does not exist in this organisation." },
          { status: 404, headers: noStoreHeaders },
        )
      : NextResponse.json(
          { error: "Complete onboarding before authorizing the CLI." },
          { status: 409, headers: noStoreHeaders },
        );
  }

  const code = await createCliAuthorizationCode({
    projectId: target.project.id,
    userId: context.session.user.id,
    codeChallenge: parsed.data.codeChallenge,
    redirectUri,
    managementToken: parsed.data.managementToken === true,
  });
  const callback = new URL(redirectUri);
  callback.searchParams.set("code", code);
  callback.searchParams.set("state", parsed.data.state);
  return NextResponse.json({ redirectTo: callback.toString() }, { headers: noStoreHeaders });
}
