import {
  createDeploymentControlPlane,
  createDeploymentControlPlaneFetchHandler,
  createDeploymentIntake,
} from "@hypequery/deployment";
import {
  cloudDeploymentAuthenticator,
  cloudDeploymentControlAuthorizer,
  cloudDeploymentSubmissionAuthorizer,
} from "./access";
import {
  postgresDeploymentActivationRegistry,
  postgresDeploymentSubmissionStore,
} from "./postgres";
import { withDeploymentOperationTracking } from "./operation-handler";
import { withFieldSqlGuard } from "./field-sql-guard";
import { withProtocolActivationActor } from "./version-activation";

const intake = createDeploymentIntake({
  authenticator: cloudDeploymentAuthenticator,
  authorizer: cloudDeploymentSubmissionAuthorizer,
  store: withFieldSqlGuard(postgresDeploymentSubmissionStore),
});

export const deploymentControlPlane = createDeploymentControlPlane({
  intake,
  activations: postgresDeploymentActivationRegistry,
  authenticator: cloudDeploymentAuthenticator,
  authorizer: cloudDeploymentControlAuthorizer,
  onBackgroundError(error) {
    console.error("Deployment control-plane background operation failed.", error);
  },
});

const trackedHandler = withDeploymentOperationTracking(
  createDeploymentControlPlaneFetchHandler(deploymentControlPlane),
);

export const handleDeploymentControlPlaneRequest = (request: Request) =>
  withProtocolActivationActor(() => trackedHandler(request));
