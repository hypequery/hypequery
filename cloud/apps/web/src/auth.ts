import { APIError, betterAuth } from "better-auth";
import { createAuthMiddleware, getSessionFromCtx, isAPIError } from "better-auth/api";
import { cimd } from "@better-auth/cimd";
import { fetchClientMetadataResource } from "@better-auth/cimd/node";
import { oauthProvider } from "@better-auth/oauth-provider";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { bearer, genericOAuth, magicLink, organization } from "better-auth/plugins";
import { defaultRoles, memberAc } from "better-auth/plugins/organization/access";
import { nextCookies } from "better-auth/next-js";
import { asc, eq } from "drizzle-orm";
import { db } from "@/db";
import * as schema from "@/db/schema";
import { member } from "@/db/schema";
import { serverEnvironment } from "@/lib/config/server-environment";
import { sendMail } from "@/lib/mail/transport";
import { mustUseSso, OIDC_PROVIDER_ID } from "@/lib/sign-in/config";
import { admitNewAccount, joinDefaultOrganization } from "@/lib/sign-in/new-accounts";
import { SSO_REQUIRED, SSO_REQUIRED_MESSAGE } from "@/lib/sign-in/refusals";
import { escapeHtml } from "@/lib/text/html-escape";
import { canInviteEmail, parseOrganizationAccessPolicy } from "@/lib/organizations/access-policy";
import { actingMemberSession } from "@/lib/organizations/acting-member";
import { revokeMemberCredentials } from "@/lib/members/member-credentials";
import { mayCreateOrganization } from "@/lib/organizations/creation";
import { canAssignRole, canInviteAsRole } from "@/lib/organizations/capabilities";
import { getLiveMcpOAuthGrant } from "@/lib/mcp-oauth/provider-grants";
import { currentAuditRequestActor } from "@/lib/audit/actor";
import { SYSTEM_ACTOR, userActor, type AuditActor } from "@/lib/audit/events";
import { authorizationServerListingMetadata } from "@/lib/endpoints/app-listing";
import { dropOrganizationUploads } from "@/lib/uploads/lifecycle";
import { CLIENT_ADDRESS_HEADER } from "@/lib/http/client-address";
import {
  auditInvitationAccepted,
  auditInvitationCanceled,
  auditInvitationCreated,
  auditMemberLeft,
  auditMemberRemoved,
  auditMemberRoleChanged,
  auditOrganizationUpdated,
} from "@/lib/audit/members";

/**
 * Better Auth instance (replaces NextAuth/Auth.js).
 *
 *  - magicLink        → passwordless email-link sign-in (via Resend)
 *  - organization     → control-plane multi-tenancy: orgs, members, roles,
 *                       invitations. Replaces the hand-rolled
 *                       org/membership tables from the Phase-1 skeleton.
 *  - nextCookies      → lets server actions that set a session (magic-link
 *                       verify) write the session cookie via Next's cookies().
 *  - drizzleAdapter   → sessions/verifications/orgs live in our Neon
 *                       Postgres on Drizzle. No auth lock-in, pg_dump portable.
 *
 * Env (compatible with the existing .env):
 *   BETTER_AUTH_SECRET (falls back to AUTH_SECRET)
 *   BETTER_AUTH_URL    (falls back to http://localhost:3000)
 *   AUTH_RESEND_KEY or SMTP_CONNECTION_URL, with EMAIL_FROM (mail; optional
 *                      on a self-hosted instance)
 *   GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET and the other providers in
 *                      lib/sign-in/config.ts
 *
 * Sign-in methods come from `environment.signIn` (decision 0034 §9). Our
 * hosted deployment has magic links and Google. A self-hosted instance adds
 * email and password, and works with no mail at all.
 */

const environment = serverEnvironment();
const signIn = environment.signIn;

/** Paths where an address signs in or resets without a provider. */
const PASSWORD_OR_LINK_PATHS: ReadonlySet<string> = new Set([
  "/sign-in/email",
  "/sign-up/email",
  "/sign-in/magic-link",
  "/request-password-reset",
]);

