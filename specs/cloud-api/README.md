# Cloud API operations spec

`operations-v1.json` describes every hypequery operation served under `/v1`:
name, scope, capability, whether it is destructive, the HTTP route, the input
and output JSON Schemas, and the error codes it can return, plus the error
catalog (status, category, retryable, hint, docs URL).

**Don't edit it by hand.** The app in `cloud/` generates it from its operation
registry (`cloud/apps/web/src/lib/operations/spec.ts`), and a test there fails
when the two differ. `@hypequery/cloud-client` (`packages/cloud-client`) and the
CLI's commands for these operations are generated from it.

## Updating

After changing an operation, write the spec (from `cloud/`):

```bash
pnpm --filter @hypequery-app/web exec vitest run src/lib/operations/spec.test.ts -u
```

Then regenerate the client and the CLI's commands (from the repository root):

```bash
pnpm --filter @hypequery/cloud-client spec:update
```

```bash
pnpm --filter @hypequery/cli cloud-operations:generate
```

Then add a changeset for `@hypequery/cloud-client` and `@hypequery/cli`.

`spec:check <path-or-url>` lists how another copy, such as a deployment's, differs
from this one.
