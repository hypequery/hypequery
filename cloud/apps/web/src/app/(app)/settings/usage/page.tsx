import { PageContent, PageSection } from "@/components/ui/page-section";
import {
  EmbedChatUsageTable,
  TenantUsageTable,
  type EmbedChatUsageRow,
  type TenantUsageRow,
} from "@/components/settings/usage-tables";
import type { Metadata } from "next";

import { requireWorkspaceSettings } from "../workspace-access";
import type { EmbedChatUsageOverview, TenantUsageOverview } from "@/lib/usage-metering/overview";
import {
  getOrganizationEmbedChatUsage,
  getOrganizationTenantUsage,
  getOrganizationUsageOverview,
} from "@/lib/usage-metering/store";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Usage" };

function monthLabel(month: string) {
  return new Intl.DateTimeFormat("en", {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(`${month}-01T00:00:00Z`));
}

function Metric({
  label,
  value,
  detail,
}: {
  label: string;
  value: bigint | number;
  detail: string;
}) {
  return (
    <div className="min-w-0">
      <p className="text-base font-medium text-muted-foreground">{label}</p>
      <p className="mt-1.5 text-3xl font-semibold tabular-nums text-foreground">
        {value.toLocaleString("en-US")}
      </p>
      <p className="mt-1 text-base text-text-dim">{detail}</p>
    </div>
  );
}

const formatCount = (value: bigint | number) => value.toLocaleString("en-US");

function tenantUsageRows(overview: TenantUsageOverview): TenantUsageRow[] {
  const rows: TenantUsageRow[] = overview.tenants.map((tenant) => ({
    id: `${tenant.projectId}:${tenant.tenantKey}`,
    tenant: {
      name: tenant.tenantName ?? tenant.tenantKey,
      key: tenant.tenantName ? tenant.tenantKey : null,
    },
    project: tenant.projectName ?? "Deleted",
    rest: formatCount(tenant.rest),
    mcp: formatCount(tenant.mcp),
    total: formatCount(tenant.total),
    endUsers: formatCount(tenant.endUsers),
    mcpAccess: tenant.mcpGrant ? "Connected" : "—",
  }));
  if (overview.unscoped.total > 0n)
    rows.push({
      id: "unscoped",
      tenant: { name: "No tenant", key: null, unscoped: true },
      project: "Members and unscoped API keys",
      rest: formatCount(overview.unscoped.rest),
      mcp: formatCount(overview.unscoped.mcp),
      total: formatCount(overview.unscoped.total),
      endUsers: "",
      mcpAccess: "",
    });
  return rows;
}

function embedChatRows(overview: EmbedChatUsageOverview): EmbedChatUsageRow[] {
  return overview.tenants.map((tenant) => ({
    id: `${tenant.projectId}:${tenant.tenantKey}`,
    tenant: {
      name: tenant.tenantName ?? tenant.tenantKey,
      key: tenant.tenantName ? tenant.tenantKey : null,
    },
    project: tenant.projectName ?? "Deleted",
    messages: formatCount(tenant.messages),
    inputTokens: formatCount(tenant.inputTokens),
    outputTokens: formatCount(tenant.outputTokens),
    countedTokens: formatCount(tenant.countedTokens),
  }));
}

export default async function UsagePage() {
  const { context } = await requireWorkspaceSettings();
  const now = new Date();
  const [overview, tenantUsage, embedChat] = await Promise.all([
    getOrganizationUsageOverview(context.organization.id, now),
    getOrganizationTenantUsage(context.organization.id, now),
    getOrganizationEmbedChatUsage(context.organization.id, now),
  ]);

  return (
    <PageContent>
      <PageSection
        id="execution-usage-heading"
        title="Execution usage"
        description={`Across all projects in ${context.organization.name}. Calendar months are measured in UTC. Earlier activity before metering was enabled is not included.`}
      >
        <section
          aria-label="Execution usage summary"
          className="grid gap-4 sm:grid-cols-2 xl:grid-cols-5"
        >
          <Metric
            label="Recorded billable executions"
            value={overview.currentTotal}
            detail={`${monthLabel(overview.currentMonth)} to date`}
          />
          <Metric label="REST" value={overview.restTotal} detail="This month" />
          <Metric label="MCP" value={overview.mcpTotal} detail="This month" />
          <Metric
            label="Connected tenants"
            value={tenantUsage.connectedTenants.current}
            detail={`${tenantUsage.connectedTenants.previous.toLocaleString("en-US")} in ${monthLabel(tenantUsage.previousMonth)}`}
          />
          <Metric
            label="Previous month"
            value={overview.previousTotal}
            detail={monthLabel(overview.previousMonth)}
          />
        </section>
      </PageSection>

      <PageSection
        id="tenant-usage-heading"
        title="Executions by tenant"
        description={`${monthLabel(tenantUsage.currentMonth)} · UTC · busiest first`}
      >
        <TenantUsageTable rows={tenantUsageRows(tenantUsage)} />
      </PageSection>

      <PageSection
        id="embed-chat-usage-heading"
        title="Embedded chat"
        description={`${monthLabel(embedChat.currentMonth)} · UTC · most tokens first`}
      >
        <div
          role="group"
          aria-label="Embedded chat summary"
          className="grid gap-4 p-4 sm:grid-cols-2 xl:grid-cols-4"
        >
          <Metric
            label="Counted tokens"
            value={embedChat.current.countedTokens}
            detail={`${monthLabel(embedChat.currentMonth)} to date`}
          />
          <Metric
            label="Input / output tokens"
            value={embedChat.current.inputTokens + embedChat.current.outputTokens}
            detail={`${embedChat.current.inputTokens.toLocaleString("en-US")} in · ${embedChat.current.outputTokens.toLocaleString("en-US")} out`}
          />
          <Metric label="Messages" value={embedChat.current.messages} detail="This month" />
          <Metric
            label="Previous month"
            value={embedChat.previous.countedTokens}
            detail={`Counted tokens in ${monthLabel(embedChat.previousMonth)}`}
          />
        </div>
        {/* The figures above already read zero: no table, and no sentence repeating them. */}
        {embedChat.tenants.length ? <EmbedChatUsageTable rows={embedChatRows(embedChat)} /> : null}
      </PageSection>
    </PageContent>
  );
}