function brandedEmail({
  heading,
  body,
  action,
  actionLabel,
  footnote,
}: {
  heading: string;
  body: string;
  action: string;
  actionLabel: string;
  footnote: string;
}) {
  const safeHeading = escapeHtml(heading);
  const safeBody = escapeHtml(body);
  const safeAction = escapeHtml(action);
  const safeActionLabel = escapeHtml(actionLabel);
  const safeFootnote = escapeHtml(footnote);
  return `<!doctype html>
<html>
  <body style="margin:0;background:#f5f3ee;color:#1a1a1a;font-family:Arial,sans-serif">
    <div style="max-width:520px;margin:0 auto;padding:48px 24px">
      <div style="margin-bottom:36px">
        <strong style="font-size:16px;letter-spacing:-0.4px">hypequery</strong>
      </div>
      <h1 style="margin:0 0 14px;font-size:24px;line-height:1.2">${safeHeading}</h1>
      <p style="margin:0 0 28px;color:#5a5d63;font-size:15px;line-height:1.6">${safeBody}</p>
      <a href="${safeAction}" style="display:inline-block;background:#1a1a1a;color:#fff;padding:12px 18px;text-decoration:none;font-size:13px;font-weight:600">${safeActionLabel}</a>
      <p style="margin:32px 0 0;color:#8b8d92;font-size:12px;line-height:1.6">${safeFootnote}</p>
    </div>
  </body>
</html>`;
}

/**
 * The organisation a returning user lands in. Oldest membership first, so the
 * choice stays stable across sign-ins rather than shifting when they join
 * another organisation.
 */
async function homeOrganizationId(userId: string) {
  const memberships = await db
    .select({ organizationId: member.organizationId })
    .from(member)
    .where(eq(member.userId, userId))
    .orderBy(asc(member.createdAt))
    .limit(1);
  return memberships[0]?.organizationId;
}

/**
 * A membership that ended (removal or leaving) takes the member's own tokens
 * and grants with it, so joining again never brings them back
 * (lib/organizations/member-credentials.ts). A removal revokes before and
 * after the delete; leaving only after, since it fires no before hook. A
 * failure is logged and rethrown: the request fails loudly instead of
 * reporting a clean removal that left credentials behind.
 */
async function endMemberCredentials(organizationId: string, userId: string, actor: AuditActor) {
  try {
    await revokeMemberCredentials({ organizationId, userId, actor });
  } catch (error) {
    console.error("Could not revoke a former member's credentials.", {
      organizationId,
      userId,
      error,
    });
    throw error;
  }
}

