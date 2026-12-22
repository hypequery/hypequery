export type UsageDailyCount = {
  readonly day: string;
  readonly transport: "rest" | "mcp";
  readonly total: bigint;
};

export type UsageDay = {
  readonly day: string;
  readonly rest: bigint;
  readonly mcp: bigint;
  readonly total: bigint;
};

export type OrganizationUsageOverview = {
  readonly currentMonth: string;
  readonly previousMonth: string;
  readonly asOf: string;
  readonly currentTotal: bigint;
  readonly previousTotal: bigint;
  readonly restTotal: bigint;
  readonly mcpTotal: bigint;
  readonly days: readonly UsageDay[];
};

function utcMonthStart(now: Date, offset = 0) {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + offset, 1));
}

export function usageQueryStart(now: Date) {
  return utcMonthStart(now, -1);
}

/** Fill quiet days so the customer can distinguish no use from missing data. */
export function summarizeOrganizationUsage(
  rows: readonly UsageDailyCount[],
  now: Date,
): OrganizationUsageOverview {
  if (Number.isNaN(now.getTime())) throw new Error("Usage date is invalid.");
  const currentMonth = utcMonthStart(now).toISOString().slice(0, 7);
  const previousMonth = utcMonthStart(now, -1).toISOString().slice(0, 7);
  const today = now.toISOString().slice(0, 10);
  const byDay = new Map<string, { rest: bigint; mcp: bigint }>();
  let previousTotal = 0n;

  for (const row of rows) {
    if (row.total < 0n) throw new Error("Usage count cannot be negative.");
    if (row.day >= `${previousMonth}-01` && row.day < `${currentMonth}-01`) {
      previousTotal += row.total;
    } else if (row.day >= `${currentMonth}-01` && row.day <= today) {
      const bucket = byDay.get(row.day) ?? { rest: 0n, mcp: 0n };
      bucket[row.transport] += row.total;
      byDay.set(row.day, bucket);
    }
  }

  const days: UsageDay[] = [];
  let restTotal = 0n;
  let mcpTotal = 0n;
  for (let day = utcMonthStart(now); day.toISOString().slice(0, 10) <= today;) {
    const key = day.toISOString().slice(0, 10);
    const counts = byDay.get(key) ?? { rest: 0n, mcp: 0n };
    restTotal += counts.rest;
    mcpTotal += counts.mcp;
    days.push({ day: key, ...counts, total: counts.rest + counts.mcp });
    day = new Date(day.getTime() + 86_400_000);
  }

  return {
    currentMonth,
    previousMonth,
    asOf: now.toISOString(),
    currentTotal: restTotal + mcpTotal,
    previousTotal,
    restTotal,
    mcpTotal,
    days,
  };
}

/** One tenant's metered executions in one UTC month, from the ledger. */
export type TenantMonthlyUsage = {
  readonly month: string;
  readonly projectId: string;
  /** Null for executions no tenant was scoped to (members, unscoped API keys). */
  readonly tenantKey: string | null;
  readonly rest: bigint;
  readonly mcp: bigint;
  /** Distinct pseudonymous end users; members and API keys are not counted. */
  readonly endUsers: number;
  readonly labels: TenantLabels;
};

/** A tenant with a tenant MCP grant that was active during either month. */
export type TenantGrantActivity = {
  readonly projectId: string;
  readonly tenantKey: string;
  readonly current: boolean;
  readonly previous: boolean;
  readonly labels: TenantLabels;
};

export type TenantLabels = {
  readonly tenantName: string | null;
  readonly projectName: string | null;
};

export type TenantUsage = TenantLabels & {
  readonly projectId: string;
  readonly tenantKey: string;
  readonly rest: bigint;
  readonly mcp: bigint;
  readonly total: bigint;
  readonly endUsers: number;
  readonly mcpGrant: boolean;
};

export type TenantUsageOverview = {
  readonly currentMonth: string;
  readonly previousMonth: string;
  /**
   * Connected tenants per month: a tenant with a tenant MCP grant
   * active at some point in the month, or at least one metered execution in
   * it. A tenant is one tenant key in one project, as in `embed_tenant`.
   */
  readonly connectedTenants: { readonly current: number; readonly previous: number };
  /** This month's executions no tenant was scoped to. */
  readonly unscoped: { readonly rest: bigint; readonly mcp: bigint; readonly total: bigint };
  /** This month's connected tenants, busiest first. */
  readonly tenants: readonly TenantUsage[];
};

const tenantId = (projectId: string, tenantKey: string) => `${projectId}\0${tenantKey}`;

