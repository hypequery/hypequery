import Link from "next/link";

import { Button } from "@/components/ui/button";
import { PageSection } from "@/components/ui/page-section";
import { humanizeDatasetName } from "@/lib/datasets/labels";
import { endUserDisplayName } from "@/lib/request-logs/model";
import type { TenantActivity as Activity } from "@/lib/request-logs/tenant-activity";
import {
  TenantDatasetsTable,
  TenantEndUsersTable,
  TenantErrorsTable,
} from "./tenant-activity-tables";

function Stat({ label, value }: { label: string; value: number }) {
  return (
    <div className="min-w-0">
      <p className="text-base font-medium text-muted-foreground">{label}</p>
      <p className="mt-1 text-xl font-semibold">{value.toLocaleString()}</p>
    </div>
  );
}

/**
 * One tenant's recent activity, above the Logs list filtered to it.
 * End users are their grant's email or name for viewers who may list grants,
 * and otherwise the pseudonym request history stores.
 */
export function TenantActivity({
  activity,
  rangeLabel,
  userHref,
  clearHref,
}: {
  activity: Activity;
  rangeLabel: string;
  /** The Logs URL showing one end user's requests within this tenant. */
  userHref: (subjectHash: string) => string;
  clearHref: string;
}) {
  return (
    <div className="mx-3 mt-3">
      <PageSection
        id="tenant-activity-heading"
        title={`Customer ${activity.tenantId}`}
        description={`Activity in the last ${rangeLabel}, from request history. Discovery calls (listing datasets, reading a schema) are shown here and never billed.`}
        actions={
          <Button asChild variant="outline" size="sm">
            <Link href={clearHref}>All customers</Link>
          </Button>
        }
      >
        <div className="grid grid-cols-2 gap-4 sm:grid-cols-5">
          <Stat label="Calls" value={activity.calls} />
          <Stat label="Queries" value={activity.queries} />
          <Stat label="Discovery" value={activity.discoveryCalls} />
          <Stat label="Users" value={activity.users} />
          <Stat label="Errors" value={activity.errors} />
        </div>
        <div className="mt-5 grid gap-5 lg:grid-cols-2">
          <div>
            <h3 className="text-lg font-semibold text-foreground">Users</h3>
            <TenantEndUsersTable
              rows={activity.endUsers.map((endUser) => ({
                id: endUser.subjectHash,
                name: endUserDisplayName(endUser),
                href: userHref(endUser.subjectHash),
                calls: endUser.calls,
                errors: endUser.errors,
                lastSeenAt: endUser.lastSeenAt,
              }))}
            />
          </div>
          <div>
            <h3 className="text-lg font-semibold text-foreground">Datasets</h3>
            <TenantDatasetsTable
              rows={activity.datasets.map((dataset) => ({
                name: dataset.datasetName,
                label: humanizeDatasetName(dataset.datasetName),
                queries: dataset.queries,
                calls: dataset.calls,
                errors: dataset.errors,
              }))}
            />
            {activity.failures.length ? (
              <>
                <h3 className="mt-4 text-lg font-semibold text-foreground">Errors</h3>
                <TenantErrorsTable
                  rows={activity.failures.map((failure) => ({
                    id: `${failure.outcomeCategory}:${failure.failureCode}`,
                    code: failure.failureCode ?? failure.outcomeCategory ?? "Unknown",
                    count: failure.count,
                  }))}
                />
              </>
            ) : null}
          </div>
        </div>
      </PageSection>
    </div>
  );
}