export const auth = betterAuth({
  secret: environment.authSecret,
  baseURL: environment.authURL,
  database: drizzleAdapter(db, {
    provider: "pg",
    schema,
  }),
  // Every Better Auth cookie stays host-only on app.hypequery.com.
  // Customer gateways are served on *.hypequery.app (decision 0007), so never
  // set a cookie Domain here. Secure follows BETTER_AUTH_URL, which production
  // requires to be https. Asserted in auth-cookies.test.ts.
  advanced: {
    crossSubDomainCookies: { enabled: false },
    // Rate limits key on the address `clientAddress()` trusts, which the auth
    // route stamps into this header (auth-rate-limit.test.ts). Better Auth's
    // own `x-forwarded-for` reading finds no client behind the load balancer.
    ipAddress: { ipAddressHeaders: [CLIENT_ADDRESS_HEADER] },
  },
  hooks: {
    // A registry operation acting for a member it authenticated with a
    // management token or a connector grant (lib/organizations/acting-member.ts).
    // Only the member-change and organisation-update endpoints, only inside that operation.
    before: createAuthMiddleware(async (ctx) => {
      const acting = actingMemberSession(ctx.path);
      if (acting) ctx.context.session = acting as unknown as typeof ctx.context.session;
      // AUTH_DOMAINS_WITH_SSO_ENFORCEMENT: these domains sign in through a provider only.
      if (signIn.ssoEnforcedDomains.length > 0 && PASSWORD_OR_LINK_PATHS.has(ctx.path)) {
        const email = (ctx.body as { email?: unknown } | undefined)?.email;
        if (typeof email === "string" && mustUseSso(email, signIn)) {
          throw new APIError("FORBIDDEN", { code: SSO_REQUIRED, message: SSO_REQUIRED_MESSAGE });
        }
      }
    }),
    // Leaving fires no organization hook, so audit it from the response.
    after: createAuthMiddleware(async (ctx) => {
      if (ctx.path !== "/organization/leave") return;
      const left = ctx.context.returned;
      if (!left || isAPIError(left) || left instanceof Response) return;
      const member = left as { id: string; userId: string; role: string; organizationId: string };
      await auditMemberLeft({
        member,
        // The session cookie outlives the membership; it names who left.
        user: (await getSessionFromCtx(ctx).catch(() => null))?.user,
      });
      await endMemberCredentials(member.organizationId, member.userId, userActor(member.userId));
    }),
  },
  databaseHooks: {
    user: {
      create: {
        // With AUTH_DISABLE_SIGNUP, sign-in creates an account only for an
        // email with an invitation. Existing users never reach this hook.
        before: async (user) => {
          await admitNewAccount(user, signIn);
        },
        after: async (user) => {
          // HYPEQUERY_DEFAULT_ORG_ID: before the session is made, so it opens in that organisation.
          await joinDefaultOrganization(user, signIn);
        },
      },
    },
    session: {
      create: {
        // Nothing else sets the active organisation outside onboarding, so
        // without this every returning sign-in produces a session that
        // getFullOrganization cannot resolve, and the user is bounced back
        // through onboarding. A brand-new user has no membership yet and
        // correctly starts there.
        before: async (session) => ({
          data: {
            ...session,
            activeOrganizationId: await homeOrganizationId(session.userId),
          },
        }),
      },
    },
  },
  account: {
    accountLinking: {
      enabled: true,
      // Linking must start from an authenticated Settings session. A matching
      // email from a social provider is not sufficient on its own.
      disableImplicitLinking: true,
    },
  },
  socialProviders: {
    ...(signIn.google ? { google: { ...signIn.google, prompt: "select_account" as const } } : {}),
    ...(signIn.github ? { github: signIn.github } : {}),
    ...(signIn.gitlab ? { gitlab: signIn.gitlab } : {}),
    ...(signIn.microsoft ? { microsoft: signIn.microsoft } : {}),
  },
  emailAndPassword: {
    // Never on our hosted deployment (decision 0034 §9).
    enabled: signIn.password,
    minPasswordLength: 10,
    // With mail, an address is proven before the account can sign in, so
    // nobody takes an invitation addressed to someone else. Without mail it
    // can't be proven: see docs/self-hosting/sign-in-and-email.md.
    requireEmailVerification: signIn.mail !== null,
    ...(signIn.mail !== null
      ? {
          sendResetPassword: async ({ user, url }: { user: { email: string }; url: string }) => {
            await sendMail({
              to: user.email,
              subject: "Reset your hypequery password",
              text: `Reset your hypequery password by opening this link:\n\n${url}\n\nIf you didn't ask for it, you can ignore this email.`,
              html: brandedEmail({
                heading: "Reset your password",
                body: "Use the link below to choose a new password.",
                action: url,
                actionLabel: "Reset password",
                footnote: "If you didn’t ask for this, you can safely ignore this email.",
              }),
            });
          },
        }
      : {}),
  },
  emailVerification: {
    sendOnSignUp: signIn.password && signIn.mail !== null,
    autoSignInAfterVerification: true,
    sendVerificationEmail: async ({ user, url }) => {
      await sendMail({
        to: user.email,
        subject: "Confirm your email for hypequery",
        text: `Confirm your email address by opening this link:\n\n${url}`,
        html: brandedEmail({
          heading: "Confirm your email",
          body: "Use the link below to confirm your address and sign in.",
          action: url,
          actionLabel: "Confirm email",
          footnote: "If you didn’t create an account, you can safely ignore this email.",
        }),
      });
    },
  },
  plugins: [
    oauthProvider({
      loginPage: "/login",
      consentPage: "/oauth/authorize",
      disableJwtPlugin: true,
      prefix: { opaqueAccessToken: "hqmcp_", refreshToken: "hqmcp_rt_" },
      schema: { oauthClient: { modelName: "mcpOAuthClient" } },
      // Per-target MCP endpoints use mcp:invoke; the member connector (`/mcp`)
      // uses its own scopes (decision 0019). Each resource lists which.
      scopes: ["mcp:invoke", "offline_access", "data:read", "manage:read", "manage:write", "build"],
      allowDynamicClientRegistration: true,
      allowUnauthenticatedClientRegistration: true,
      // The app checks the target and the exact product grant at consent and on
      // every gateway call. Resource URLs are created as deployments appear.
      enforcePerClientResources: false,
      extensions: [
        {
          // Documentation, and the privacy policy and terms once
          // published, on both discovery documents.
          metadata: () => authorizationServerListingMetadata(),
          claims: {
            accessToken: async ({ user, client, resources }) => {
              if (!user || resources?.length !== 1) return {};
              const grant = await getLiveMcpOAuthGrant(user.id, client.clientId, resources[0]!);
              return grant ? { cloud_grant: grant } : {};
            },
          },
        },
      ],
    }),
    cimd({ fetchClientMetadataResource, metadataProfile: "mcp-2026-07-28" }),
    // Keeps browser-session bearer access available for the app's control-plane UI
    // calls. The deployment CLI uses independently revocable hqdp_v1_ tokens.
    bearer(),
    // Any OpenID Connect provider (AUTH_OIDC_*). Always registered, so the
    // plugin list has one type; with no provider configured it serves none.
    genericOAuth({
      config: signIn.oidc
        ? [
            {
              providerId: OIDC_PROVIDER_ID,
              clientId: signIn.oidc.clientId,
              clientSecret: signIn.oidc.clientSecret,
              discoveryUrl: `${signIn.oidc.issuer}/.well-known/openid-configuration`,
              scopes: ["openid", "email", "profile"],
              pkce: true,
            },
          ]
        : [],
    }),
    magicLink({
      sendMagicLink: async ({ email, url }) => {
        // An instance without mail has no magic links; its sign-in page doesn't offer one.
        if (signIn.mail === null) {
          throw new APIError("BAD_REQUEST", { message: "Email sign-in isn't available here." });
        }
        await sendMail({
          to: email,
          subject: "Sign in to hypequery",
          text: `Sign in to hypequery by opening this link:\n\n${url}\n\nThis link expires in 5 minutes. If you didn't request it, you can ignore this email.`,
          html: brandedEmail({
            heading: "Sign in to hypequery",
            body: "Use the secure link below to continue to your workspace.",
            action: url,
            actionLabel: "Sign in",
            footnote:
              "This link expires in 5 minutes. If you didn’t request it, you can safely ignore this email.",
          }),
        });
      },
    }),
    organization({
      // The one check on creating an organisation, whichever way the request came in.
      allowUserToCreateOrganization: (user) => mayCreateOrganization(user),
      // Capabilities live in lib/organizations/capabilities.ts; Better Auth only
      // needs to know the role names and who may manage members.
      roles: { ...defaultRoles, analyst: memberAc },
      // Self-hosted with mail: only a proven address accepts an invitation sent to it.
      requireEmailVerificationOnInvitation: !signIn.hosted && signIn.mail !== null,
      organizationHooks: {
        beforeUpdateMemberRole: async ({ newRole }) => {
          if (!canAssignRole(newRole)) {
            throw new APIError("BAD_REQUEST", {
              message: "Members can be a Developer, an Admin or the Owner.",
            });
          }
        },
        // Member and invitation changes reach the organization audit log.
        afterUpdateMemberRole: auditMemberRoleChanged,
        // Revoke before the membership row goes, after Better Auth's own checks
        // (permission, last Owner) have passed. If revocation fails the removal
        // fails too and can be retried; after the delete a retry would find no
        // member and leave the credentials live. A removal that then fails
        // anyway leaves a member who signs in again: safe.
        beforeRemoveMember: async (data) => {
          const remover = currentAuditRequestActor();
          await endMemberCredentials(
            data.organization.id,
            data.member.userId,
            remover ? userActor(remover.userId, remover.credentialId) : SYSTEM_ACTOR,
          );
        },
        afterRemoveMember: async (data) => {
          await auditMemberRemoved(data);
          const remover = currentAuditRequestActor();
          // Again after the delete, for anything issued in between; idempotent.
          await endMemberCredentials(
            data.organization.id,
            data.member.userId,
            remover ? userActor(remover.userId, remover.credentialId) : SYSTEM_ACTOR,
          );
        },
        afterCreateInvitation: auditInvitationCreated,
        afterCancelInvitation: auditInvitationCanceled,
        afterAcceptInvitation: auditInvitationAccepted,
        // Renaming the organisation or its slug, from the dashboard or `organization.update`.
        afterUpdateOrganization: auditOrganizationUpdated,
        // Queue drops of every project's uploaded data before the
        // organisation goes (csv_upload rows survive the cascade). Throwing
        // here fails the deletion rather than orphaning uploaded data.
        beforeDeleteOrganization: async ({ organization }) => {
          await dropOrganizationUploads(organization.id);
        },
        beforeCreateInvitation: async ({ invitation, organization }) => {
          if (!canInviteAsRole(invitation.role)) {
            throw new APIError("BAD_REQUEST", {
              message: "Invite people as a Developer or an Admin.",
            });
          }
          const policy = parseOrganizationAccessPolicy(organization.metadata);
          if (!canInviteEmail(invitation.email, policy)) {
            throw new APIError("FORBIDDEN", {
              message: "This email domain is not approved for the organisation.",
            });
          }
        },
      },
      sendInvitationEmail: async (data) => {
        const inviteLink = `${environment.authURL}/accept-invitation?invitationId=${data.id}`;
        const inviter = data.inviter.user.name ?? data.inviter.user.email;
        // Without mail the admin copies the link from Settings › Members instead.
        if (signIn.mail === null) return;
        await sendMail({
          to: data.email,
          subject: `Join ${data.organization.name} on hypequery`,
          text: `${inviter} invited you to join ${data.organization.name}.\n\nAccept the invitation:\n\n${inviteLink}`,
          html: brandedEmail({
            heading: `Join ${data.organization.name}`,
            body: `${inviter} invited you to collaborate in their hypequery workspace.`,
            action: inviteLink,
            actionLabel: "Accept invitation",
            footnote: "Only accept this invitation if you recognise the organisation and sender.",
          }),
        });
      },
    }),
    nextCookies(),
  ],
});

export type Session = typeof auth.$Infer.Session;
