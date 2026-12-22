import { readActiveDeploymentContract } from "@/lib/control-plane/active-contract";
import { serverEnvironment } from "@/lib/config/server-environment";
import { findEmbedTenant, listEmbedPermissionSets } from "@/lib/embed-access/store";
import { checkJwks, embedJwksCache } from "@/lib/embed-jwt/jwks";
import { readEmbedJwtIssuer } from "@/lib/embed-jwt/store";
import { readEmbedSettings } from "@/lib/embed-settings/store";
import { readLiveServerCredential } from "@/lib/gateway-credentials/store";
import { handleMemberExecuteRequest } from "@/lib/gateway/execute-handler";
import type { ProveDependencies } from "../customer-access/prove";
import { readCustomerAccess } from "../customer-access/store";

/** Prove it against the real stores and the real gateway handlers. */
export function proveDependencies(): ProveDependencies {
  return {
    readAccess: readCustomerAccess,
    readTenantRegistration: async (projectId) =>
      (await readEmbedSettings(projectId)).tenantRegistration,
    readIssuer: readEmbedJwtIssuer,
    readContract: readActiveDeploymentContract,
    listPermissionSets: listEmbedPermissionSets,
    findTenant: findEmbedTenant,
    readCredential: (credentialId, target) => readLiveServerCredential(credentialId, target),
    checkJwks,
    keysFor: embedJwksCache,
    signingKeys: () => serverEnvironment().embedSigningKeys,
    customerGateway: async (request, path) => {
      // The customer origin's own dispatcher: origin policy, end-user tokens, CORS.
      const { dispatchCustomerGatewayRequest } = await import("@/lib/customer-gateway/router");
      return dispatchCustomerGatewayRequest(request, {
        params: Promise.resolve({ path: [...path] }),
      });
    },
    memberGateway: (member, request, path, target, snapshot) =>
      handleMemberExecuteRequest(
        request,
        [...path],
        { target, readSnapshot: async () => snapshot },
        member,
      ),
  };
}
