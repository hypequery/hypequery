import { NextResponse } from "next/server";
import { z } from "zod";

import {
  CLI_ACCESS_TOKEN_TTL_MS,
  isCliAuthorizationCode,
  parseLoopbackRedirectUri,
} from "@/lib/cli-auth/pkce";
import { isPkceVerifier } from "@/lib/secrets/pkce";
import { cliDeploymentFields } from "@/lib/cli-auth/deployment";
import { cliCloudOrigin } from "@/lib/cli-auth/origin";
import { readCliJson } from "@/lib/cli-auth/request-body";
import {
  exchangeCliAuthorizationCode,
  readCliAuthorizationCode,
  revokePriorCliDeployCredentials,
  type CliAuthorizationCode,
} from "@/lib/cli-auth/store";
import { revokeDeploymentCredentialToken } from "@/lib/deployment-credentials/store";
import {
  ManagementTokenRefusedError,
  checkManagementTokenRequest,
  type IssuedManagementTokenRecord,
  createManagementToken,
  findProjectBySlug,
  revokeManagementTokenByValue,
  revokePriorCliManagementTokens,
} from "@/lib/management-tokens/store";
import { effectiveCapabilities, isManagementToken } from "@/lib/management-tokens/token";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const noStoreHeaders = { "Cache-Control": "no-store" };
const tokenSchema = z.object({
  grant_type: z.literal("authorization_code"),
  code: z.string().max(128),
  code_verifier: z.string().max(128),
  redirect_uri: z.string().max(256),
  /**
   * Also issue a management token (`hqmt_v1_`) for `/v1`. Opt-in, so a
   * CLI that can't store one is never handed a 30-day secret it drops. The
   * CLI must also have opened the approval page with `management_token=true`:
   * a code approved without that row is refused here.
   */
  management_token: z.boolean().optional(),
  /** Limit the management token to this project (slug); the whole organisation otherwise. */
  project: z.string().min(1).max(128).optional(),
  /** Cap the management token below the member's role. */
  capabilities: z.array(z.string().max(64)).max(32).optional(),
});

function bearerToken(request: Request) {
  const authorization = request.headers.get("authorization");
  const match = authorization?.match(/^Bearer ([\x21-\x7e]+)$/);
  return match?.[1] ?? null;
}

export async function POST(request: Request) {
  const parsed = tokenSchema.safeParse(await readCliJson(request));
  if (!parsed.success) {
    return NextResponse.json(
      { error: "invalid_request" },
      { status: 400, headers: noStoreHeaders },
    );
  }
  const redirectUri = parseLoopbackRedirectUri(parsed.data.redirect_uri);
  if (
    !redirectUri ||
    !isCliAuthorizationCode(parsed.data.code) ||
    !isPkceVerifier(parsed.data.code_verifier)
  ) {
    return NextResponse.json({ error: "invalid_grant" }, { status: 400, headers: noStoreHeaders });
  }

  const code = await readCliAuthorizationCode({
    code: parsed.data.code,
    codeVerifier: parsed.data.code_verifier,
    redirectUri,
    managementToken: parsed.data.management_token === true,
  });
  if (!code) {
    return NextResponse.json({ error: "invalid_grant" }, { status: 400, headers: noStoreHeaders });
  }
  if ("refused" in code) {
    return NextResponse.json(
      {
        error: "invalid_scope",
        error_description:
          "This sign-in was not approved for a management token. Open the approval page with management_token=true, or exchange the code without one.",
      },
      { status: 400, headers: noStoreHeaders },
    );
  }

  // Everything that can refuse the sign-in is checked before the code is
  // spent or anything is issued, so a refused sign-in leaves the CLI signed
  // in as it was.
  const origin = cliCloudOrigin();
  const plan = parsed.data.management_token
    ? await planCliManagementToken(code, parsed.data)
    : null;
  if (plan && "error" in plan) return refusal(plan);

  const credential = await exchangeCliAuthorizationCode(code);
  if (!credential) {
    return NextResponse.json({ error: "invalid_grant" }, { status: 400, headers: noStoreHeaders });
  }
  let management: Awaited<ReturnType<typeof issueCliManagementToken>> | null = null;
  try {
    management = plan ? await issueCliManagementToken(credential, plan) : null;
    if (management && "error" in management) {
      // The membership changed since the check above. Nothing half-issued:
      // the deploy credential minted with this code goes too.
      await revokeDeploymentCredentialToken(credential.token);
      return refusal(management);
    }
    // Only now that the new sign-in is complete does it replace the last one.
    await revokePriorCliDeployCredentials({
      projectId: credential.approvedProject.id,
      userId: credential.userId,
      keepCredentialId: credential.id,
    });
    if (management) {
      await revokePriorCliManagementTokens({
        organizationId: credential.organizationId,
        userId: credential.userId,
        projectId: management.projectId,
        keepTokenId: management.id,
      });
    }
  } catch (error) {
    // The code is spent and the response is lost, so what it minted would be
    // left live and unreturned. Revoke it; the original failure is what the
    // caller sees.
    await Promise.allSettled([
      revokeDeploymentCredentialToken(credential.token),
      ...(management && !("error" in management)
        ? [revokeManagementTokenByValue(management.token)]
        : []),
    ]);
    throw error;
  }
  return NextResponse.json(
    {
      access_token: credential.token,
      token_type: "Bearer",
      expires_in: CLI_ACCESS_TOKEN_TTL_MS / 1_000,
      expires_at: credential.expiresAt.toISOString(),
      scope: credential.scope,
      ...cliDeploymentFields(origin, credential.target),
      ...(management
        ? {
            management_token: management.token,
            management_token_expires_at: management.expiresAt.toISOString(),
            management_api: `${origin}/v1`,
            organization_id: management.organizationId,
            // The project the CLI addresses by default: the one it limited the
            // token to, or else the one approved in the browser.
            project: management.project,
            project_limited: management.projectLimited,
            capabilities: management.capabilities,
          }
        : {}),
    },
    { headers: noStoreHeaders },
  );
}

