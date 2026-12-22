import { DeploymentIntakeError, type DeploymentSubmissionStore } from "@hypequery/deployment";
import { prepareProtocolDeploymentReleaseEnvelope } from "@hypequery/protocol";
import { getClickHouseConnection } from "@/lib/clickhouse/connection-store";
import {
  markDeploymentOperationActivating,
  markDeploymentOperationFailed,
  markDeploymentOperationLive,
  markDeploymentOperationValidating,
} from "@/lib/control-plane/deployment-operations";
import type { CloudDeploymentPrincipal, CloudDeploymentTargetAccess } from "./access";
import { resolveDeploymentTargetAccess } from "./access";
import { postgresDeploymentActivationRegistry } from "./activation-registry";
import { withDirectDeployment } from "./authoring";
import { activateAcceptedRelease } from "./auto-activation";
import { currentDeploymentSubmissionGuard } from "./deployment-guard";
import { enforceDeploymentSubmissionGuard } from "./deployment-guard-store";
import { currentDraftSubmission, storeDraftRelease } from "./drafts";
import { activationActor, principalCredentialId } from "./principal";
import {
  bundleFiles,
  persistRelease,
  releaseEnvelopeMatches,
  type StoreAndActivateReleaseInput,
  type VerifiedStoredDeploymentFile,
} from "./release-store";
import { recordIntakeWarnings, sourceDatabaseWarnings } from "./source-databases";
import { withVersionActivation } from "./version-activation";
import { CLOUD_DEPLOYMENT_ACCEPTS } from "./deployment-accepts";

/**
 * Submission intake: a verified CLI or the app's release is stored, then made
 * live (or, for a draft save, only stored). Release storage is
 * release-store.ts and the activation registry activation-registry.ts; both
 * are re-exported here for the modules that import them from this one.
 */

export {
  draftPromotionCompleted,
  postgresDeploymentActivationRegistry,
  type DeploymentActivationRefusal,
} from "./activation-registry";
export {
  persistRelease,
  readReleaseSource,
  readVerifiedStoredDeploymentRelease,
  type StoreAndActivateReleaseInput,
  type VerifiedStoredDeploymentBundle,
  type VerifiedStoredDeploymentFile,
  type VerifiedStoredDeploymentRelease,
} from "./release-store";

/**
 * Persists a verified bundle and release, then activates it. Shared by CLI
 * submissions and the app's AI chat publishes so both produce ordinary immutable
 * releases. The caller has already marked the operation as validating.
 */
export async function storeAndActivateRelease(
  input: StoreAndActivateReleaseInput & {
    /**
     * The operation attempt this submission moved into validating; null when
     * another in-flight submission owns the row, so a failure here is not
     * recorded over it. Undefined records the failure on whatever attempt is in flight.
     */
    readonly operationAttempt?: number | null;
  },
): Promise<"accepted" | "already-exists"> {
  const { access, releaseIdentity } = input;
  let stage: "validating" | "activating" = "validating";
  let result: "accepted" | "already-exists";
  try {
    await enforceDeploymentSubmissionGuard({
      projectId: access.projectId,
      releaseIdentity,
      source: input.source,
    });

    result = await persistRelease(input);
    const current =
      result === "already-exists"
        ? await postgresDeploymentActivationRegistry.current(input.release.target)
        : undefined;
    if (current?.releaseIdentity !== releaseIdentity) {
      stage = "activating";
      await markDeploymentOperationActivating(releaseIdentity);
      await withVersionActivation(activationActor(input.principal), () =>
        withDirectDeployment(() =>
          activateAcceptedRelease(
            postgresDeploymentActivationRegistry,
            input.release.target,
            releaseIdentity,
            currentDeploymentSubmissionGuard().expectedRevision,
          ),
        ),
      );
    }
  } catch (error) {
    await markStoreFailure(releaseIdentity, stage, input.operationAttempt);
    throw error;
  }
  // The release is live once activation committed: failing to record that
  // must not report the deployment as failed (the activate route agrees).
  await markDeploymentOperationLive(releaseIdentity).catch((operationError) => {
    console.error("Could not update deployment operation.", operationError);
  });
  return result;
}

