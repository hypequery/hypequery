import { and, eq, gt, isNotNull, isNull, lt, or } from "drizzle-orm";

import { db } from "@/db";
import { cliAuthorizationCodes, cliAuthorizationRequests, projects } from "@/db/schema";
import {
  createDeploymentCredential,
  revokePriorCliDeploymentCredentials,
} from "@/lib/deployment-credentials/store";
import { CLI_DEPLOYMENT_CREDENTIAL_SCOPE } from "../deployment-credentials/token";
import { projectProtocolTarget } from "@/lib/projects/protocol-target";
import {
  CLI_ACCESS_TOKEN_TTL_MS,
  CLI_AUTHORIZATION_CODE_TTL_MS,
  CLI_AUTHORIZATION_REQUEST_TTL_MS,
  hashCliAuthorizationCode,
  isCliAuthorizationRequestId,
  issueCliAuthorizationCode,
  issueCliAuthorizationRequestId,
} from "./pkce";
import { verifyPkceS256 } from "@/lib/secrets/pkce";

/**
 * Parks the PKCE parameters of an unauthenticated CLI login and returns an
 * opaque handle to carry through sign-in in their place.
 */
export async function createCliAuthorizationRequest(input: {
  redirectUri: string;
  codeChallenge: string;
  state: string;
  branch?: string;
  managementToken?: boolean;
  now?: Date;
}) {
  const now = input.now ?? new Date();
  const id = issueCliAuthorizationRequestId();
  await db.delete(cliAuthorizationRequests).where(lt(cliAuthorizationRequests.expiresAt, now));
  await db.insert(cliAuthorizationRequests).values({
    id,
    redirectUri: input.redirectUri,
    codeChallenge: input.codeChallenge,
    state: input.state,
    branch: input.branch ?? null,
    managementToken: input.managementToken === true,
    expiresAt: new Date(now.getTime() + CLI_AUTHORIZATION_REQUEST_TTL_MS),
    createdAt: now,
  });
  return id;
}

/**
 * Resolves a parked request. Left readable rather than single-use: the browser
 * may replay the same URL (a refresh, or a declined then retried approval), and
 * the authorization code exchange is what actually enforces single use.
 */
export async function readCliAuthorizationRequest(input: { id: string; now?: Date }) {
  if (!isCliAuthorizationRequestId(input.id)) return null;
  const now = input.now ?? new Date();
  const matches = await db
    .select({
      redirectUri: cliAuthorizationRequests.redirectUri,
      codeChallenge: cliAuthorizationRequests.codeChallenge,
      state: cliAuthorizationRequests.state,
      branch: cliAuthorizationRequests.branch,
      managementToken: cliAuthorizationRequests.managementToken,
    })
    .from(cliAuthorizationRequests)
    .where(
      and(eq(cliAuthorizationRequests.id, input.id), gt(cliAuthorizationRequests.expiresAt, now)),
    )
    .limit(1);
  return matches[0] ?? null;
}

export async function createCliAuthorizationCode(input: {
  projectId: string;
  userId: string;
  codeChallenge: string;
  redirectUri: string;
  /** The approval page named management access and the member approved it. */
  managementToken?: boolean;
  now?: Date;
}) {
  const now = input.now ?? new Date();
  const issued = issueCliAuthorizationCode();
  await db
    .delete(cliAuthorizationCodes)
    .where(
      or(lt(cliAuthorizationCodes.expiresAt, now), isNotNull(cliAuthorizationCodes.consumedAt)),
    );
  await db.insert(cliAuthorizationCodes).values({
    projectId: input.projectId,
    userId: input.userId,
    hashedCode: issued.hashedCode,
    codeChallenge: input.codeChallenge,
    redirectUri: input.redirectUri,
    managementToken: input.managementToken === true,
    expiresAt: new Date(now.getTime() + CLI_AUTHORIZATION_CODE_TTL_MS),
    createdAt: now,
  });
  return issued.code;
}

export type CliAuthorizationCode = {
  readonly id: string;
  readonly projectId: string;
  readonly userId: string;
  readonly organizationId: string;
  readonly projectSlug: string;
  readonly project: string;
};

