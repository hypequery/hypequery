import { z } from "zod";

import { defineOperation } from "./define";
import { OperationError } from "./errors";
import { revoked, uuid } from "./utils/shapes";

/**
 * A member's own management tokens. Listing and revoking are
 * operations; creating one is CLI sign-in only, so no surface returns a new
 * token's secret and the connector can never mint one (decision 0019 §3).
 */

const token = z.object({
  id: z.string(),
  label: z.string(),
  tokenPrefix: z.string(),
  createdVia: z.string(),
  project: z.string().nullable(),
  capabilities: z.array(z.string()).nullable(),
  createdAt: z.string(),
  expiresAt: z.string(),
  lastUsedAt: z.string().nullable(),
  revokedAt: z.string().nullable(),
  current: z.boolean(),
});

export const managementTokensList = defineOperation({
  name: "managementTokens.list",
  summary:
    "List your management tokens in this organisation (CLI sign-ins), with when each was last used.",
  scope: "organization",
  capability: "workspace:view",
  destructive: false,
  http: { method: "GET", path: "/org/management-tokens" },
  input: z.object({}),
  output: z.object({ tokens: z.array(token) }),
  errors: [],
  handler: async ({ actor }) => {
    const { listManagementTokens } = await import("@/lib/management-tokens/store");
    const tokens = await listManagementTokens(actor.organizationId, actor.userId);
    return {
      tokens: tokens.map((row) => ({ ...row, current: row.id === actor.managementToken?.id })),
    };
  },
});

export const managementTokensRevoke = defineOperation({
  name: "managementTokens.revoke",
  summary: "Revoke one of your management tokens; the CLI using it is signed out on its next call.",
  scope: "organization",
  // The capability that issues these tokens (CLI sign-in), not a view one: it
  // changes something. It reaches only the caller's own tokens whatever the
  // role, because the store matches the token on the caller's user id; an
  // Admin ends someone else's sign-ins by removing them (`members.remove`).
  capability: "cli:authorize",
  destructive: true,
  http: { method: "DELETE", path: "/org/management-tokens/{token}" },
  input: z.object({ token: uuid }),
  output: revoked,
  errors: ["MANAGEMENT_TOKEN_NOT_FOUND"],
  // A project-limited token may sign itself out over `/v1`, and nothing more:
  // the handler refuses it any other token of its member's.
  allowProjectLimitedTokens: true,
  handler: async ({ actor }, input) => {
    if (actor.managementToken?.projectId && input.token !== actor.managementToken.id) {
      throw new OperationError(
        "FORBIDDEN",
        "This token is limited to one project, so it can revoke only itself.",
      );
    }
    const { revokeManagementToken } = await import("@/lib/management-tokens/store");
    const revoked = await revokeManagementToken({
      organizationId: actor.organizationId,
      userId: actor.userId,
      tokenId: input.token,
    });
    if (!revoked) {
      throw new OperationError(
        "MANAGEMENT_TOKEN_NOT_FOUND",
        "You have no active management token with that id here.",
      );
    }
    return { revoked: true as const };
  },
});