async function markStoreFailure(
  releaseIdentity: string,
  stage: "validating" | "activating",
  attempt?: number | null,
) {
  if (attempt === null) return;
  await markDeploymentOperationFailed(
    releaseIdentity,
    {
      code:
        stage === "activating"
          ? "HQ_DEPLOYMENT_ACTIVATION_FAILED"
          : "HQ_DEPLOYMENT_VALIDATION_FAILED",
      message:
        stage === "activating"
          ? "The release was stored but could not be made live."
          : "The deployment could not be validated and stored.",
    },
    attempt,
  ).catch((operationError) => {
    console.error("Could not record deployment failure.", operationError);
  });
}

/** Warns, never refuses (decision 0018 §4); a failed lookup only loses the warning. */
async function recordSourceDatabaseWarnings(
  access: CloudDeploymentTargetAccess,
  datasets: Parameters<typeof sourceDatabaseWarnings>[0],
) {
  try {
    const connection = await getClickHouseConnection(access.organizationId, access.projectId);
    recordIntakeWarnings(sourceDatabaseWarnings(datasets, connection));
  } catch (error) {
    console.error("Could not check dataset source databases.", error);
  }
}

export const postgresDeploymentSubmissionStore: DeploymentSubmissionStore<CloudDeploymentPrincipal> =
  {
    async accept(submission) {
      if (
        !releaseEnvelopeMatches(prepareProtocolDeploymentReleaseEnvelope(submission.release), {
          identity: submission.releaseIdentity,
          canonical: submission.releaseCanonical,
          bundleIdentity: submission.bundle.identity,
        })
      ) {
        throw new Error("Verified deployment submission identities are inconsistent.");
      }
      const access = await resolveDeploymentTargetAccess(
        submission.principal,
        submission.release.target,
      );
      if (!access) throw new Error("Authorized deployment target no longer exists.");
      // Contract 2 and 3 (RFC 0015), stored exactly as Core's intake verified
      // them: the bundle is signed and each version has its own identity
      // domain, so a contract 2 is never rewritten as contract 3.
      const { contract } = submission.bundle;
      const accepts = CLOUD_DEPLOYMENT_ACCEPTS;
      if (
        !(accepts.deploymentContract as readonly number[]).includes(contract.version) ||
        !(accepts.bundle as readonly number[]).includes(submission.bundle.manifest.version)
      )
        throw new DeploymentIntakeError(
          "HQ_INTAKE_BAD_REQUEST",
          `This hypequery instance accepts deployment contracts ${accepts.deploymentContract.join(" and ")} in bundle versions ${accepts.bundle.join(" and ")}.`,
        );
      const bundle = {
        identity: submission.bundle.identity,
        manifest: submission.bundle.manifest,
        contract,
      };
      await recordSourceDatabaseWarnings(access, contract.datasets);
      const draft = currentDraftSubmission();
      let files: VerifiedStoredDeploymentFile[];
      let operationAttempt: number | null | undefined;
      try {
        // A draft save is not a deployment: it has no operation to track.
        if (!draft) {
          operationAttempt = await markDeploymentOperationValidating({
            releaseIdentity: submission.releaseIdentity,
            bundleIdentity: submission.bundle.identity,
            projectId: access.projectId,
            createdByUserId: submission.principal.userId,
            createdByCredentialId: principalCredentialId(submission.principal),
          });
        }
        files = await bundleFiles(submission);
      } catch (error) {
        if (!draft)
          await markStoreFailure(submission.releaseIdentity, "validating", operationAttempt);
        throw error;
      }
      if (draft) {
        return storeDraftRelease({
          access,
          principal: submission.principal,
          releaseIdentity: submission.releaseIdentity,
          releaseCanonical: submission.releaseCanonical,
          release: submission.release,
          bundle,
          files,
          source: "code",
          draftName: draft.name,
        });
      }
      return storeAndActivateRelease({
        access,
        principal: submission.principal,
        releaseIdentity: submission.releaseIdentity,
        releaseCanonical: submission.releaseCanonical,
        release: submission.release,
        bundle,
        files,
        source: "code",
        operationAttempt,
      });
    },
  };
