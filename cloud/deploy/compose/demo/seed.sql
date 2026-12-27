-- Demo data for a first look at hypequery: a small multi-tenant SaaS, the
-- same four tables as the examples in the hypequery docs. ClickHouse runs
-- this once, when the demo's volume is first created.
--
-- Every row is derived from its row number, so two instances hold the same
-- data. Only the dates move: events end today, so "the last 30 days" always
-- has something in it.

CREATE DATABASE IF NOT EXISTS hypequery_demo;

CREATE TABLE hypequery_demo.tenants
(
    tenant_id   UInt32,
    name        String,
    -- free | starter | growth | enterprise
    plan        LowCardinality(String),
    -- us-east | us-west | eu-west | ap-south
    region      LowCardinality(String),
    industry    LowCardinality(String),
    created_at  DateTime('UTC')
)
ENGINE = MergeTree
ORDER BY tenant_id;

CREATE TABLE hypequery_demo.users
(
    user_id       UInt32,
    tenant_id     UInt32,
    email         String,
    -- admin | member | viewer
    role          LowCardinality(String),
    country       LowCardinality(String),
    signed_up_at  DateTime('UTC')
)
ENGINE = MergeTree
ORDER BY (tenant_id, user_id);

CREATE TABLE hypequery_demo.events
(
    event_id     UInt64,
    tenant_id    UInt32,
    user_id      UInt32,
    -- page_view | api_call | query_run | export | login | error
    event_type   LowCardinality(String),
    path         String,
    status_code  UInt16,
    latency_ms   UInt32,
    -- desktop | mobile | tablet | api
    device       LowCardinality(String),
    occurred_at  DateTime('UTC')
)
ENGINE = MergeTree
PARTITION BY toYYYYMM(occurred_at)
ORDER BY (tenant_id, occurred_at, event_id);

-- One row per subscription period; MRR over time is a point-in-time query
-- over started_at and ended_at.
CREATE TABLE hypequery_demo.subscriptions
(
    subscription_id   UInt32,
    tenant_id         UInt32,
    -- starter | growth | enterprise (free tenants have none)
    plan              LowCardinality(String),
    -- active | trialing | past_due | canceled
    status            LowCardinality(String),
    billing_interval  LowCardinality(String),
    amount            Decimal(12, 2),
    currency          LowCardinality(String),
    started_at        Date,
    ended_at          Nullable(Date)
)
ENGINE = MergeTree
ORDER BY (tenant_id, started_at, subscription_id);

-- 200 tenants, created over the two years before today.
INSERT INTO hypequery_demo.tenants
SELECT
    number + 1 AS tenant_id,
    concat(
        ['Northwind', 'Acme', 'Globex', 'Initech', 'Umbra', 'Vertex', 'Lumen', 'Harbor', 'Quill', 'Tessera'][(cityHash64(number, 1) % 10) + 1],
        ' ',
        ['Labs', 'Systems', 'Works', 'Group', 'Analytics', 'Cloud', 'Studio', 'Logistics'][(cityHash64(number, 2) % 8) + 1],
        ' ',
        toString(number + 1)
    ) AS name,
    ['free', 'free', 'free', 'starter', 'starter', 'starter', 'growth', 'growth', 'enterprise', 'free'][(cityHash64(number, 3) % 10) + 1] AS plan,
    ['us-east', 'us-east', 'us-west', 'eu-west', 'eu-west', 'ap-south'][(cityHash64(number, 4) % 6) + 1] AS region,
    ['fintech', 'retail', 'healthcare', 'media', 'logistics', 'education', 'gaming'][(cityHash64(number, 5) % 7) + 1] AS industry,
    toDateTime(today() - 30 - (cityHash64(number, 6) % 700), 'UTC') + (cityHash64(number, 7) % 86400) AS created_at
FROM numbers(200);

-- About 7,500 users, more on larger plans.
INSERT INTO hypequery_demo.users
SELECT
    rowNumberInAllBlocks() + 1 AS user_id,
    tenant_id,
    concat('user', toString(seat), '@tenant', toString(tenant_id), '.example') AS email,
    if(seat = 1, 'admin', ['member', 'member', 'member', 'viewer'][(cityHash64(tenant_id, seat, 1) % 4) + 1]) AS role,
    ['US', 'US', 'US', 'GB', 'DE', 'FR', 'IN', 'BR', 'AU', 'CA'][(cityHash64(tenant_id, seat, 2) % 10) + 1] AS country,
    -- Any time between the tenant's first day and yesterday.
    created_at
        + (cityHash64(tenant_id, seat, 3) % (toUnixTimestamp(now('UTC')) - 86400 - toUnixTimestamp(created_at))) AS signed_up_at
