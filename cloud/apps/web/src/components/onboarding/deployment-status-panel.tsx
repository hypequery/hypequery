import Link from "next/link";
import { Button } from "@/components/ui/button";
import type { DeploymentReadiness } from "@/lib/deployments/readiness";
import { ErrorNotice } from "@/components/ui/error-notice";

export type DeploymentStatus = "checking" | "error" | DeploymentReadiness["status"];
const messages: Record<DeploymentStatus, string> = {
  checking: "Checking your deployment…",
  error: "Could not check deployment status.",
  waiting: "Waiting for your first deployment…",
  publishing: "Your deployment is being validated and activated…",
  stored: "Your release was uploaded but is not published yet.",
  failed: "The latest deployment failed.",
  "needs-connection": "Your model is published. Connect ClickHouse before running its datasets.",
  "needs-executor": "Your model is published. Query execution is not configured yet.",
  published: "Your data model is published. Try the API to verify execution.",
};

/**
 * What the CLI setup page does at each status: keep polling while the first
 * deploy is on its way, and continue only once a release is live and can run.
 * Once deployed nothing more arrives from the CLI, so polling stops; a missing
 * connection is fixed elsewhere and checked again, and blocks Continue, while
 * execution an administrator configures does not.
 */
export function deploymentStatusGate(status: DeploymentStatus): {
  poll: boolean;
  canContinue: boolean;
} {
  switch (status) {
    case "needs-connection":
    case "error":
      return { poll: false, canContinue: false };
    case "needs-executor":
    case "published":
      return { poll: false, canContinue: true };
    // Checking, waiting, publishing, stored, failed: the next deploy may arrive.
    default:
      return { poll: true, canContinue: false };
  }
}

export function DeploymentStatusPanel({
  status,
  readiness,
  onCheck,
}: {
  status: DeploymentStatus;
  readiness?: DeploymentReadiness | null;
  onCheck: () => void;
}) {
  return (
    <section
      aria-live="polite"
      aria-label="Deployment readiness"
      className="mt-7 space-y-3 rounded-xl border border-border p-4"
    >
      <p className="text-base font-medium">{messages[status]}</p>
      {readiness?.operation?.status === "failed" ? (
        <ErrorNotice
          message={
            readiness.operation.errorMessage ??
            "Check deployment history or your CI run for details."
          }
        />
      ) : null}
      {readiness ? (
        <ul className="space-y-1 text-base text-muted-foreground">
          <li>Published release: {readiness.deployed ? "Active and verified" : "Not active"}</li>
          <li>
            ClickHouse connection: {readiness.connectionConfigured ? "Configured" : "Missing"}
          </li>
          <li>
            Query execution:{" "}
            {readiness.executorConfigured ? "Configured; query not yet tested" : "Not configured"}
          </li>
        </ul>
      ) : null}
      <div className="flex flex-wrap items-center gap-4 text-base">
        <Button size="sm" variant="outline" onClick={onCheck}>
          Check again
        </Button>
        {status === "needs-connection" ? (
          <Link href="/settings/clickhouse" className="underline">
            Connect ClickHouse
          </Link>
        ) : null}
        {readiness?.deployed ? (
          <>
            <Link href="/datasets" className="underline">
              View data model
            </Link>
            <Link href="/apis" className="underline">
              Try the API
            </Link>
          </>
        ) : (
          <Link href="/deployments" className="underline">
            View deployment history
          </Link>
        )}
      </div>
      {status === "needs-executor" ? (
        <p className="text-base text-muted-foreground">
          Ask your hypequery administrator to configure execution, then check again.
        </p>
      ) : null}
      {status === "waiting" ? (
        <p className="text-base text-muted-foreground">
          Builds that fail before upload appear in your terminal or CI run.
        </p>
      ) : null}
    </section>
  );
}
