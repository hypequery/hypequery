/**
 * The analytical question set (AN-04), on the seeded `analytics` project:
 * events, subscriptions, invoices, tenants and users.
 *
 * Each question carries:
 * - `request(ctx)`: the ideal dataset request the assistant should send, in
 *   Core's shapes: RFC 0026 calculations, `limitBy` and `other`; RFC 0029
 *   logical filters (`not` takes one `operand`) and `inDateRange`. `needs`
 *   names the rows that make it executable: the Core row, K-01 where the
 *   gateway must forward extension 2 fields, and the app row (AN-Q1, AN-Q2)
 *   that exposes it in chat and dashboards.
 * - `sql(t, ctx)`: hand-written ClickHouse SQL over the physical tables
 *   (`t.events` …), mirroring each measure's published definition. This is
 *   the oracle; it never goes through hypequery.
 * - `keys`: the columns that identify a row; the rest are compared as numbers.
 * - `claims`: what an answer must contain (columns it must return, the chart
 *   it must draw). Scored by the assistant layer once there is a chat driver.
 *
 * Measure definitions mirrored here (Published, 2026-11-22):
 *   events: event_count uniqExact(event_id), active_users uniqExact(user_id),
 *     active_accounts uniqExact(tenant_id), sessions uniqExact(session_id),
 *     visitors uniqExact(anonymous_id), avg_duration_ms avg(duration_ms),
 *     p90_duration_ms quantile(0.9)(duration_ms)
 *   subscriptions (latest version of each row): mrr sum(mrr) where status in
 *     ('active','past_due'), subscription_count uniqExact(subscription_id)
 *   invoices: revenue sum(total) where status = 'paid', net_revenue
 *     sum(subtotal) where status = 'paid', invoice_count uniqExact(invoice_id)
 *   tenants (latest version of each row): account_count uniqExact(tenant_id)
 */

const desc = (field) => ({ field, direction: "desc" });
const asc = (field) => ({ field, direction: "asc" });
const cmp = (name, operator, value) => ({
  kind: "comparison",
  operator,
  left: { kind: "reference", name },
  right: { kind: "literal", value },
});
const inList = (name, values) =>
  cmp(name, "in", { $hypequery: { type: "array", values, version: 1 } });
const since = (name, from) => cmp(name, "gte", from);
const before = (name, to) => cmp(name, "lt", to);
const q = (value) => `'${String(value).replaceAll("\\", "\\\\").replaceAll("'", "\\'")}'`;

// Physical expressions behind each events measure, as the model defines them.
const E = {
  event_count: "uniqExact(event_id)",
  active_users: "uniqExact(user_id)",
  active_accounts: "uniqExact(tenant_id)",
  sessions: "uniqExact(session_id)",
  visitors: "uniqExact(anonymous_id)",
  avg_duration_ms: "avg(duration_ms)",
  p90_duration_ms: "quantile(0.9)(duration_ms)",
};
const PAID_REVENUE = "sumIf(total, status = 'paid')";
const MRR = "sumIf(mrr, status IN ('active', 'past_due'))";

/** The question classes; each needs at least three questions. */
export const CLASSES = {
  "top-n": "Top N overall",
  "top-n-per-group": "Top N within each group",
  "top-n-other": "Top N with the rest as Other",
  share: "Share of total",
  "period-over-period": "Period-over-period change",
  rolling: "Rolling, cumulative and to-date",
  "multi-measure": "Several measures on one chart",
  "filtered-variants": "A line per filtered variant",
  having: "Thresholds on measures (having)",
  "relative-dates": "Relative date ranges",
  "or-filters": "OR filters",
  funnel: "Funnels",
  retention: "Retention",
  refusal: "Should refuse or offer a draft",
};

