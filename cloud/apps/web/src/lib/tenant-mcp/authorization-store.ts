import { and, count, eq, gt, lt } from "drizzle-orm";
import { db } from "@/db";
import { tenantMcpAuthorizations, type TenantMcpAudience } from "@/db/schema";
import type { EmbedConstraint } from "@/lib/embed-tokens/constraints";
import type { EncryptedSecretPayload } from "@/lib/secrets/cipher";
import { hashTenantMcpSecret, issueTenantMcpSecret } from "./tokens";

/**
 * Which token endpoint is asking: the customer origin's, for its own project,
 * or the hypequery app's, for any project's app sign-ins. Neither
 * ever reads the other's codes or tokens.
 */
export type TenantMcpTokenScope =
  | { readonly audience: "customer_origin"; readonly projectId: string }
  | { readonly audience: "app" };

/** From the consent screen to the code: long enough to sign in, short enough to be stale. */
export const TENANT_MCP_SIGN_IN_TTL_MS = 10 * 60 * 1_000;
/** A code is redeemed by the client at once (OAuth 2.1 recommends minutes at most). */
export const TENANT_MCP_CODE_TTL_MS = 60 * 1_000;
/** Pending sign-ins one project may hold; each is unauthenticated until the callback. */
export const MAX_PENDING_SIGN_INS = 10_000;

export class TenantMcpSignInLimitError extends Error {}

const live = () => gt(tenantMcpAuthorizations.expiresAt, new Date());

const requestColumns = {
  id: tenantMcpAuthorizations.id,
  clientId: tenantMcpAuthorizations.clientId,
  clientName: tenantMcpAuthorizations.clientName,
  redirectUri: tenantMcpAuthorizations.redirectUri,
  clientState: tenantMcpAuthorizations.clientState,
  audience: tenantMcpAuthorizations.audience,
};

type AuthorizationRequest = {
  readonly clientId: string;
  readonly clientName: string;
  readonly redirectUri: string;
  readonly clientState: string | null;
  readonly codeChallenge: string;
};

/** Inserts a sign-in, within the project's bound on pending ones. */
async function insertAuthorization(
  projectId: string,
  input: AuthorizationRequest,
  stage: "consent" | "handoff",
  audience: TenantMcpAudience,
  now: Date,
) {
  // Expired sign-ins are never read again; clear this project's as we go.
  await db
    .delete(tenantMcpAuthorizations)
    .where(
      and(
        eq(tenantMcpAuthorizations.projectId, projectId),
        lt(tenantMcpAuthorizations.expiresAt, now),
      ),
    );
  const [{ pending } = { pending: 0 }] = await db
    .select({ pending: count() })
    .from(tenantMcpAuthorizations)
    .where(eq(tenantMcpAuthorizations.projectId, projectId));
  if (pending >= MAX_PENDING_SIGN_INS) throw new TenantMcpSignInLimitError();

  const browser = issueTenantMcpSecret("browser");
  const [row] = await db
    .insert(tenantMcpAuthorizations)
    .values({
      projectId,
      stage,
      audience,
      ...input,
      browserBindingHash: browser.hash,
      expiresAt: new Date(now.getTime() + TENANT_MCP_SIGN_IN_TTL_MS),
    })
    .returning({ id: tenantMcpAuthorizations.id });
  return { requestId: row!.id, browserToken: browser.secret };
}

/**
 * Records an MCP client's authorization request and the browser that will
 * approve it. The browser token goes in a cookie; only its hash is stored.
 */
export async function createTenantMcpAuthorization(
  projectId: string,
  input: AuthorizationRequest,
  now = new Date(),
) {
  return insertAuthorization(projectId, input, "consent", "customer_origin", now);
}

/**
 * A sign-in a customer started from the hypequery app, for a client
 * of the app's `/mcp`. It waits at `handoff` until the browser carries the
 * returned one-time token to the customer origin, which binds the sign-in to
 * that browser (`claimTenantMcpHandoff`); from there it is an ordinary
 * tenant sign-in whose code only the app's token endpoint redeems.
 */