/** Splits the ledger by tenant and counts connected tenants per UTC month. */
export function summarizeTenantUsage(
  usage: readonly TenantMonthlyUsage[],
  grants: readonly TenantGrantActivity[],
  now: Date,
): TenantUsageOverview {
  if (Number.isNaN(now.getTime())) throw new Error("Usage date is invalid.");
  const currentMonth = utcMonthStart(now).toISOString().slice(0, 7);
  const previousMonth = utcMonthStart(now, -1).toISOString().slice(0, 7);
  const connected = { current: new Set<string>(), previous: new Set<string>() };
  const tenants = new Map<string, TenantUsage>();
  const unscoped = { rest: 0n, mcp: 0n };
  const entry = (projectId: string, tenantKey: string, labels: TenantLabels) => {
    const id = tenantId(projectId, tenantKey);
    const existing = tenants.get(id);
    if (existing) return existing;
    const created: TenantUsage = {
      projectId,
      tenantKey,
      ...labels,
      rest: 0n,
      mcp: 0n,
      total: 0n,
      endUsers: 0,
      mcpGrant: false,
    };
    tenants.set(id, created);
    return created;
  };

  for (const row of usage) {
    if (row.rest < 0n || row.mcp < 0n) throw new Error("Usage count cannot be negative.");
    const month =
      row.month === currentMonth ? "current" : row.month === previousMonth ? "previous" : null;
    if (month === null || row.rest + row.mcp === 0n) continue;
    if (row.tenantKey === null) {
      if (month === "current") {
        unscoped.rest += row.rest;
        unscoped.mcp += row.mcp;
      }
      continue;
    }
    connected[month].add(tenantId(row.projectId, row.tenantKey));
    if (month === "current") {
      const tenant = entry(row.projectId, row.tenantKey, row.labels);
      tenants.set(tenantId(row.projectId, row.tenantKey), {
        ...tenant,
        rest: tenant.rest + row.rest,
        mcp: tenant.mcp + row.mcp,
        total: tenant.total + row.rest + row.mcp,
        endUsers: tenant.endUsers + row.endUsers,
      });
    }
  }

  for (const grant of grants) {
    const id = tenantId(grant.projectId, grant.tenantKey);
    if (grant.previous) connected.previous.add(id);
    if (grant.current) {
      connected.current.add(id);
      tenants.set(id, {
        ...entry(grant.projectId, grant.tenantKey, grant.labels),
        mcpGrant: true,
      });
    }
  }

  return {
    currentMonth,
    previousMonth,
    connectedTenants: { current: connected.current.size, previous: connected.previous.size },
    unscoped: { ...unscoped, total: unscoped.rest + unscoped.mcp },
    tenants: [...tenants.values()].sort(
      (a, b) =>
        (a.total === b.total ? 0 : a.total > b.total ? -1 : 1) ||
        (a.tenantName ?? a.tenantKey).localeCompare(b.tenantName ?? b.tenantKey) ||
        a.projectId.localeCompare(b.projectId),
    ),
  };
}

/** One tenant's embedded chat usage in one UTC month, from `embed_chat_usage`. */
export type EmbedChatTenantMonthlyUsage = EmbedChatTotals & {
  readonly month: string;
  readonly projectId: string;
  readonly tenantKey: string;
  readonly labels: TenantLabels;
};

export type EmbedChatTotals = {
  readonly messages: bigint;
  /** Every input token: uncached, written to and read from the prompt cache. */
  readonly inputTokens: bigint;
  readonly outputTokens: bigint;
  /** What the token caps count: cache reads at a tenth. */
  readonly countedTokens: bigint;
};

export type EmbedChatTenantUsage = TenantLabels &
  EmbedChatTotals & { readonly projectId: string; readonly tenantKey: string };

export type EmbedChatUsageOverview = {
  readonly currentMonth: string;
  readonly previousMonth: string;
  readonly current: EmbedChatTotals;
  readonly previous: EmbedChatTotals;
  /** This month's tenants, most counted tokens first. */
  readonly tenants: readonly EmbedChatTenantUsage[];
};

const noChat: EmbedChatTotals = {
  messages: 0n,
  inputTokens: 0n,
  outputTokens: 0n,
  countedTokens: 0n,
};

const addChat = (a: EmbedChatTotals, b: EmbedChatTotals): EmbedChatTotals => ({
  messages: a.messages + b.messages,
  inputTokens: a.inputTokens + b.inputTokens,
  outputTokens: a.outputTokens + b.outputTokens,
  countedTokens: a.countedTokens + b.countedTokens,
});

/** Embedded chat messages and tokens for the current and preceding UTC month, by tenant. */
export function summarizeEmbedChatUsage(
  rows: readonly EmbedChatTenantMonthlyUsage[],
  now: Date,
): EmbedChatUsageOverview {
  if (Number.isNaN(now.getTime())) throw new Error("Usage date is invalid.");
  const currentMonth = utcMonthStart(now).toISOString().slice(0, 7);
  const previousMonth = utcMonthStart(now, -1).toISOString().slice(0, 7);
  let current = noChat;
  let previous = noChat;
  const tenants = new Map<string, EmbedChatTenantUsage>();

  for (const row of rows) {
    const totals: EmbedChatTotals = {
      messages: row.messages,
      inputTokens: row.inputTokens,
      outputTokens: row.outputTokens,
      countedTokens: row.countedTokens,
    };
    if (Object.values(totals).some((value) => value < 0n)) {
      throw new Error("Usage count cannot be negative.");
    }
    if (row.month === previousMonth) previous = addChat(previous, totals);
    if (row.month !== currentMonth) continue;
    current = addChat(current, totals);
    const id = tenantId(row.projectId, row.tenantKey);
    const existing = tenants.get(id);
    tenants.set(id, {
      ...(existing ?? {
        projectId: row.projectId,
        tenantKey: row.tenantKey,
        ...row.labels,
      }),
      ...addChat(existing ?? noChat, totals),
    });
  }

  return {
    currentMonth,
    previousMonth,
    current,
    previous,
    tenants: [...tenants.values()]
      .filter((tenant) => tenant.messages > 0n || tenant.countedTokens > 0n)
      .sort(
        (a, b) =>
          (a.countedTokens === b.countedTokens ? 0 : a.countedTokens > b.countedTokens ? -1 : 1) ||
          (a.tenantName ?? a.tenantKey).localeCompare(b.tenantName ?? b.tenantKey) ||
          a.projectId.localeCompare(b.projectId),
      ),
  };
}