type Refusal = { readonly error: string; readonly description: string };

function refusal(refused: Refusal) {
  return NextResponse.json(
    { error: refused.error, error_description: refused.description },
    { status: 400, headers: noStoreHeaders },
  );
}

type ManagementTokenPlan = {
  readonly project: { readonly id: string; readonly slug: string };
  readonly projectLimited: boolean;
  readonly capabilities: readonly string[] | null;
};

/** What the management token will be, or why the member can't have it; issues nothing. */
async function planCliManagementToken(
  code: CliAuthorizationCode,
  request: { readonly project?: string; readonly capabilities?: readonly string[] },
): Promise<ManagementTokenPlan | Refusal> {
  let project = { id: code.projectId, slug: code.projectSlug };
  if (request.project) {
    const found = await findProjectBySlug(code.organizationId, request.project);
    if (!found) {
      return {
        error: "invalid_target",
        description: `There is no project "${request.project}" in this organisation.`,
      };
    }
    project = found;
  }
  const capabilities = request.capabilities ?? null;
  try {
    await checkManagementTokenRequest({
      userId: code.userId,
      organizationId: code.organizationId,
      capabilities,
    });
  } catch (error) {
    if (error instanceof ManagementTokenRefusedError) {
      return { error: "invalid_scope", description: error.message };
    }
    throw error;
  }
  return { project, projectLimited: Boolean(request.project), capabilities };
}

type ExchangedCredential = NonNullable<Awaited<ReturnType<typeof exchangeCliAuthorizationCode>>>;

async function issueCliManagementToken(
  credential: ExchangedCredential,
  plan: ManagementTokenPlan,
): Promise<
  | (Omit<IssuedManagementTokenRecord, "capabilities"> & {
      readonly project: string;
      readonly projectLimited: boolean;
      readonly capabilities: readonly string[];
    })
  | Refusal
> {
  try {
    const issued = await createManagementToken({
      userId: credential.userId,
      organizationId: credential.organizationId,
      projectId: plan.projectLimited ? plan.project.id : null,
      label: "hypequery CLI sign-in",
      createdVia: "cli",
      capabilities: plan.capabilities,
    });
    return {
      ...issued,
      project: plan.project.slug,
      projectLimited: plan.projectLimited,
      capabilities: effectiveCapabilities(issued.role, issued.capabilities),
    };
  } catch (error) {
    if (error instanceof ManagementTokenRefusedError) {
      return { error: "invalid_scope", description: error.message };
    }
    throw error;
  }
}

export async function DELETE(request: Request) {
  const token = bearerToken(request);
  if (token && isManagementToken(token)) await revokeManagementTokenByValue(token);
  else if (token) await revokeDeploymentCredentialToken(token);
  return new NextResponse(null, {
    status: 204,
    headers: noStoreHeaders,
  });
}