export async function createTenantMcpAppAuthorization(
  projectId: string,
  input: AuthorizationRequest,
  now = new Date(),
) {
  const created = await insertAuthorization(projectId, input, "handoff", "app", now);
  return { requestId: created.requestId, handoffToken: created.browserToken };
}

/**
 * The browser arrived at the customer origin with the app's handoff token.
 * Spends it, once, and binds the sign-in to a fresh browser cookie instead,
 * so the token in the URL is worthless afterwards.
 */
export async function claimTenantMcpHandoff(
  projectId: string,
  requestId: string,
  handoffToken: string,
) {
  const browser = issueTenantMcpSecret("browser");
  const [row] = await db
    .update(tenantMcpAuthorizations)
    .set({ stage: "consent", browserBindingHash: browser.hash })
    .where(
      and(
        eq(tenantMcpAuthorizations.id, requestId),
        eq(tenantMcpAuthorizations.projectId, projectId),
        eq(tenantMcpAuthorizations.stage, "handoff"),
        eq(tenantMcpAuthorizations.audience, "app"),
        eq(
          tenantMcpAuthorizations.browserBindingHash,
          hashTenantMcpSecret("browser", handoffToken),
        ),
        live(),
      ),
    )
    .returning({ ...requestColumns, expiresAt: tenantMcpAuthorizations.expiresAt });
  return row ? { ...row, browserToken: browser.secret } : null;
}

/**
 * The person on the consent screen answered. Allowed, it moves on to the
 * customer's provider with a fresh `state`; denied, it ends. Either way only
 * from the browser that was shown the screen, and only once.
 */
export async function decideTenantMcpConsent(
  projectId: string,
  requestId: string,
  browserToken: string,
  allow: boolean,
) {
  const upstream = allow ? issueTenantMcpSecret("upstreamState") : null;
  const [row] = await db
    .update(tenantMcpAuthorizations)
    .set(
      upstream
        ? { stage: "upstream", upstreamStateHash: upstream.hash }
        : { stage: "done", expiresAt: new Date() },
    )
    .where(
      and(
        eq(tenantMcpAuthorizations.id, requestId),
        eq(tenantMcpAuthorizations.projectId, projectId),
        eq(tenantMcpAuthorizations.stage, "consent"),
        eq(
          tenantMcpAuthorizations.browserBindingHash,
          hashTenantMcpSecret("browser", browserToken),
        ),
        live(),
      ),
    )
    .returning(requestColumns);
  if (!row) return null;
  return { ...row, upstreamState: upstream?.secret ?? null };
}

/**
 * The customer's provider sent the browser back. Claims the sign-in its
 * `state` names, once, from the browser that started it.
 */
export async function claimTenantMcpCallback(
  projectId: string,
  upstreamState: string,
  browserTokenFor: (requestId: string) => string | null,
) {
  const [candidate] = await db
    .select({ id: tenantMcpAuthorizations.id })
    .from(tenantMcpAuthorizations)
    .where(
      and(
        eq(tenantMcpAuthorizations.projectId, projectId),
        eq(
          tenantMcpAuthorizations.upstreamStateHash,
          hashTenantMcpSecret("upstreamState", upstreamState),
        ),
      ),
    )
    .limit(1);
  if (!candidate) return null;
  const browserToken = browserTokenFor(candidate.id);
  if (browserToken === null) return null;
  const [row] = await db
    .update(tenantMcpAuthorizations)
    .set({ stage: "callback" })
    .where(
      and(
        eq(tenantMcpAuthorizations.id, candidate.id),
        eq(tenantMcpAuthorizations.stage, "upstream"),
        eq(
          tenantMcpAuthorizations.browserBindingHash,
          hashTenantMcpSecret("browser", browserToken),
        ),
        live(),
      ),
    )
    .returning(requestColumns);
  return row ?? null;
}

