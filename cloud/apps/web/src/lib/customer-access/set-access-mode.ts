import { KEY_ACCESS_MODES, type CUSTOMER_ACCESS_MODES } from "@/lib/customer-access/access-mode";
import { readCustomerAccess, saveCustomerAccessMode } from "@/lib/customer-access/store";
import { userActor } from "@/lib/audit/events";
import { createGatewayCredential, revokeGatewayCredential } from "@/lib/gateway-credentials/store";

/**
 * Customer access changes for every caller: the Customer access page and the
 * operation registry. It returns an outcome the caller turns into
 * its own response; the checks and side effects live here once.
 */

type AccessMode = (typeof CUSTOMER_ACCESS_MODES)[number];

const KEY_LABELS = {
  minted: "Token minting (Customers)",
  backend: "Backend, many customers (Customers)",
} as const;

/**
 * Records how the app identifies its users. With `key`, also creates the
 * server key the mode uses, for any customer, and returns its token this once.
 * A key nobody saw and nothing records is revoked if saving fails.
 */
export async function setCustomerAccessMode(input: {
  readonly projectId: string;
  readonly userId: string;
  readonly mode: AccessMode;
  readonly key?: { readonly roles: readonly string[]; readonly scopes: readonly string[] };
}) {
  let created: Awaited<ReturnType<typeof createGatewayCredential>> | null = null;
  try {
    if (input.key && KEY_ACCESS_MODES.has(input.mode)) {
      created = await createGatewayCredential({
        projectId: input.projectId,
        createdByUserId: input.userId,
        label: KEY_LABELS[input.mode as keyof typeof KEY_LABELS],
        roles: [...input.key.roles],
        scopes: [...input.key.scopes],
        tenantAuthority: { kind: "trusted-server" },
      });
    }
    await saveCustomerAccessMode(input.projectId, {
      mode: input.mode,
      userId: input.userId,
      ...(created ? { credentialId: created.id } : {}),
    });
    const access = await readCustomerAccess(input.projectId);
    return {
      access: { mode: access.mode, completedAt: access.completedAt, credential: access.credential },
      ...(created ? { token: created.token } : {}),
    };
  } catch (error) {
    if (created) {
      await revokeGatewayCredential(input.projectId, created.id, {
        actor: userActor(input.userId),
      }).catch(() => undefined);
    }
    throw error;
  }
}
