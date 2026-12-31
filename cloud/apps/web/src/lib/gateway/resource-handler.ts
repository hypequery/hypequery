import {
  validateProtocolDeploymentReleaseTarget,
  type ProtocolDeploymentReleaseTarget,
} from "@hypequery/protocol";
import { NextResponse } from "next/server";
import { auth } from "@/auth";
import { hasClickHouseConnection } from "@/lib/clickhouse/connection-store";
import { resolveDeploymentTargetAccess } from "@/lib/control-plane/access";
import {
  createCloudGatewayMeta,
  createCloudGatewayRegistry,
} from "@/lib/endpoints/gateway-contract";
import type { ActiveDeploymentContract } from "@/lib/control-plane/active-contract";
import { memberContract } from "@/lib/dataset-access/member";
import { isExecutionPoolConfigured } from "@/lib/execution/executor-destination";

const noStoreHeaders = { "Cache-Control": "no-store" };

function json(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: noStoreHeaders });
}

function notFound() {
  return json(
    { error: { code: "HQ_CLOUD_GATEWAY_NOT_FOUND", message: "Gateway resource not found." } },
    404,
  );
}

/** What a route resolved: the target and how to read the contract it serves. */
export interface GatewayResourceContext {
  readonly target: ProtocolDeploymentReleaseTarget;
  readonly readSnapshot: (
    target: ProtocolDeploymentReleaseTarget,
  ) => Promise<ActiveDeploymentContract | undefined>;
}

export async function handleResourceRequest(
  request: Request,
  resource: string,
  { target: requested, readSnapshot }: GatewayResourceContext,
) {
  if (resource !== "meta" && resource !== "registry") return notFound();

  const session = await auth.api.getSession({ headers: request.headers });
  if (!session?.user) {
    return json(
      {
        error: {
          code: "HQ_CLOUD_GATEWAY_UNAUTHENTICATED",
          message: "Sign in to hypequery to access this gateway.",
        },
      },
      401,
    );
  }

  let target;
  try {
    target = validateProtocolDeploymentReleaseTarget(requested);
  } catch {
    return notFound();
  }
  const access = await resolveDeploymentTargetAccess(
    { kind: "session", userId: session.user.id },
    target,
  );
  if (!access) return notFound();

  let snapshot;
  try {
    snapshot = await memberContract(
      { projectId: access.projectId, userId: session.user.id },
      await readSnapshot(target),
    );
  } catch {
    console.error("Gateway operation failed.", {
      code: "HQ_CLOUD_ACTIVE_CONTRACT_READ_FAILED",
    });
    return json(
      {
        error: {
          code: "HQ_CLOUD_RUNTIME_UNAVAILABLE",
          message: "The active deployment could not be prepared.",
        },
      },
      503,
    );
  }

  try {
    const clickHouseConnected = await hasClickHouseConnection(access.projectId);
    const executionAvailable = isExecutionPoolConfigured() && clickHouseConnected;
    if (resource === "registry") {
      return json(
        createCloudGatewayRegistry({
          target,
          deployment: snapshot?.deployment,
          executionAvailable,
        }),
      );
    }
    return json(
      createCloudGatewayMeta({
        target,
        clickHouseConnected,
        executionAvailable,
        snapshot,
      }),
    );
  } catch {
    console.error("Gateway operation failed.", {
      code: "HQ_CLOUD_CLICKHOUSE_STATUS_LOOKUP_FAILED",
    });
    return json(
      {
        error: {
          code: "HQ_CLOUD_CLICKHOUSE_STATUS_UNAVAILABLE",
          message: "The ClickHouse connection status could not be read.",
        },
      },
      503,
    );
  }
}