/**
 * The sign-in failed after its callback was claimed; nothing more may happen
 * to it. Only from `callback`: a sign-in that already has its code is left to
 * be redeemed or expire.
 */
export async function abandonTenantMcpAuthorization(requestId: string) {
  await db
    .update(tenantMcpAuthorizations)
    .set({ stage: "done", expiresAt: new Date() })
    .where(
      and(eq(tenantMcpAuthorizations.id, requestId), eq(tenantMcpAuthorizations.stage, "callback")),
    );
}

export type VerifiedSignIn = {
  readonly subject: string;
  readonly subjectLabel: string | null;
  readonly tenantKey: string;
  readonly permissionSetId: string;
  readonly constraints: readonly EmbedConstraint[];
  readonly upstreamRefreshToken: EncryptedSecretPayload | null;
};

/** Records who signed in and issues the single-use code the MCP client redeems. */
export async function issueTenantMcpCode(
  requestId: string,
  signIn: VerifiedSignIn,
  now = new Date(),
) {
  const code = issueTenantMcpSecret("code");
  const [row] = await db
    .update(tenantMcpAuthorizations)
    .set({
      stage: "code",
      codeHash: code.hash,
      subject: signIn.subject,
      subjectLabel: signIn.subjectLabel,
      tenantKey: signIn.tenantKey,
      permissionSetId: signIn.permissionSetId,
      constraints: [...signIn.constraints],
      upstreamRefreshToken: signIn.upstreamRefreshToken,
      expiresAt: new Date(now.getTime() + TENANT_MCP_CODE_TTL_MS),
    })
    .where(
      and(
        eq(tenantMcpAuthorizations.id, requestId),
        eq(tenantMcpAuthorizations.stage, "callback"),
        // The provider round trip can outlast the sign-in; a stale one gets no code.
        gt(tenantMcpAuthorizations.expiresAt, now),
      ),
    )
    .returning({ id: tenantMcpAuthorizations.id });
  return row ? code.secret : null;
}

/**
 * Redeems a code, exactly once and only before it expires. The caller then
 * checks the client, redirect URI and PKCE verifier against what it returns;
 * a code that fails those checks is spent anyway.
 */
export async function redeemTenantMcpCode(scope: TenantMcpTokenScope, code: string) {
  const [row] = await db
    .update(tenantMcpAuthorizations)
    // RETURNING reads the updated row, so what it carries is cleared afterwards.
    .set({ stage: "done" })
    .where(
      and(
        scope.audience === "app"
          ? eq(tenantMcpAuthorizations.audience, "app")
          : and(
              eq(tenantMcpAuthorizations.audience, "customer_origin"),
              eq(tenantMcpAuthorizations.projectId, scope.projectId),
            ),
        eq(tenantMcpAuthorizations.codeHash, hashTenantMcpSecret("code", code)),
        eq(tenantMcpAuthorizations.stage, "code"),
        live(),
      ),
    )
    .returning({
      ...requestColumns,
      projectId: tenantMcpAuthorizations.projectId,
      codeChallenge: tenantMcpAuthorizations.codeChallenge,
      subject: tenantMcpAuthorizations.subject,
      subjectLabel: tenantMcpAuthorizations.subjectLabel,
      tenantKey: tenantMcpAuthorizations.tenantKey,
      permissionSetId: tenantMcpAuthorizations.permissionSetId,
      constraints: tenantMcpAuthorizations.constraints,
      upstreamRefreshToken: tenantMcpAuthorizations.upstreamRefreshToken,
    });
  return row ?? null;
}

/** Deletes a finished sign-in, with the encrypted provider token it carried. */
export async function forgetTenantMcpAuthorization(requestId: string) {
  await db.delete(tenantMcpAuthorizations).where(eq(tenantMcpAuthorizations.id, requestId));
}
