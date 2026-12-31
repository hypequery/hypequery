# `ee/`: hosted-only and enterprise code

Everything in this directory is under the commercial licence in
[`/ee/LICENSE`](../../../../ee/LICENSE), not Apache-2.0 (decision 0034).

| Directory | What it is | Entitlement |
| --- | --- | --- |
| `billing/` | Stripe subscriptions, checkout, the customer portal and the webhook | `cloud-billing` (hosted only) |
| `agent-feedback/` | The weekly digest of agent feedback we send ourselves | `cloud-agent-feedback-digest` (hosted only) |
| `audit-log/` | Reading the audit log: the viewer in Settings, `audit.list` and the CSV / NDJSON export. Recording stays open (`lib/audit`) | `audit-log-viewer`, `audit-log-export` |
| `dashboard-access/` | Making groups of members and limiting dashboard tags to them. Enforcing a limit, and undoing one, stays open (`lib/dashboards`) | `dashboard-access`; groups with either this or `dataset-access` |
| `dataset-access/` | Limiting datasets to groups of members. Enforcing a limit, and undoing one, stays open (`lib/dataset-access`) | `dataset-access` |

## Rules

- Code here may import anything. Code outside may import from here only in
  the files listed in `scripts/ee-boundary-baseline.json`
  (`node scripts/check-ee-boundary.mjs`, part of `pnpm lint`).
- Every call from outside sits behind an entitlement check, or the function
  called checks its own entitlement first. An instance without the entitlement
  never runs the code. There are three ways to check:
  - **An operation** names it (`entitlement` in `lib/operations/define.ts`), and
    the runner refuses it on `/v1`, the CLI and MCP alike.
  - **Anything else a customer can buy** asks `organizationHasEntitlement`
    (`lib/billing/organization-entitlements.ts`) with the organisation's id. On
    our hosted deployment the answer depends on the plan it pays for.
  - **How we run our own service** (hosted only) asks `instanceHasEntitlement`
    (`lib/entitlements/instance.ts`). No licence turns these on.
- A self-hosted instance's plan comes from its licence key
  (`lib/entitlements/license.ts`), issued with `scripts/license-key.mjs`.
- When a licence lapses, features here turn off, 14 days after its last day. Nothing here may stand
  between an operator and data already written.
- Commercial allowances and their enforcement (`lib/billing/plan-catalog.ts`,
  `plan-limits.ts`, `plan-enforcement.ts`) are not here: a self-hosted
  instance runs them with no allowance at all.
