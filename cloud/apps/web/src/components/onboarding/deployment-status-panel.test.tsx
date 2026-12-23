import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { DeploymentStatusPanel, deploymentStatusGate } from "./deployment-status-panel";
import { deploymentReadiness } from "@/lib/deployments/readiness";
it("offers recovery for a published release without claiming a query succeeded", () => {
  const readiness = deploymentReadiness({
    stored: true,
    activeReleaseIdentity: "live",
    connectionConfigured: false,
    executorConfigured: true,
    operation: null,
  });
  const html = renderToStaticMarkup(
    <DeploymentStatusPanel status={readiness.status} readiness={readiness} onCheck={() => {}} />,
  );
  expect(html).toContain("/settings/clickhouse");
  expect(html).toContain("query not yet tested");
  expect(html).not.toContain("queries are ready");
});
it("continues only once a live release can run, and stops polling once deployed", () => {
  const gate = (connectionConfigured: boolean, executorConfigured: boolean) =>
    deploymentStatusGate(
      deploymentReadiness({
        stored: true,
        activeReleaseIdentity: "live",
        connectionConfigured,
        executorConfigured,
        operation: null,
      }).status,
    );
  // Deployed, but its datasets can't run without a connection: fixed elsewhere, then checked again.
  expect(gate(false, true)).toEqual({ poll: false, canContinue: false });
  expect(gate(true, false)).toEqual({ poll: false, canContinue: true });
  expect(gate(true, true)).toEqual({ poll: false, canContinue: true });
  for (const status of ["checking", "waiting", "publishing", "stored", "failed"] as const)
    expect(deploymentStatusGate(status)).toEqual({ poll: true, canContinue: false });
  expect(deploymentStatusGate("error")).toEqual({ poll: false, canContinue: false });
});