/**
 * The unclaimed code this verifier and redirect URI may redeem, or null. It
 * is only read, so whatever the caller checks next can still refuse the
 * sign-in without spending the code or the user's current CLI credentials.
 */
export async function readCliAuthorizationCode(input: {
  code: string;
  codeVerifier: string;
  redirectUri: string;
  /** The CLI wants a management token as well; the code must have approved it. */
  managementToken?: boolean;
  now?: Date;
}): Promise<CliAuthorizationCode | { readonly refused: "management_token_not_approved" } | null> {
  const now = input.now ?? new Date();
  const matches = await db
    .select({
      id: cliAuthorizationCodes.id,
      projectId: cliAuthorizationCodes.projectId,
      userId: cliAuthorizationCodes.userId,
      codeChallenge: cliAuthorizationCodes.codeChallenge,
      managementToken: cliAuthorizationCodes.managementToken,
      organizationId: projects.organizationId,
      projectSlug: projects.slug,
      project: projects.protocolName,
    })
    .from(cliAuthorizationCodes)
    .innerJoin(projects, eq(cliAuthorizationCodes.projectId, projects.id))
    .where(
      and(
        eq(cliAuthorizationCodes.hashedCode, hashCliAuthorizationCode(input.code)),
        eq(cliAuthorizationCodes.redirectUri, input.redirectUri),
        isNull(cliAuthorizationCodes.consumedAt),
        gt(cliAuthorizationCodes.expiresAt, now),
      ),
    )
    .limit(1);
  const match = matches[0];
  if (!match || !verifyPkceS256(input.codeVerifier, match.codeChallenge)) {
    return null;
  }
  // A CLI that asked for more than was approved can retry the exchange without it.
  if (input.managementToken && !match.managementToken) {
    return { refused: "management_token_not_approved" } as const;
  }
  return {
    id: match.id,
    projectId: match.projectId,
    userId: match.userId,
    organizationId: match.organizationId,
    projectSlug: match.projectSlug,
    project: match.project,
  };
}

/**
 * Claims a code `readCliAuthorizationCode` returned and mints the CLI deploy
 * credential. Null when a concurrent exchange claimed it first. The user's
 * earlier CLI credentials are left live: the caller revokes them
 * (`revokePriorCliDeployCredentials`) once everything this sign-in issues exists.
 */
export async function exchangeCliAuthorizationCode(code: CliAuthorizationCode, now = new Date()) {
  // Claim the code before minting a credential. A transient insert failure
  // requires a new login, but a concurrent exchange can never mint two tokens.
  const consumed = await db
    .update(cliAuthorizationCodes)
    .set({ consumedAt: now })
    .where(
      and(
        eq(cliAuthorizationCodes.id, code.id),
        isNull(cliAuthorizationCodes.consumedAt),
        gt(cliAuthorizationCodes.expiresAt, now),
      ),
    )
    .returning({ id: cliAuthorizationCodes.id });
  if (!consumed[0]) return null;

  const credential = await createDeploymentCredential({
    projectId: code.projectId,
    createdByUserId: code.userId,
    label: "hypequery CLI interactive login",
    kind: "cli",
    now,
    ttlMs: CLI_ACCESS_TOKEN_TTL_MS,
    scope: CLI_DEPLOYMENT_CREDENTIAL_SCOPE,
  });
  return {
    ...credential,
    userId: code.userId,
    organizationId: code.organizationId,
    approvedProject: { id: code.projectId, slug: code.projectSlug },
    target: projectProtocolTarget(code.project),
  };
}

/**
 * Revokes the user's earlier CLI deploy credentials for the project, keeping
 * `keepCredentialId`, the one just issued: signing in again replaces the last
 * sign-in, so a credential left on an old machine stops working.
 */
export function revokePriorCliDeployCredentials(input: {
  projectId: string;
  userId: string;
  keepCredentialId: string;
  now?: Date;
}) {
  return revokePriorCliDeploymentCredentials(input);
}