FROM
(
    SELECT
        tenant_id,
        created_at,
        arrayJoin(range(1, toUInt32(seats) + 1)) AS seat
    FROM
    (
        SELECT
            tenant_id,
            created_at,
            multiIf(plan = 'enterprise', 80, plan = 'growth', 45, plan = 'starter', 25, 12)
                + (cityHash64(tenant_id, 9) % 20) AS seats
        FROM hypequery_demo.tenants
    )
)
ORDER BY tenant_id, seat;

-- About 265,000 events over the last 365 days, each after its user signed
-- up, so traffic grows with the user base. Quieter at weekends.
INSERT INTO hypequery_demo.events
SELECT
    number + 1 AS event_id,
    u.tenant_id AS tenant_id,
    u.user_id AS user_id,
    event_type,
    path,
    multiIf(event_type = 'error', [500, 502, 503, 400, 404][(cityHash64(number, 14) % 5) + 1], cityHash64(number, 15) % 50 = 0, 404, 200) AS status_code,
    toUInt32(20 + exp(2 + (cityHash64(number, 16) % 1000) / 180.0)) AS latency_ms,
    if(event_type = 'api_call', 'api', ['desktop', 'desktop', 'desktop', 'mobile', 'mobile', 'tablet'][(cityHash64(number, 17) % 6) + 1]) AS device,
    occurred_at
FROM
(
    SELECT
        number,
        (cityHash64(number, 10) % (SELECT count() FROM hypequery_demo.users)) + 1 AS user_pick,
        ['page_view', 'page_view', 'page_view', 'page_view', 'api_call', 'api_call', 'api_call', 'query_run', 'query_run', 'export', 'login', 'error'][(cityHash64(number, 11) % 12) + 1] AS event_type,
        ['/dashboard', '/reports', '/reports/revenue', '/settings', '/api/v1/query', '/api/v1/export', '/billing', '/team'][(cityHash64(number, 12) % 8) + 1] AS path,
        now('UTC') - (cityHash64(number, 13) % (365 * 86400)) AS raw_at,
        -- Two in three weekend events move back to a weekday of the same week.
        if(
            toDayOfWeek(raw_at) >= 6 AND cityHash64(number, 18) % 3 > 0,
            raw_at - (toDayOfWeek(raw_at) - 5 + (cityHash64(number, 19) % 5)) * 86400,
            raw_at
        ) AS occurred_at
    FROM numbers(560000)
) AS e
INNER JOIN hypequery_demo.users AS u ON u.user_id = e.user_pick
WHERE occurred_at >= u.signed_up_at;

-- One or two subscription periods for each paying tenant.
INSERT INTO hypequery_demo.subscriptions
SELECT
    rowNumberInAllBlocks() + 1 AS subscription_id,
    tenant_id,
    period_plan AS plan,
    multiIf(ended_at IS NOT NULL, 'canceled', cityHash64(tenant_id, 21) % 20 = 0, 'past_due', cityHash64(tenant_id, 22) % 15 = 0, 'trialing', 'active') AS status,
    billing_interval,
    toDecimal64(multiIf(period_plan = 'enterprise', 1500, period_plan = 'growth', 400, 99) * if(billing_interval = 'annual', 10, 1), 2) AS amount,
    'USD' AS currency,
    started_at,
    ended_at
FROM
(
    SELECT
        tenant_id,
        plan,
        if(cityHash64(tenant_id, 23) % 4 = 0, 'annual', 'monthly') AS billing_interval,
        toDate(created_at) AS first_day,
        -- A third of growth and enterprise tenants started on a smaller plan.
        plan IN ('growth', 'enterprise') AND cityHash64(tenant_id, 24) % 3 = 0 AS upgraded,
        first_day + 30 + (cityHash64(tenant_id, 25) % 200) AS upgrade_day,
        arrayJoin(if(upgraded AND upgrade_day < today(), [1, 2], [2])) AS period,
        if(period = 1, if(plan = 'enterprise', 'growth', 'starter'), plan) AS period_plan,
        if(period = 1 OR NOT (upgraded AND upgrade_day < today()), first_day, upgrade_day) AS started_at,
        if(period = 1, CAST(upgrade_day AS Nullable(Date)), NULL) AS ended_at
    FROM hypequery_demo.tenants
    WHERE plan != 'free'
)
ORDER BY tenant_id, started_at;
