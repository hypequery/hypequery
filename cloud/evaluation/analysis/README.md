# Analysis evals

Measures whether the app can answer complex analytical questions correctly: Top N
(overall, per group, with Other), share of total, period-over-period, rolling
and to-date, several measures or filtered variants on one chart, thresholds,
relative dates, OR filters, funnels and retention. The plan behind it is
[plans/complex-analysis-plan.md](../../plans/complex-analysis-plan.md); each
class moves when its AN row merges.

There are two layers. This directory has the first; the second is specified
per question and waits on a headless chat driver.

1. **Engine (here).** Each question has the ideal request the assistant
   should send, and hand-written ClickHouse SQL as an independent oracle. The
   harness sends the request through the real app gateway and compares the
   rows with the oracle's. It answers "can the app compute this exactly?"
2. **Assistant (next).** Each question's `claims` says what an answer must
   contain: result columns (a comparison is on a card only if it is a
   column), the chart (type, overlay, series), and for the refusal class
   whether the assistant refuses or offers a draft. Scoring it needs a way to
   run a chat turn without a browser session.

## Modes

```sh
pnpm eval:analysis --coverage [--as-of 2026-11-22]
```

Coverage needs no network. A question is `ready` when every tracker row in
its `needs` is `Merged` in `plans/chat-redesign.md`, otherwise `unsupported`.
That tracker is our planning document and is not published: without it every
question counts as `ready`.
`baseline/` holds the coverage run from 2026-11-22.

```sh
HQ_EVAL_CLICKHOUSE_URL=http://localhost:8123 pnpm eval:analysis --check-sql
```

Check SQL runs every oracle over generated stand-in tables (`stand-ins.mjs`)
on any ClickHouse, with no real data. It catches SQL ClickHouse rejects; it
says nothing about the numbers. Run it after editing an oracle.

```sh
HQ_EVAL_EXECUTE_URL='https://<host>/api/gateway/<project>/execute/api/analytics/datasets/{dataset}/query' \
HQ_EVAL_API_KEY=hqgw_... \
HQ_EVAL_CLICKHOUSE_URL=https://<clickhouse>:8443 HQ_EVAL_CLICKHOUSE_USER=... HQ_EVAL_CLICKHOUSE_PASSWORD=... \
HQ_EVAL_TABLES='{"events":"db.events","subscriptions":"db.subscriptions","invoices":"db.invoices","tenants":"db.tenants","users":"db.users"}' \
  pnpm eval:analysis --live [--as-of 2026-11-22] [--only top-n-1,share-2] [--output DIR]
```

Live sends every engine question. Outcomes:

- `pass`: rows match the oracle (by key; numbers within the question's tolerance).
- `fail`: the gateway answered but the rows differ, or it refused a question
  that needs no open row.
- `unsupported`: refused (400) while a row in `needs` is still open. This
  is expected until that row merges, then the question must pass.
- `error`: the harness or the oracle broke (for example, an oracle SQL error),
  or the oracle returned no rows (an empty answer proves nothing).
- `skipped`: assistant-only, or ran with no oracle yet (`funnel-3` waits on
  the SQL-sourced activity dataset, AN-C8).

Reports go to `results/` (ignored by git) as `live.json` and `live.md`.

## Requirements and limits

- The API key must read **all customers**: the oracle SQL is not tenant
  scoped. A tenant-scoped key would compare one tenant's rows with everyone's.
- Give the oracle a user with SELECT grants only. The query sends no
  `SETTINGS`, so a read-only profile (`readonly = 1` or `2`) also works. Pass
  credentials in the variables, never inside `HQ_EVAL_CLICKHOUSE_URL`: an
  error could echo the URL.
- The SQL mirrors each measure's published definition as of 2026-11-22 (listed
  at the top of `questions.mjs`) and the physical column names in the model's
  Definition column (`device.type`, `total`, `subtotal`, …).
  `subscriptions` and `tenants` keep every version of a row, so their SQL
  reads `FINAL`. When the model changes, update the SQL.
- Dates are UTC and anchored on `--as-of`, so a run is reproducible, except
  the relative-date class: the gateway resolves "last 30 days" against its
  own clock, so those questions are skipped unless the run is as of today. Weeks
  start on Sunday, as ClickHouse's `toStartOfWeek` does; if Core changes its
  week start, the oracle changes with it.
- Semantics still to confirm with the Core implementations, noted on the
  questions: whether a trailing window reads rows before the range
  (`rolling-1` assumes it does, as a trailing window must); funnel breakdown
  by the first step's value versus all steps (`funnel-2` groups by entity and
  device type); whether anonymous or empty entity ids count (the measures
  count `''` as a user; funnel and retention oracles exclude it); and null or
  0 for a missing previous period (compared as equal).
- `p90` is approximate in ClickHouse (`quantile`), so questions on it use a
  tolerance. None of the current set do.
- Dataset requests follow Core's merged shapes: RFC 0026 for `calculations`,
  `limitBy` and `other` (which names its ranking `measure`), RFC 0029 for
  `inDateRange` and logical filters (`not` takes one `operand`). The app's
  tests run every one through the tile query schema and Core's validator
  (`apps/web/src/lib/analyses/eval-requests.test.ts`). The `funnel` and
  `retention` shapes are still the plan's, until the app exposes them (AN-V3).
- CI does not run live mode: it needs a gateway key and ClickHouse
  credentials. The unit tests (`harness.test.mjs`) run in `pnpm test`.
