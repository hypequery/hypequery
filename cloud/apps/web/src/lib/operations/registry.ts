import type { OperationDefinition, OperationMethod } from "./define";
import { matchOperationPath } from "./path-match";
import {
  connectionsGet,
  connectionsQueryHistory,
  connectionsSave,
  connectionsSetQueryHistory,
  connectionsLink,
  connectionsTest,
} from "./connections";
import {
  customerLimitsGet,
  customerLimitsSet,
  permissionSetsCreate,
  permissionSetsList,
  permissionSetsRemove,
  permissionSetsUpdate,
  tenantGrantsList,
  tenantGrantsRevoke,
  tenantGrantsRevokeTenant,
  tenantsCreate,
  tenantsList,
  tenantsRemove,
  tenantsUpdate,
} from "./customers";
import {
  customerAccessCreateKey,
  customerAccessGet,
  customerAccessProve,
  customerAccessSetMode,
  customerSettingsGet,
  customerSettingsSet,
  jwtIssuerGet,
  jwtIssuerRemove,
  jwtIssuerSave,
  oidcClientGet,
  oidcClientRemove,
  oidcClientSave,
  signingKeysCreate,
  signingKeysList,
  signingKeysRevoke,
} from "./customer-auth";
import { customerContextGet, customerContextSet } from "./customer-context";
import { feedbackCreate } from "./feedback";
import { customerAppGet, customerAppSet } from "./customer-app";
import { auditList, logsGet, logsQuery, usageGet } from "./observability";
import {
  apiKeysCreate,
  apiKeysList,
  apiKeysRevoke,
  deployKeysCreate,
  deployKeysList,
  deployKeysRevoke,
} from "./keys";
import { managementTokensList, managementTokensRevoke } from "./management-tokens";
import {
  membersCancelInvitation,
  membersChangeRole,
  membersInvite,
  membersList,
  membersRemove,
  orgAccessPolicyGet,
  orgAccessPolicySet,
  organizationUpdate,
} from "./members";
import {
  projectsConnectInfo,
  projectsCreate,
  projectsGet,
  projectsList,
  projectsRename,
} from "./projects";
import {
  draftsApplyUpdate,
  draftsArchived,
  draftsDelete,
  draftsGet,
  draftsImpact,
  draftsRefreshBase,
  draftsRename,
  draftsReopen,
  draftsUpdate,
} from "./draft-lifecycle";
import { draftsEvidence, draftsReplay } from "./draft-evidence";
import {
  customerScopeConfirmShared,
  customerScopeList,
  samplePolicyGet,
  samplePolicySet,
} from "./customer-scope";
import {
  draftsAnswer,
  draftsFindings,
  draftsRun,
  draftsRunStatus,
  draftsSetup,
} from "./draft-onboarding";
import {
  draftsChecks,
  draftsList,
  draftsOpen,
  draftsPromote,
  draftsReview,
  draftsSave,
} from "./drafts-publish";
import { releasesGet, releasesList, releasesRollback, releasesStatus } from "./releases";

/**
 * Every app operation. Adding one here mounts its `/v1` route and puts it in
 * `operations-v1.json`; the parity check compares this list with the
 * dashboard's routes.
 */
export const OPERATIONS: readonly OperationDefinition[] = [
  projectsList,
  projectsGet,
  projectsConnectInfo,
  projectsCreate,
  projectsRename,
  releasesStatus,
  releasesList,
  releasesGet,
  releasesRollback,
  draftsList,
  draftsOpen,
  draftsSave,
  draftsReview,
  draftsChecks,
  draftsPromote,
  draftsGet,
  draftsRename,
  draftsDelete,
  draftsArchived,
  draftsReopen,
  draftsImpact,
  draftsEvidence,
  draftsReplay,
  draftsUpdate,
  draftsApplyUpdate,
  draftsRefreshBase,
  draftsSetup,
  draftsFindings,
  draftsAnswer,
  draftsRunStatus,
  draftsRun,
  customerScopeList,
  customerScopeConfirmShared,
  samplePolicyGet,
  samplePolicySet,
  connectionsGet,
  connectionsSave,
  connectionsLink,
  connectionsTest,
  connectionsQueryHistory,
  connectionsSetQueryHistory,
  logsQuery,
  logsGet,
  usageGet,
  auditList,
  tenantsList,
  tenantsCreate,
  tenantsUpdate,
  tenantsRemove,
  permissionSetsList,
  permissionSetsCreate,
  permissionSetsUpdate,
  permissionSetsRemove,
  customerLimitsGet,
  customerLimitsSet,
  customerContextGet,
  customerContextSet,
  tenantGrantsList,
  tenantGrantsRevokeTenant,
  tenantGrantsRevoke,
  customerAccessGet,
  customerAccessSetMode,
  customerAccessCreateKey,
  customerAccessProve,
  customerSettingsGet,
  customerSettingsSet,
  jwtIssuerGet,
  jwtIssuerSave,
  jwtIssuerRemove,
  oidcClientGet,
  oidcClientSave,
  oidcClientRemove,
  signingKeysList,
  signingKeysCreate,
  signingKeysRevoke,
  customerAppGet,
  customerAppSet,
  membersList,
  membersInvite,
  membersCancelInvitation,
  membersChangeRole,
  membersRemove,
  orgAccessPolicyGet,
  orgAccessPolicySet,
  organizationUpdate,
  deployKeysList,
  deployKeysCreate,
  deployKeysRevoke,
  apiKeysList,
  apiKeysCreate,
  apiKeysRevoke,
  managementTokensList,
  managementTokensRevoke,
  feedbackCreate,
] as readonly OperationDefinition[];

export type MatchedOperation = {
  readonly operation: OperationDefinition;
  readonly params: Record<string, string>;
};

export function findOperation(
  method: string,
  segments: readonly string[],
  operations: readonly OperationDefinition[] = OPERATIONS,
): MatchedOperation | null {
  // A literal segment beats a parameter (`/releases/live` over `/releases/{version}`),
  // so the order operations are listed in never decides a route.
  let best: MatchedOperation | null = null;
  for (const operation of operations) {
    if (operation.http.method !== (method as OperationMethod)) continue;
    const params = matchOperationPath(operation.http.path, segments);
    if (params && (!best || Object.keys(params).length < Object.keys(best.params).length)) {
      best = { operation, params };
    }
  }
  return best;
}