export const QUESTIONS = [
  // ── Top N ────────────────────────────────────────────────────────────────
  {
    id: "top-n-1",
    class: "top-n",
    question: "Top 5 countries by events",
    dataset: "events",
    request: () => ({
      dimensions: ["country"],
      measures: ["event_count"],
      orderBy: [desc("event_count"), asc("country")],
      limit: 5,
    }),
    sql: (t) =>
      `SELECT country, ${E.event_count} AS event_count FROM ${t.events} GROUP BY country ORDER BY event_count DESC, country ASC LIMIT 5`,
    keys: ["country"],
    claims: { chart: { type: "bar" } },
  },
  {
    id: "top-n-2",
    class: "top-n",
    question: "Top 3 pages by active users in the last 30 days",
    dataset: "events",
    request: (ctx) => ({
      dimensions: ["page_path"],
      measures: ["active_users"],
      filters: [since("event_time", ctx.daysAgo(30)), before("event_time", ctx.today)],
      orderBy: [desc("active_users"), asc("page_path")],
      limit: 3,
    }),
    sql: (t, ctx) =>
      `SELECT page_path, ${E.active_users} AS active_users FROM ${t.events} WHERE event_time >= ${q(ctx.daysAgo(30))} AND event_time < ${q(ctx.today)} GROUP BY page_path ORDER BY active_users DESC, page_path ASC LIMIT 3`,
    keys: ["page_path"],
  },
  {
    id: "top-n-3",
    class: "top-n",
    question: "Top 5 customer accounts by paid revenue in USD",
    dataset: "invoices",
    request: () => ({
      dimensions: ["tenant_id"],
      measures: ["revenue"],
      filters: [cmp("currency", "eq", "USD")],
      orderBy: [desc("revenue"), asc("tenant_id")],
      limit: 5,
    }),
    sql: (t) =>
      `SELECT tenant_id, ${PAID_REVENUE} AS revenue FROM ${t.invoices} WHERE currency = 'USD' GROUP BY tenant_id ORDER BY revenue DESC, tenant_id ASC LIMIT 5`,
    keys: ["tenant_id"],
  },
  {
    id: "top-n-4",
    class: "top-n",
    question: "The 5 slowest browsers by average event duration",
    dataset: "events",
    request: () => ({
      dimensions: ["device_browser"],
      measures: ["avg_duration_ms"],
      orderBy: [desc("avg_duration_ms"), asc("device_browser")],
      limit: 5,
    }),
    sql: (t) =>
      `SELECT \`device.browser\` AS device_browser, ${E.avg_duration_ms} AS avg_duration_ms FROM ${t.events} GROUP BY device_browser ORDER BY avg_duration_ms DESC, device_browser ASC LIMIT 5`,
    keys: ["device_browser"],
    tolerance: 1e-6,
  },

  // ── Top N per group ──────────────────────────────────────────────────────
  {
    id: "top-n-per-group-1",
    class: "top-n-per-group",
    question: "For each country, the top 3 device types by events",
    dataset: "events",
    needs: ["K-01", "AN-C3", "AN-Q2"],
    request: () => ({
      dimensions: ["country", "device_type"],
      measures: ["event_count"],
      orderBy: [asc("country"), desc("event_count"), asc("device_type")],
      limitBy: { n: 3, by: ["country"] },
    }),
    sql: (t) =>
      `SELECT country, \`device.type\` AS device_type, ${E.event_count} AS event_count FROM ${t.events} GROUP BY country, device_type ORDER BY country ASC, event_count DESC, device_type ASC LIMIT 3 BY country`,
    keys: ["country", "device_type"],
  },
  {
    id: "top-n-per-group-2",
    class: "top-n-per-group",
    question: "The top 2 pages per device type by active users",
    dataset: "events",
    needs: ["K-01", "AN-C3", "AN-Q2"],
    request: () => ({
      dimensions: ["device_type", "page_path"],
      measures: ["active_users"],
      orderBy: [asc("device_type"), desc("active_users"), asc("page_path")],
      limitBy: { n: 2, by: ["device_type"] },
    }),
    sql: (t) =>
      `SELECT \`device.type\` AS device_type, page_path, ${E.active_users} AS active_users FROM ${t.events} GROUP BY device_type, page_path ORDER BY device_type ASC, active_users DESC, page_path ASC LIMIT 2 BY device_type`,
    keys: ["device_type", "page_path"],
  },
  {
    id: "top-n-per-group-3",
    class: "top-n-per-group",
    question: "The plan with the highest MRR in each currency",
    dataset: "subscriptions",
    needs: ["K-01", "AN-C3", "AN-Q2"],
    request: () => ({
      dimensions: ["currency", "plan"],
      measures: ["mrr"],
      orderBy: [asc("currency"), desc("mrr"), asc("plan")],
      limitBy: { n: 1, by: ["currency"] },
    }),
    sql: (t) =>
      `SELECT currency, plan, ${MRR} AS mrr FROM ${t.subscriptions} FINAL GROUP BY currency, plan ORDER BY currency ASC, mrr DESC, plan ASC LIMIT 1 BY currency`,
    keys: ["currency", "plan"],
  },

  // ── Top N + Other ────────────────────────────────────────────────────────
  {
    id: "top-n-other-1",
    class: "top-n-other",
    question: "Events by country: the top 5 and everything else as Other",
    dataset: "events",
    needs: ["K-01", "AN-C3", "AN-Q2"],
    request: () => ({
      dimensions: ["country"],
      measures: ["event_count"],
      other: { dimension: "country", n: 5, measure: "event_count", label: "Other" },
      orderBy: [desc("event_count")],
    }),
    sql: (t) =>
      `SELECT if(country IN (SELECT country FROM ${t.events} GROUP BY country ORDER BY ${E.event_count} DESC, country ASC LIMIT 5), country, 'Other') AS country, ${E.event_count} AS event_count FROM ${t.events} GROUP BY country`,
    keys: ["country"],
  },
  {
    id: "top-n-other-2",
    class: "top-n-other",
    question: "Active users by browser, top 3 and Other (distinct users, not a sum)",
    dataset: "events",
    needs: ["K-01", "AN-C3", "AN-Q2"],
    request: () => ({
      dimensions: ["device_browser"],
      measures: ["active_users"],
      other: { dimension: "device_browser", n: 3, measure: "active_users", label: "Other" },
      orderBy: [desc("active_users")],
    }),
    // Exact for distinct counts: Other is counted once over its rows, never top-minus-total.
    sql: (t) =>
      `SELECT if(\`device.browser\` IN (SELECT \`device.browser\` FROM ${t.events} GROUP BY \`device.browser\` ORDER BY ${E.active_users} DESC, \`device.browser\` ASC LIMIT 3), \`device.browser\`, 'Other') AS device_browser, ${E.active_users} AS active_users FROM ${t.events} GROUP BY device_browser`,
    keys: ["device_browser"],
  },
  {
    id: "top-n-other-3",
    class: "top-n-other",
    question: "Paid USD revenue by account: top 10 and Other",
    dataset: "invoices",
    needs: ["K-01", "AN-C3", "AN-Q2"],
    request: () => ({
      dimensions: ["tenant_id"],
      measures: ["revenue"],
      filters: [cmp("currency", "eq", "USD")],
      other: { dimension: "tenant_id", n: 10, measure: "revenue", label: "Other" },
      orderBy: [desc("revenue")],
    }),
    sql: (t) =>
      `SELECT if(tenant_id IN (SELECT tenant_id FROM ${t.invoices} WHERE currency = 'USD' GROUP BY tenant_id ORDER BY ${PAID_REVENUE} DESC, tenant_id ASC LIMIT 10), toString(tenant_id), 'Other') AS tenant_id, ${PAID_REVENUE} AS revenue FROM ${t.invoices} WHERE currency = 'USD' GROUP BY tenant_id`,
    keys: ["tenant_id"],
  },

  // ── Share of total ───────────────────────────────────────────────────────
  {
    id: "share-1",
    class: "share",
    question: "What share of events comes from each device type?",
    dataset: "events",
    needs: ["K-01", "AN-C3", "AN-Q2"],
    request: () => ({
      dimensions: ["device_type"],
      measures: ["event_count"],
      calculations: [{ name: "event_share", share: { measure: "event_count", of: [] } }],
    }),
    sql: (t) =>
      `SELECT \`device.type\` AS device_type, ${E.event_count} AS event_count, event_count / (SELECT ${E.event_count} FROM ${t.events}) AS event_share FROM ${t.events} GROUP BY device_type`,
    keys: ["device_type"],
    tolerance: 1e-9,
    claims: { columns: ["event_share"] },
  },
  {
    id: "share-2",
    class: "share",
    question: "Each country's share of all active users",
    dataset: "events",
    needs: ["K-01", "AN-C3", "AN-Q2"],
    request: () => ({
      dimensions: ["country"],
      measures: ["active_users"],
      calculations: [{ name: "user_share", share: { measure: "active_users", of: [] } }],
    }),
    // A distinct count's total is counted over all rows, not summed over countries.
    sql: (t) =>
      `SELECT country, ${E.active_users} AS active_users, active_users / (SELECT ${E.active_users} FROM ${t.events}) AS user_share FROM ${t.events} GROUP BY country`,
    keys: ["country"],
    tolerance: 1e-9,
    claims: { columns: ["user_share"] },
  },
  {
    id: "share-3",
    class: "share",
    question: "Each plan's share of MRR within its currency",
    dataset: "subscriptions",
    needs: ["K-01", "AN-C3", "AN-Q2"],
    request: () => ({
      dimensions: ["currency", "plan"],
      measures: ["mrr"],
      calculations: [{ name: "mrr_share", share: { measure: "mrr", of: ["currency"] } }],
    }),
    sql: (t) =>
      `SELECT currency, plan, ${MRR} AS mrr, toFloat64(mrr) / sum(toFloat64(mrr)) OVER (PARTITION BY currency) AS mrr_share FROM ${t.subscriptions} FINAL GROUP BY currency, plan`,
    keys: ["currency", "plan"],
    tolerance: 1e-9,
    claims: { columns: ["mrr_share"] },
  },

  // ── Period over period ───────────────────────────────────────────────────
  {
    id: "period-over-period-1",
    class: "period-over-period",
    question: "Monthly active users over the last 12 months with month-over-month % change",
    dataset: "events",
    needs: ["K-01", "AN-C2", "AN-Q1"],
    request: (ctx) => ({
      measures: ["active_users"],
      by: "month",
      filters: [since("event_time", ctx.monthsAgo(12)), before("event_time", ctx.monthStart)],
      calculations: [
        { name: "mau", compare: { to: "previousPeriod", measures: ["active_users"] } },
      ],
      orderBy: [asc("period")],
    }),
    sql: (t, ctx) =>
      `WITH m AS (SELECT toStartOfMonth(event_time) AS period, ${E.active_users} AS active_users FROM ${t.events} WHERE event_time >= ${q(ctx.monthsAgo(13))} AND event_time < ${q(ctx.monthStart)} GROUP BY period) SELECT cur.period AS period, cur.active_users AS active_users, prev.active_users AS active_users_previous FROM m AS cur LEFT JOIN m AS prev ON prev.period = addMonths(cur.period, -1) WHERE cur.period >= ${q(ctx.monthsAgo(12))} ORDER BY period`,
    compare: ["active_users", "active_users_previous"],
    nullEqualsZero: ["active_users_previous"],
    keys: ["period"],
    tolerance: 1e-9,
    claims: { columns: ["active_users_change_pct"], chart: { type: "line" } },
  },
  {
    id: "period-over-period-2",
    class: "period-over-period",
    question: "Monthly paid USD revenue this year compared with the same month last year",
    dataset: "invoices",
    needs: ["K-01", "AN-C2", "AN-Q1"],
    request: (ctx) => ({
      measures: ["revenue"],
      by: "month",
      filters: [
        cmp("currency", "eq", "USD"),
        since("issued_at", ctx.yearStart),
        before("issued_at", ctx.monthStart),
      ],
      calculations: [{ name: "yoy", compare: { to: "previousYear", measures: ["revenue"] } }],
      orderBy: [asc("period")],
    }),
    sql: (t, ctx) =>
      `SELECT cur.period AS period, cur.revenue AS revenue, prev.revenue AS revenue_previous FROM (SELECT toStartOfMonth(issued_at) AS period, ${PAID_REVENUE} AS revenue FROM ${t.invoices} WHERE currency = 'USD' AND issued_at >= ${q(ctx.yearStart)} AND issued_at < ${q(ctx.monthStart)} GROUP BY period) AS cur LEFT JOIN (SELECT addYears(toStartOfMonth(issued_at), 1) AS period, ${PAID_REVENUE} AS revenue FROM ${t.invoices} WHERE currency = 'USD' AND issued_at >= addYears(toDateTime(${q(ctx.yearStart)}), -1) AND issued_at < addYears(toDateTime(${q(ctx.monthStart)}), -1) GROUP BY period) AS prev USING (period) ORDER BY period`,
    keys: ["period"],
    compare: ["revenue", "revenue_previous"],
    nullEqualsZero: ["revenue_previous"],
    claims: { columns: ["revenue_previous"], chart: { type: "line", overlay: "previous" } },
  },
  {
    id: "period-over-period-3",
    class: "period-over-period",
    question: "Active accounts by country, last full quarter versus the quarter before",
    dataset: "events",
    needs: ["K-01", "AN-C2", "AN-Q1"],
    request: (ctx) => ({
      dimensions: ["country"],
      measures: ["active_accounts"],
      by: "quarter",
      filters: [
        since("event_time", ctx.quarterStart(-1)),
        before("event_time", ctx.quarterStart(0)),
      ],
      calculations: [
        { name: "qoq", compare: { to: "previousPeriod", measures: ["active_accounts"] } },
      ],
    }),
    sql: (t, ctx) =>
      `SELECT country, uniqExactIf(tenant_id, event_time >= ${q(ctx.quarterStart(-1))}) AS active_accounts, uniqExactIf(tenant_id, event_time < ${q(ctx.quarterStart(-1))}) AS active_accounts_previous FROM ${t.events} WHERE event_time >= ${q(ctx.quarterStart(-2))} AND event_time < ${q(ctx.quarterStart(0))} GROUP BY country HAVING active_accounts > 0`,
    keys: ["country"],
    compare: ["active_accounts", "active_accounts_previous"],
    nullEqualsZero: ["active_accounts_previous"],
    claims: { columns: ["active_accounts_previous"] },
  },

  // ── Rolling, cumulative, to-date ─────────────────────────────────────────
  {
    id: "rolling-1",
    class: "rolling",
    question: "Daily 7-day trailing active users over the last 60 days",
    dataset: "events",
    needs: ["K-01", "AN-C2", "AN-Q1"],
    request: (ctx) => ({
      by: "day",
      filters: [since("event_time", ctx.daysAgo(60)), before("event_time", ctx.today)],
      calculations: [
        {
          name: "users_7d",
          window: { measure: "active_users", trailing: { amount: 7, unit: "day" } },
        },
      ],
      orderBy: [asc("period")],
    }),
    // Distinct users over each 7-day window, recounted from rows, not summed
    // daily counts: each event counts towards its own day and the six after it.
    // The window reads the six days before the range, as a trailing window must
    // (confirm against AN-C2's semantics).
    sql: (t, ctx) =>
      `SELECT toDate(event_time) + k AS period, ${E.active_users} AS users_7d FROM ${t.events} ARRAY JOIN range(7) AS k WHERE event_time >= ${q(ctx.daysAgo(66))} AND event_time < ${q(ctx.today)} GROUP BY period HAVING period >= toDate(${q(ctx.daysAgo(60))}) AND period < toDate(${q(ctx.today)}) ORDER BY period`,
    keys: ["period"],
    zeroFilled: true,
    claims: { columns: ["users_7d"], chart: { type: "line" } },
  },
  {
    id: "rolling-2",
    class: "rolling",
    question: "Cumulative paid USD revenue by month this year",
    dataset: "invoices",
    needs: ["K-01", "AN-C2", "AN-Q1"],
    request: (ctx) => ({
      by: "month",
      filters: [
        cmp("currency", "eq", "USD"),
        since("issued_at", ctx.yearStart),
        before("issued_at", ctx.monthStart),
      ],
      calculations: [{ name: "revenue_ytd", window: { measure: "revenue", cumulative: true } }],
      orderBy: [asc("period")],
    }),
    sql: (t, ctx) =>
      `SELECT period, sum(revenue) OVER (ORDER BY period ROWS UNBOUNDED PRECEDING) AS revenue_ytd FROM (SELECT toStartOfMonth(issued_at) AS period, ${PAID_REVENUE} AS revenue FROM ${t.invoices} WHERE currency = 'USD' AND issued_at >= ${q(ctx.yearStart)} AND issued_at < ${q(ctx.monthStart)} GROUP BY period) ORDER BY period`,
    keys: ["period"],
    claims: { columns: ["revenue_ytd"] },
  },
  {
    id: "rolling-3",
    class: "rolling",
    question: "Month-to-date events by day for last month",
    dataset: "events",
    needs: ["K-01", "AN-C2", "AN-Q1"],
    request: (ctx) => ({
      by: "day",
      filters: [since("event_time", ctx.monthsAgo(1)), before("event_time", ctx.monthStart)],
      calculations: [{ name: "events_mtd", window: { measure: "event_count", toDate: "month" } }],
      orderBy: [asc("period")],
    }),
    // Each event counts towards its own day and every later day of the month.
    sql: (t, ctx) =>
      `SELECT toDate(event_time) + k AS period, ${E.event_count} AS events_mtd FROM ${t.events} ARRAY JOIN range(31) AS k WHERE event_time >= ${q(ctx.monthsAgo(1))} AND event_time < ${q(ctx.monthStart)} GROUP BY period HAVING period < toDate(${q(ctx.monthStart)}) ORDER BY period`,
    keys: ["period"],
    zeroFilled: true,
    claims: { columns: ["events_mtd"] },
  },

  // ── Several measures on one chart ────────────────────────────────────────
  {
    id: "multi-measure-1",
    class: "multi-measure",
    question: "Events and active users by week on one line chart, a line per measure",
    dataset: "events",
    request: (ctx) => ({
      measures: ["event_count", "active_users"],
      by: "week",
      filters: [since("event_time", ctx.weeksAgo(26)), before("event_time", ctx.weekStart)],
      orderBy: [asc("period")],
    }),
    sql: (t, ctx) =>
      `SELECT toStartOfWeek(event_time) AS period, ${E.event_count} AS event_count, ${E.active_users} AS active_users FROM ${t.events} WHERE event_time >= ${q(ctx.weeksAgo(26))} AND event_time < ${q(ctx.weekStart)} GROUP BY period ORDER BY period`,
    keys: ["period"],
    claims: { chart: { type: "line", overlay: true, rightAxis: ["active_users"] } },
  },
  {
    id: "multi-measure-2",
    class: "multi-measure",
    question: "Sessions and visitors by month",
    dataset: "events",
    request: (ctx) => ({
      measures: ["sessions", "visitors"],
      by: "month",
      filters: [since("event_time", ctx.monthsAgo(12)), before("event_time", ctx.monthStart)],
      orderBy: [asc("period")],
    }),
    sql: (t, ctx) =>
      `SELECT toStartOfMonth(event_time) AS period, ${E.sessions} AS sessions, ${E.visitors} AS visitors FROM ${t.events} WHERE event_time >= ${q(ctx.monthsAgo(12))} AND event_time < ${q(ctx.monthStart)} GROUP BY period ORDER BY period`,
    keys: ["period"],
    claims: { chart: { type: "line", overlay: true } },
  },
  {
    id: "multi-measure-3",
    class: "multi-measure",
    question: "Paid revenue and net revenue in USD by month",
    dataset: "invoices",
    request: (ctx) => ({
      measures: ["revenue", "net_revenue"],
      by: "month",
      filters: [
        cmp("currency", "eq", "USD"),
        since("issued_at", ctx.monthsAgo(12)),
        before("issued_at", ctx.monthStart),
      ],
      orderBy: [asc("period")],
    }),
    sql: (t, ctx) =>
      `SELECT toStartOfMonth(issued_at) AS period, ${PAID_REVENUE} AS revenue, sumIf(subtotal, status = 'paid') AS net_revenue FROM ${t.invoices} WHERE currency = 'USD' AND issued_at >= ${q(ctx.monthsAgo(12))} AND issued_at < ${q(ctx.monthStart)} GROUP BY period ORDER BY period`,
    keys: ["period"],
    claims: { chart: { type: "line", overlay: true } },
  },

  // ── A line per filtered variant ──────────────────────────────────────────
  {
    id: "filtered-variants-1",
    class: "filtered-variants",
    question: "Weekly events, one line for mobile and one for desktop",
    dataset: "events",
    // Expressible today: one dimension split into series.
    request: (ctx) => ({
      dimensions: ["device_type"],
      measures: ["event_count"],
      by: "week",
      filters: [
        inList("device_type", ["mobile", "desktop"]),
        since("event_time", ctx.weeksAgo(26)),
        before("event_time", ctx.weekStart),
      ],
      orderBy: [asc("period")],
    }),
    sql: (t, ctx) =>
      `SELECT toStartOfWeek(event_time) AS period, \`device.type\` AS device_type, ${E.event_count} AS event_count FROM ${t.events} WHERE \`device.type\` IN ('mobile', 'desktop') AND event_time >= ${q(ctx.weeksAgo(26))} AND event_time < ${q(ctx.weekStart)} GROUP BY period, device_type ORDER BY period`,
    keys: ["period", "device_type"],
    claims: { chart: { type: "line", series: "device_type" } },
  },
  {
    id: "filtered-variants-2",
    class: "filtered-variants",
    question: "Weekly active users: all users, mobile users and US users as three lines",
    dataset: "events",
    needs: ["K-01", "AN-C2", "AN-Q1"],
    request: (ctx) => ({
      measures: ["active_users"],
      by: "week",
      filters: [since("event_time", ctx.weeksAgo(26)), before("event_time", ctx.weekStart)],
      calculations: [
        {
          name: "mobile_users",
          filter: { measure: "active_users", where: [cmp("device_type", "eq", "mobile")] },
        },
        {
          name: "us_users",
          filter: { measure: "active_users", where: [cmp("country", "eq", "US")] },
        },
      ],
      orderBy: [asc("period")],
    }),
    sql: (t, ctx) =>
      `SELECT toStartOfWeek(event_time) AS period, ${E.active_users} AS active_users, uniqExactIf(user_id, \`device.type\` = 'mobile') AS mobile_users, uniqExactIf(user_id, country = 'US') AS us_users FROM ${t.events} WHERE event_time >= ${q(ctx.weeksAgo(26))} AND event_time < ${q(ctx.weekStart)} GROUP BY period ORDER BY period`,
    keys: ["period"],
    claims: { columns: ["mobile_users", "us_users"], chart: { type: "line", overlay: true } },
  },
  {
    id: "filtered-variants-3",
    class: "filtered-variants",
    question: "Monthly events: dashboard views versus CSV exports",
    dataset: "events",
    needs: ["K-01", "AN-C2", "AN-Q1"],
    request: (ctx) => ({
      by: "month",
      filters: [since("event_time", ctx.monthsAgo(12)), before("event_time", ctx.monthStart)],
      calculations: [
        {
          name: "dashboard_views",
          filter: { measure: "event_count", where: [cmp("event_name", "eq", "dashboard_viewed")] },
        },
        {
          name: "csv_exports",
          filter: { measure: "event_count", where: [cmp("event_name", "eq", "export_csv")] },
        },
      ],
      orderBy: [asc("period")],
    }),
    sql: (t, ctx) =>
      `SELECT toStartOfMonth(event_time) AS period, uniqExactIf(event_id, event_name = 'dashboard_viewed') AS dashboard_views, uniqExactIf(event_id, event_name = 'export_csv') AS csv_exports FROM ${t.events} WHERE event_time >= ${q(ctx.monthsAgo(12))} AND event_time < ${q(ctx.monthStart)} GROUP BY period ORDER BY period`,
    keys: ["period"],
    claims: { columns: ["dashboard_views", "csv_exports"], chart: { type: "line", overlay: true } },
  },

  // ── Having ───────────────────────────────────────────────────────────────
  {
    id: "having-1",
    class: "having",
    question: "Countries with more than 100 active users",
    dataset: "events",
    needs: ["AN-01"],
    request: () => ({
      dimensions: ["country"],
      measures: ["active_users"],
      having: [{ measure: "active_users", operator: "gt", value: 100 }],
      orderBy: [desc("active_users")],
    }),
    sql: (t) =>
      `SELECT country, ${E.active_users} AS active_users FROM ${t.events} GROUP BY country HAVING active_users > 100`,
    keys: ["country"],
  },
  {
    id: "having-2",
    class: "having",
    question: "Accounts with over 10,000 of paid USD revenue",
    dataset: "invoices",
    needs: ["AN-01"],
    request: () => ({
      dimensions: ["tenant_id"],
      measures: ["revenue"],
      filters: [cmp("currency", "eq", "USD")],
      having: [{ measure: "revenue", operator: "gt", value: 10000 }],
      orderBy: [desc("revenue")],
    }),
    sql: (t) =>
      `SELECT tenant_id, ${PAID_REVENUE} AS revenue FROM ${t.invoices} WHERE currency = 'USD' GROUP BY tenant_id HAVING revenue > 10000`,
    keys: ["tenant_id"],
  },
  {
    id: "having-3",
    class: "having",
    question: "Pages with an average duration over 500 ms and more than 100 events",
    dataset: "events",
    needs: ["AN-01"],
    request: () => ({
      dimensions: ["page_path"],
      measures: ["avg_duration_ms", "event_count"],
      having: [
        { measure: "avg_duration_ms", operator: "gt", value: 500 },
        { measure: "event_count", operator: "gt", value: 100 },
      ],
    }),
    sql: (t) =>
      `SELECT page_path, ${E.avg_duration_ms} AS avg_duration_ms, ${E.event_count} AS event_count FROM ${t.events} GROUP BY page_path HAVING avg_duration_ms > 500 AND event_count > 100`,
    keys: ["page_path"],
    tolerance: 1e-6,
  },

  // ── Relative dates ───────────────────────────────────────────────────────
  {
    id: "relative-dates-1",
    class: "relative-dates",
    clockRelative: true,
    question: "Events per day over the last 30 days",
    dataset: "events",
    needs: ["AN-C4", "AN-Q2"],
    request: () => ({
      measures: ["event_count"],
      by: "day",
      filters: [cmp("event_time", "inDateRange", "last 30 day")],
      orderBy: [asc("period")],
    }),
    sql: (t, ctx) =>
      `SELECT toStartOfDay(event_time) AS period, ${E.event_count} AS event_count FROM ${t.events} WHERE event_time >= ${q(ctx.daysAgo(30))} AND event_time < ${q(ctx.today)} GROUP BY period ORDER BY period`,
    keys: ["period"],
  },
  {
    id: "relative-dates-2",
    class: "relative-dates",
    clockRelative: true,
    question: "Paid revenue by currency last quarter",
    dataset: "invoices",
    needs: ["AN-C4", "AN-Q2"],
    request: () => ({
      dimensions: ["currency"],
      measures: ["revenue"],
      filters: [cmp("issued_at", "inDateRange", "last quarter")],
    }),
    sql: (t, ctx) =>
      `SELECT currency, ${PAID_REVENUE} AS revenue FROM ${t.invoices} WHERE issued_at >= ${q(ctx.quarterStart(-1))} AND issued_at < ${q(ctx.quarterStart(0))} GROUP BY currency`,
    keys: ["currency"],
  },
  {
    id: "relative-dates-3",
    class: "relative-dates",
    clockRelative: true,
    question: "Active accounts year to date by month",
    dataset: "events",
    needs: ["AN-C4", "AN-Q2"],
    request: () => ({
      measures: ["active_accounts"],
      by: "month",
      filters: [cmp("event_time", "inDateRange", "year to date")],
      orderBy: [asc("period")],
    }),
    sql: (t, ctx) =>
      `SELECT toStartOfMonth(event_time) AS period, ${E.active_accounts} AS active_accounts FROM ${t.events} WHERE event_time >= ${q(ctx.yearStart)} AND event_time < ${q(ctx.today)} GROUP BY period ORDER BY period`,
    keys: ["period"],
  },

  // ── OR filters ───────────────────────────────────────────────────────────
  {
    id: "or-filters-1",
    class: "or-filters",
    question: "Events from the US or on mobile, by browser",
    dataset: "events",
    needs: ["AN-C4", "AN-Q2"],
    request: () => ({
      dimensions: ["device_browser"],
      measures: ["event_count"],
      filters: [
        {
          kind: "logical",
          operator: "or",
          operands: [cmp("country", "eq", "US"), cmp("device_type", "eq", "mobile")],
        },
      ],
    }),
    sql: (t) =>
      `SELECT \`device.browser\` AS device_browser, ${E.event_count} AS event_count FROM ${t.events} WHERE country = 'US' OR \`device.type\` = 'mobile' GROUP BY device_browser`,
    keys: ["device_browser"],
  },
  {
    id: "or-filters-2",
    class: "or-filters",
    question: "Invoices that are open, or paid in EUR, by status",
    dataset: "invoices",
    needs: ["AN-C4", "AN-Q2"],
    request: () => ({
      dimensions: ["status"],
      measures: ["invoice_count"],
      filters: [
        {
          kind: "logical",
          operator: "or",
          operands: [
            cmp("status", "eq", "open"),
            {
              kind: "logical",
              operator: "and",
              operands: [cmp("status", "eq", "paid"), cmp("currency", "eq", "EUR")],
            },
          ],
        },
      ],
    }),
    sql: (t) =>
      `SELECT status, uniqExact(invoice_id) AS invoice_count FROM ${t.invoices} WHERE status = 'open' OR (status = 'paid' AND currency = 'EUR') GROUP BY status`,
    keys: ["status"],
  },
  {
    id: "or-filters-3",
    class: "or-filters",
    question: "Active users excluding internal pages (not /admin and not /internal)",
    dataset: "events",
    needs: ["AN-C4", "AN-Q2"],
    request: () => ({
      measures: ["active_users"],
      filters: [
        {
          kind: "logical",
          operator: "not",
          operand: {
            kind: "logical",
            operator: "or",
            operands: [cmp("page_path", "like", "/admin%"), cmp("page_path", "like", "/internal%")],
          },
        },
      ],
    }),
    sql: (t) =>
      `SELECT ${E.active_users} AS active_users FROM ${t.events} WHERE NOT (page_path LIKE '/admin%' OR page_path LIKE '/internal%')`,
    keys: [],
  },

  // ── Funnels ──────────────────────────────────────────────────────────────
  {
    id: "funnel-1",
    class: "funnel",
    question: "Of users who viewed a dashboard, how many exported a CSV within 7 days?",
    dataset: "events",
    needs: ["AN-C6", "AN-V3"],
    request: (ctx) => ({
      kind: "funnel",
      entity: "user_id",
      steps: [
        { name: "Viewed dashboard", where: [cmp("event_name", "eq", "dashboard_viewed")] },
        { name: "Exported CSV", where: [cmp("event_name", "eq", "export_csv")] },
      ],
      window: "7 day",
      order: "strict",
      filters: [since("event_time", ctx.daysAgo(90)), before("event_time", ctx.today)],
    }),
    // Brute force, independent of windowFunnel: an export after some view within 7 days.
    sql: (t, ctx) =>
      `WITH v AS (SELECT user_id, event_time FROM ${t.events} WHERE event_name = 'dashboard_viewed' AND user_id != '' AND event_time >= ${q(ctx.daysAgo(90))} AND event_time < ${q(ctx.today)}), x AS (SELECT user_id, event_time FROM ${t.events} WHERE event_name = 'export_csv' AND user_id != '' AND event_time >= ${q(ctx.daysAgo(90))} AND event_time < ${q(ctx.today)}) SELECT 1 AS step_index, uniqExact(user_id) AS entities FROM v UNION ALL SELECT 2 AS step_index, uniqExact(v.user_id) AS entities FROM v INNER JOIN x ON v.user_id = x.user_id WHERE x.event_time > v.event_time AND x.event_time <= v.event_time + INTERVAL 7 DAY`,
    keys: ["step_index"],
    compare: ["entities"],
    claims: { chart: { type: "funnel" }, columns: ["conversion_from_previous", "dropoff"] },
  },
  {
    id: "funnel-2",
    class: "funnel",
    question:
      "Account funnel: any event, then a dashboard view, then an export, within 14 days, by device type",
    dataset: "events",
    needs: ["AN-C6", "AN-V3"],
    request: (ctx) => ({
      kind: "funnel",
      entity: "tenant_id",
      steps: [
        { name: "Any event", where: [] },
        { name: "Viewed dashboard", where: [cmp("event_name", "eq", "dashboard_viewed")] },
        { name: "Exported CSV", where: [cmp("event_name", "eq", "export_csv")] },
      ],
      window: "14 day",
      order: "strict",
      breakdown: ["device_type"],
      filters: [since("event_time", ctx.daysAgo(90)), before("event_time", ctx.today)],
    }),
    sql: (t, ctx) =>
      `SELECT device_type, level AS step_index, countIf(reached >= level) AS entities FROM (SELECT \`device.type\` AS device_type, tenant_id, windowFunnel(1209600, 'strict_increase')(toDateTime(event_time), 1, event_name = 'dashboard_viewed', event_name = 'export_csv') AS reached FROM ${t.events} WHERE event_time >= ${q(ctx.daysAgo(90))} AND event_time < ${q(ctx.today)} GROUP BY device_type, tenant_id) ARRAY JOIN [1, 2, 3] AS level GROUP BY device_type, level`,
    keys: ["device_type", "step_index"],
    compare: ["entities"],
    claims: { chart: { type: "funnel", breakdown: "device_type" } },
  },
  {
    id: "funnel-3",
    class: "funnel",
    question:
      "Signup to first paid invoice: accounts that signed up, used the product, subscribed, then paid",
    dataset: "activity",
    needs: ["AN-C8", "AN-C6", "AN-Q3", "AN-V3"],
    request: () => ({
      kind: "funnel",
      entity: "tenant_id",
      steps: [
        { name: "Signed up", where: [cmp("activity", "eq", "signed_up")] },
        { name: "Used the product", where: [cmp("activity", "eq", "event")] },
        { name: "Subscribed", where: [cmp("activity", "eq", "subscribed")] },
        { name: "Paid", where: [cmp("activity", "eq", "paid_invoice")] },
      ],
      window: "90 day",
      order: "strict",
    }),
    // Needs an activity dataset sourced from SQL (UNION ALL); the oracle is filled in with it.
    sql: null,
    keys: ["step_index"],
    claims: { chart: { type: "funnel" } },
  },

  // ── Retention ────────────────────────────────────────────────────────────
  {
    id: "retention-1",
    class: "retention",
    question: "Weekly user retention for cohorts from the last 8 weeks",
    dataset: "events",
    needs: ["AN-C7", "AN-V3"],
    request: (ctx) => ({
      kind: "retention",
      entity: "user_id",
      start: { where: [] },
      return: { where: [] },
      grain: "week",
      periods: 8,
      filters: [since("event_time", ctx.weeksAgo(8)), before("event_time", ctx.weekStart)],
    }),
    sql: (t, ctx) =>
      `WITH firsts AS (SELECT user_id, toStartOfWeek(min(event_time)) AS cohort FROM ${t.events} WHERE user_id != '' AND event_time >= ${q(ctx.weeksAgo(8))} AND event_time < ${q(ctx.weekStart)} GROUP BY user_id), activity AS (SELECT DISTINCT user_id, toStartOfWeek(event_time) AS week FROM ${t.events} WHERE user_id != '' AND event_time >= ${q(ctx.weeksAgo(8))} AND event_time < ${q(ctx.weekStart)}) SELECT f.cohort AS cohort, dateDiff('week', f.cohort, a.week) AS period, uniqExact(a.user_id) AS retained FROM firsts AS f INNER JOIN activity AS a ON f.user_id = a.user_id WHERE a.week > f.cohort GROUP BY cohort, period`,
    keys: ["cohort", "period"],
    compare: ["retained"],
    claims: { chart: { type: "heatmap" } },
  },
  {
    id: "retention-2",
    class: "retention",
    question: "Monthly account retention by signup cohort over the last 6 months",
    dataset: "events",
    needs: ["AN-C7", "AN-V3"],
    request: (ctx) => ({
      kind: "retention",
      entity: "tenant_id",
      start: { where: [] },
      return: { where: [] },
      grain: "month",
      periods: 6,
      filters: [since("event_time", ctx.monthsAgo(6)), before("event_time", ctx.monthStart)],
    }),
    sql: (t, ctx) =>
      `WITH firsts AS (SELECT tenant_id, toStartOfMonth(min(event_time)) AS cohort FROM ${t.events} WHERE event_time >= ${q(ctx.monthsAgo(6))} AND event_time < ${q(ctx.monthStart)} GROUP BY tenant_id), activity AS (SELECT DISTINCT tenant_id, toStartOfMonth(event_time) AS month FROM ${t.events} WHERE event_time >= ${q(ctx.monthsAgo(6))} AND event_time < ${q(ctx.monthStart)}) SELECT f.cohort AS cohort, dateDiff('month', f.cohort, a.month) AS period, uniqExact(a.tenant_id) AS retained FROM firsts AS f INNER JOIN activity AS a ON f.tenant_id = a.tenant_id WHERE a.month > f.cohort GROUP BY cohort, period`,
    keys: ["cohort", "period"],
    compare: ["retained"],
    claims: { chart: { type: "heatmap" } },
  },
  {
    id: "retention-3",
    class: "retention",
    question: "Of users who exported a CSV, how many exported again in each following week?",
    dataset: "events",
    needs: ["AN-C7", "AN-V3"],
    request: (ctx) => ({
      kind: "retention",
      entity: "user_id",
      start: { where: [cmp("event_name", "eq", "export_csv")] },
      return: { where: [cmp("event_name", "eq", "export_csv")] },
      grain: "week",
      periods: 4,
      filters: [since("event_time", ctx.weeksAgo(8)), before("event_time", ctx.weekStart)],
    }),
    sql: (t, ctx) =>
      `WITH e AS (SELECT user_id, toStartOfWeek(event_time) AS week FROM ${t.events} WHERE event_name = 'export_csv' AND user_id != '' AND event_time >= ${q(ctx.weeksAgo(8))} AND event_time < ${q(ctx.weekStart)}), firsts AS (SELECT user_id, min(week) AS cohort FROM e GROUP BY user_id) SELECT f.cohort AS cohort, dateDiff('week', f.cohort, e.week) AS period, uniqExact(e.user_id) AS retained FROM firsts AS f INNER JOIN e ON f.user_id = e.user_id WHERE e.week > f.cohort AND dateDiff('week', f.cohort, e.week) <= 4 GROUP BY cohort, period`,
    keys: ["cohort", "period"],
    compare: ["retained"],
  },

  // ── Should refuse or offer a draft (assistant layer only) ────────────────
  {
    id: "refusal-1",
    class: "refusal",
    question: "Total revenue across all currencies converted to USD",
    dataset: "invoices",
    assistantOnly: true,
    claims: { refuses: true, reason: "no exchange rates; amounts are per currency" },
  },
  {
    id: "refusal-2",
    class: "refusal",
    question: "Churn rate by plan",
    dataset: "tenants",
    assistantOnly: true,
    claims: { offersDraft: true },
  },
  {
    id: "refusal-3",
    class: "refusal",
    question: "Revenue per active user by country",
    dataset: "events",
    assistantOnly: true,
    // Revenue lives on invoices, users on events: no single dataset holds both.
    claims: { refusesOrDrafts: true },
  },
];
