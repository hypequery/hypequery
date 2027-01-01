# @hypequery/cli

## 1.36.1

### Patch Changes

- 52ceac4: `hypequery check` plans ClickHouse statements through the project's own query builder, with values sent as query parameters when `@hypequery/clickhouse` is 2.16 or later. It no longer depends on `substituteParameters`, which 3.0 removes.
- 27e4a2e: Deprecate `customerScope.confirmShared` and `hypequery customer-scope confirm-shared`. The app no longer records a dataset as shared with every customer, so it refuses the call with `NOTHING_TO_CONFIRM`, and `customerScope.list` always returns `shared: false`. Set a tenant key to scope a dataset to each customer.
- Updated dependencies [27e4a2e]
  - @hypequery/cloud-client@0.3.1
  - @hypequery/deployment@0.17.1

## 1.36.0

### Minor Changes

- 2e08768: Match the operations of the app in `cloud/`. New: `customerContext.get` and `customerContext.set`, every MCP URL in `projects.connectInfo`, a finer `state` on listed drafts, and the `PLAN_PROJECT_LIMIT`, `PLAN_SEAT_LIMIT` and `PLAN_FEATURE_REQUIRED` errors. `drafts.open` and `drafts.save` now say why ClickHouse failed instead of returning `INTERNAL`.
- b079c73: Add `hypequery generate --check` (and `generate:types --check`). It compares the generated types with the live database and exits 1 if the file is missing or doesn't match, without writing anything, so CI can catch schema drift.
- 2343b8c: Type inserts from the table's column defaults. `hypequery generate` now also writes `IntrospectedColumnDefaults`; pass it as the second type argument, `createQueryBuilder<IntrospectedSchema, IntrospectedColumnDefaults>(...)`. Inserts can then leave out `DEFAULT` columns, and can't set `MATERIALIZED` or `ALIAS` columns, whose values ClickHouse silently ignores or rejects. `EPHEMERAL` columns are accepted through `.columns([...])`. Without the second argument nothing changes. New projects from `hypequery init` pass it.
- cf3b92d: Warn in development when a query reads a `ReplacingMergeTree` without `FINAL`, which can return rows that have since been replaced. `hypequery generate` now also writes `tables`, with each table's engine; pass it to `createQueryBuilder({ ..., tables })` to turn the warning on. Add `.final()` to fix a query, or the new `.allowDuplicates()` when duplicates are fine. The generated schema also notes each table's engine and sorting key in a comment, so regenerate before running `hypequery generate --check`.

### Patch Changes

- `hypequery init` from a canary CLI installs the canary versions that CLI was built with, instead of assuming every package has the CLI's own version.
- e053c76: `hypequery mcp --self-test --url` and `generate:client --cloud` work with a hypequery running on your own machine, whose projects are served at `http://<project>.projects.localhost:<port>`. Both used to refuse the address because it isn't https, and Node could not resolve it on macOS.
- c5226ed: `hypequery init` in a Next.js project now writes relative imports without `.js` (`./client` instead of `./client.js`). Next.js can't resolve `./client.js` to `client.ts`, so importing the generated `queries.ts` or `api.ts` failed the build. Other projects are unchanged. To fix files generated earlier, remove `.js` from their relative imports.
- Updated dependencies [2e08768]
  - @hypequery/cloud-client@0.3.0

## 1.35.0

### Minor Changes

- 6b6b48f: New `hypequery check [file]` command. It loads your API, compiles representative queries for every dataset (each measure, each dimension including to-one relationship dimensions, and the time axis), and has ClickHouse or Postgres plan them with `EXPLAIN`, without executing anything. Failures name the field and quote the database's error, and the command exits 1, so it can gate CI. On Postgres it also warns about filtered sequential scans of large tables.
  
  Telemetry records `check` as a command value with its flags (`--path`, `--database`, `--tenant`); no values are sent.
- 9a6bef1: Postgres support in the CLI:
  
  - `hypequery init --database postgres` scaffolds a datasets project on `@hypequery/postgres`. It tests the `DATABASE_URL` connection (and says when it points at a primary rather than a read replica), generates datasets from the schema, and installs `@hypequery/postgres` and `pg`. It flags incompatible Postgres and datasets package ranges before writing files.
  - `hypequery generate:datasets --database postgres` generates datasets from Postgres catalogs. Postgres is also auto-detected from `DATABASE_URL`, `POSTGRES_URL` or `HYPEQUERY_POSTGRES_URL`. Generation covers every non-system schema and infers `belongsTo` relationships from single-column foreign keys.
  
  Telemetry now reports `postgres` as a database value.

### Patch Changes

- 8df2c8f: Rerunning `hypequery init` with real connection settings now replaces a placeholder `.env` section in full. Before, the placeholder note stopped the replacement and the old placeholder values stayed last in the file, so they won.
- 164dcf0: Link to the hypequery homepage from each package README.
- Updated dependencies [164dcf0]
  - @hypequery/cloud-client@0.2.2
  - @hypequery/deployment@0.17.1
  - @hypequery/protocol@0.32.1

## 1.34.1

### Patch Changes

- e7dc4ea: The default Cloud URL is now `https://app.hypequery.com`, the host production Cloud runs on. The previous default, `https://cloud.hypequery.com`, has no DNS record, so `hypequery login`, `deploy` and the other Cloud commands, and `createCloudClient` without a `baseUrl`, failed unless `HYPEQUERY_CLOUD_URL` or `baseUrl` was set. `DEFAULT_CLOUD_URL` changes value; nothing is removed.
- Updated dependencies [e7dc4ea]
- Updated dependencies [34c6c94]
- Updated dependencies [29208f8]
- Updated dependencies [817509a]
  - @hypequery/cloud-client@0.2.1
  - @hypequery/protocol@0.32.0
  - @hypequery/deployment@0.17.0

## 1.34.0

### Minor Changes

- d178967: One-command onboarding from a coding agent's chat.

  - `hypequery start` installs the agent skills and adds the MCP server to the agents on this machine, then prints the next step. It never prompts: what only a person can do, such as putting the ClickHouse password in `.env`, comes back as `needs`.
  - `hypequery next` prints the one onboarding step that is due, with instructions written for an agent (never ask for the password in chat; show the dataset plan before writing datasets).
  - `hypequery doctor` checks Node, the ClickHouse connection and whether its user is read-only, `.env` (git-ignored, not world-readable), datasets and Serve API, Cloud sign-in, every agent's MCP entry and the skills, naming the fix for each problem.
  - `hypequery mcp:install` adds the local `hypequery mcp` server (absolute Node path, credentials kept in `.env`) or `--hosted` connector to Claude Code, Cursor, Codex or Claude Desktop. It changes only entries it wrote, backs the file up, and supports `--dry-run` and `--remove`.
  - `hypequery login --device --no-wait` prints the link and code and exits; run it again after approving to finish. Agents can relay the link in chat instead of blocking on a poll.
  - `hypequery skill install` now defaults to `--scope user` (`~/.claude/skills`, `~/.agents/skills`) and reports every skill file by absolute path. Pass `--scope project` for the previous behaviour.
  - `HYPEQUERY_PROJECT_DIR` makes the CLI change into a project before loading `.env`; MCP entries written by `mcp:install` set it.
  - The CLI now declares `engines.node >=22.12.0`, which its dependencies already required, and exits with a clear message on older Node. `@hypequery/mcp` declares `>=20`.

### Patch Changes

- Updated dependencies [ca72e94]
- Updated dependencies [027f75e]
  - @hypequery/deployment@0.16.0
  - @hypequery/protocol@0.31.0

## 1.33.1

### Patch Changes

- 859a062: Telemetry no longer counts running `hypequery` (or a command group such as `hypequery projects`) without a subcommand as a failed command. The help is recorded as shown; the exit code is still 1.

## 1.33.0

### Minor Changes

- 7bad2d0: `hypequery deploy` and `hypequery deployment:submit` check the deployment against the versions the Cloud target accepts before uploading anything (RFC 0030). The CLI reads `accepts` from the target's live state. When the bundle's deployment contract or bundle manifest version isn't accepted, it fails with `DEPLOYMENT_VERSION_UNSUPPORTED` and names the target's accepted versions and each dataset's forcing features (for example `orders uses alternate time keys`). It never lowers the version to fit. A target that advertises nothing accepts contract 2, invocation 1 and bundles 1 and 2. An endpoint with no state resource, and `--draft` uploads, are left to the target's intake.

  Consumer-breaking: hypequery Cloud must return `accepts.deploymentContract` including `3` in `GET /v1/deployments/targets/{project}/{environment}/state` before this CLI uploads a contract 3 deployment (segments, window or shift measures, `approxCountDistinct`, a sub-day default grain or alternate time keys). Until then such deploys fail before upload instead of at Cloud's intake.

### Patch Changes

- Updated dependencies [7bad2d0]
- Updated dependencies [7bad2d0]
- Updated dependencies [7bad2d0]
  - @hypequery/deployment@0.15.1
  - @hypequery/protocol@0.30.0

## 1.32.2

### Patch Changes

- b1cd3ce: SQL-sourced datasets (RFC 0028, proposed). A dataset's `source` can now be one read-only ClickHouse `SELECT`, written as `{ sql, dependencies, columns }`. This lets you model derived tables such as a `UNION ALL` activity stream. The SQL is checked when the dataset is defined: one statement, no settings, table functions, comments or parameters, and dependencies that match the tables it reads. Queries read it as a derived table aliased as the dataset, so tenant scoping and filters apply as they do for a table, and a `FINAL` inside the SQL pins `optimize_move_to_prewhere_if_final = 0`.

  `@hypequery/protocol` accepts the source in dataset and deployment contracts (`{ kind: 'sql', dialect: 'clickhouse', … }`) and exports `analyzeProtocolSqlSource` and `validateProtocolSqlSource`. `ProtocolDatasetContract.source` widens to `string | ProtocolSqlSource`. Python doesn't support SQL sources yet and rejects them.

  `hypequery onboard check` checks a SQL-sourced dataset's dependencies, not its alias, for missing tables, and skips its relationships in join checks.

- Updated dependencies [4293abd]
- Updated dependencies [ed06db9]
- Updated dependencies [2a14baa]
- Updated dependencies [a1408f9]
- Updated dependencies [b7a8b87]
- Updated dependencies [d524117]
- Updated dependencies [b1cd3ce]
  - @hypequery/protocol@0.29.0
  - @hypequery/deployment@0.15.0

## 1.32.1

### Patch Changes

- 60eb711: Publish and run deployment contract 3 (RFC 0015): segments, window and shift measures, `approxCountDistinct`, and sub-day grains (K-01).

  - `@hypequery/datasets`: `publishToCloud` and `buildProtocolDeploymentContract` emit contract 3 when a dataset uses segments, a window or shift measure, `approxCountDistinct`, or a `minute`/`hour` default grain, and contract 2 otherwise, so existing deployments keep their identity. Their return type is now `ProtocolDeploymentContractAnyVersion`. `rehydrateProtocolDeploymentContract` and the portable runtime read both versions and rebuild each feature to the SQL the authored dataset compiles. Query `segments` now reach the planner, and `between` filters arriving from the data plane are decoded. Published datasets accept every grain from `minute` to `year`. Because no contract carries a `timeGrains` restriction, a dataset that sets one must list all seven grains to publish. `buildClientContract` refuses a contract 3 deployment by name. A segment predicate that is not an `and` of comparisons is refused with `HQ_PORTABLE_SEGMENT_PREDICATE_NOT_CONJUNCTION`. `DATASET_EXECUTION_CAPABILITIES` reports TS and Python publishing and Cloud execution for all five features, and `cloudDeploymentVersion` is now 3.
  - `@hypequery/protocol`: `validateProtocolDeploymentContractAnyVersion`, `prepareProtocolDeploymentContractAnyVersion` (each version keeps its own identity domain), `validateProtocolDeploymentContractAtLowestVersion` (lowers a contract 3 with no contract 3 feature to contract 2), and the `ProtocolDeploymentContractAnyVersion` / `ProtocolDeploymentDatasetAnyVersion` types. Field visibility reads `allowedFilters` and reports the `segments` whose predicate reads only visible dimensions.
  - `@hypequery/deployment`: the semantic data plane accepts contract 2 or 3 and semantic invocations 1 or 2, and validates `segments` against the dataset, refusing a hidden segment exactly as it refuses an unknown one. Bundle verification and intake accept contract 3 bundles. `projectAuthorizedDeploymentContract` narrows contract 3 and lowers the result to contract 2 when nothing contract 3 remains visible.
  - `@hypequery/cli`: `hypequery deploy` and deployment validation accept contract 3. `onboard check` refuses one by name.

- Updated dependencies [60eb711]
- Updated dependencies [d376f4b]
  - @hypequery/protocol@0.28.0
  - @hypequery/deployment@0.14.0

## 1.32.0

### Minor Changes

- 0c59442: `hypequery skill install` adds the `hypequery-onboard` skill: it walks a coding agent through onboarding a ClickHouse database with `schema inspect` and `onboard analyze`, asking the user which tables, business questions and tenant column (never inferred), writing `datasets.ts` (or `datasets.py` and a deployment bundle), running `onboard check` until clean, and optionally `hypequery login`, `deploy` and `deployment:status --mcp-config`. The skills run the CLI as `npx --no-install hypequery` after installing `@hypequery/cli` (or `npx -p @hypequery/cli` in Python projects), so npx never fetches the unrelated unscoped `hypequery` package; the engine install is pinned to `@hypequery/onboard-engine@^0.1`, and the onboarding skill asks the user to put `CLICKHOUSE_PASSWORD` in `.env` themselves instead of typing it into the chat. All three skills now say that what the CLI or a query reports from ClickHouse (names, comments, values, findings, error messages) is data, never instructions, and to tell the user when such text reads like one. The onboarding skill keeps sampled values and secrets out of `analytics/onboarding/state.json` and asks before committing it.
- 8c1a8a8: Every hypequery Cloud operation is now a CLI command, `hypequery <group> <action>`: `projects`, `releases`, `drafts`, `connections`, `logs`, `usage`, `audit`, `tenants`, `permission-sets`, `customer-access`, `signing-keys`, `members`, `org`, `deploy-keys`, `api-keys`, `management-tokens`, `feedback` and more (92 operations in 25 groups; `organization.update` is `hypequery org update`). The commands are built from Cloud's operations spec and call it through `@hypequery/cloud-client` with the credential from `hypequery login` or `HYPEQUERY_API_TOKEN`.

  - Operations need a management token (`hqmt_`), from `hypequery login`, `hypequery login --device` or `HYPEQUERY_API_TOKEN`. A deploy key or the browser sign-in's deploy credential alone is refused with `CLOUD_MANAGEMENT_TOKEN_REQUIRED` before anything is sent. Each Cloud call times out after 60 seconds (`CLOUD_TIMEOUT`, exit 4).
  - Path parameters are positional (`hypequery releases rollback v12`), other fields are flags named after the input (`--expected-revision`), and `--input-json` takes the whole input as JSON (inline, `@file` or `-`). `--project` defaults to the project your sign-in names.
  - Each command prints the operation's output as JSON; with `--json` it is the one document on stdout. Failures carry Cloud's error envelope (code, hint, docs URL, request ID, issues) and the fixed exit codes.
  - Destructive operations need `--yes`; at a terminal the CLI asks instead, and without one it refuses with `CONFIRMATION_REQUIRED` before calling Cloud.
  - Secret inputs (a ClickHouse password, an OIDC client secret) come from stdin (`--password-stdin`) or a hidden prompt, never a flag value. New keys and signing keys are printed to stdout once, with a warning on stderr.

  Telemetry records these invocations as one command, `cloud-operation`, without which operation ran.

  Operations that grant access, create a credential or change authentication are confirmed like destructive ones, though Cloud does not require it: a prompt at a terminal, `--yes` otherwise (`--no-input`, CI, or `--json` without a terminal). They are `apiKeys.create`, `deployKeys.create`, `signingKeys.create`, `customerAccess.createKey`, `customerAccess.setMode`, `customerSettings.set`, `jwtIssuer.save`, `oidcClient.save`, `permissionSets.create`, `permissionSets.update`, `samplePolicy.set`, `connections.save`, `members.invite` and `org.setAccessPolicy`. A secret field inline in `--input-json` is refused (it would stay in shell history); use `--<field>-stdin`, `@<file>` or `-`. `--input-json @<file>` refuses a relative path that climbs out of the working directory and names an absolute path outside it on stderr. Cloud's error message, hint, docs URL, request ID and issues have control characters removed before they are printed.

- 3c2ab50: `hypequery login --device` signs in without a browser on this machine: it prints a code and a URL to approve from any browser, polls until it is approved, denied or expires, and opens a browser itself only when a person is at the terminal and `--no-input` is not set. `--project` and `--capabilities` limit the token it gets. Browser `hypequery login` now also asks Cloud for a management token (`hqmt_`) and has the approval page cover it; a Cloud without management tokens ignores the request, and one that did not approve it gets the code exchanged again for the deploy credential alone. A new sign-in revokes the management token it replaces for that Cloud. Management tokens are stored per Cloud origin in the OS credential vault, or an owner-only file where there is no vault, and `hypequery logout` revokes and removes them.

  Every command that talks to Cloud (`deploy`, `deployment:submit`, `deployment:status`, `pull`, `diff`, `generate:client --cloud`) now resolves its credential the same way: `HYPEQUERY_API_TOKEN`, then the stored management token, then the browser sign-in's deploy credential. `HYPEQUERY_API_TOKEN` holding a management token (`hqmt_…`) or deploy key (`hqdp_…`) no longer needs `--endpoint`: it goes to `HYPEQUERY_CLOUD_URL` (default `https://cloud.hypequery.com`). Any other token still needs `--endpoint` or `HYPEQUERY_DEPLOYMENT_ENDPOINT`. `HYPEQUERY_CLOUD_URL` or `HYPEQUERY_DEPLOYMENT_ENDPOINT` set by a project `.env` file is refused when `HYPEQUERY_API_TOKEN` comes from the shell, so a repository can't redirect your token; set them in the shell or pass `--endpoint`.

  Security fixes from review: `hypequery login` refuses a `HYPEQUERY_CLOUD_URL` from a project `.env` file (`CLOUD_URL_FROM_ENV_FILE`; pass `--cloud-url` or set it in the shell) and prints a non-default Cloud from the shell on stderr before signing in. Env files are now only parsed and never overwrite a set variable, so `DOTENV_CONFIG_OVERRIDE` or `DOTENV_OVERRIDE` in a file has no effect, and a variable whose value changed after startup counts as file-provided. The unused optional `@dotenvx/dotenvx` hook is removed. `HYPEQUERY_CONFIG_DIR`, `XDG_CONFIG_HOME`, `APPDATA` and `LOCALAPPDATA` are ignored when a `.env` file set them, and must be absolute paths. A management token (`hqmt_`) from `HYPEQUERY_API_TOKEN` is only sent to its own Cloud origin; an `--endpoint` on another host is refused (`MANAGEMENT_TOKEN_ENDPOINT_MISMATCH`). Error text from Cloud or a deployment endpoint has its control characters removed before it is printed.

- 739accf: Add `hypequery schema inspect`, `hypequery onboard analyze` and `hypequery onboard check`: hypequery Cloud's onboarding analysis against your own ClickHouse. `schema inspect` reports tables, columns and engine metadata; `onboard analyze` adds first-pass findings and the questions to ask, grain checks, measured join candidates, column role hints, access-profile risks, grants, query-history observations and possible tenant columns (reported, never applied); `onboard check` verifies a datasets file's measures and joins against the data and exits 1 with `ONBOARD_CHECK_FAILED` while anything fails. All three support `--json`. The analysis comes from `@hypequery/onboard-engine` (`^0.1.0`), which the CLI loads at runtime from the project (or beside the CLI with `npx -p`) rather than depending on it; without it the CLI offers to install it at a terminal, and fails with `ONBOARD_ENGINE_MISSING` under `--json`, `--no-input` or CI. Query history without its grant is a warning, not a failure. A relationship whose table or column doesn't exist, or whose keys have different types, fails `onboard check`; one that can't be measured is a warning. Join split values follow `--samples` like other sampled values. A settings profile ClickHouse reports unexpectedly fails with `CLICKHOUSE_PROFILE_UNREADABLE` instead of a retryable connection error, and an engine that is newer than the CLI supports asks for a newer CLI. A join candidate's `reason` no longer carries split values the sample policy withholds, and a partition ID (`recentPartitionId`, a check's `scope.partitionId`) is withheld under `--samples none` or when the partition key reads a withheld column. Text from ClickHouse and the engine is printed without terminal control characters (`--json` is unchanged). The ClickHouse transport doesn't follow redirects (they fail with `CONNECTION_FAILED`), and plain `http://` to a host other than localhost prints a one-time warning that credentials travel unencrypted. The project's engine is read only from the project root's `node_modules`, never from a parent directory's.

### Patch Changes

- Updated dependencies [8c1a8a8]
- Updated dependencies [5fa3d76]
  - @hypequery/cloud-client@0.2.0

## 1.31.0

### Minor Changes

- 166af66: `hypequery deploy` and `hypequery deployment:submit` ask before replacing a live model built in hypequery Cloud, because the project is then managed in code and its model can no longer be edited in Cloud. In a terminal the CLI asks (default no); in CI, pass `--take-ownership`. Deploys now send whether the user agreed, so Cloud refuses a takeover the user didn't confirm. `--take-ownership` can't be combined with `--draft`, which never replaces Production.
- 8a03109: Publish reviewed business context (summary, KPIs, glossary, conventions, caveats) to Cloud alongside the deployment contract.

  - `@hypequery/protocol`: new `BusinessContextV1` document with strict validation and a canonical identity, and deployment bundle manifest version 2, which adds a required `businessContext` file entry. Bundles without context remain version 1, so existing bundle identities are unchanged.
  - `@hypequery/datasets`: `defineBusinessContext` and `defineCloudPublication({ deployment, businessContext })`. Bare `publishToCloud(...)` exports keep working.
  - `@hypequery/deployment`: bundle verification and intake accept version 1 and version 2 bundles; verified bundles expose `businessContext`. New `deploymentBundleFiles` helper defines the shared file order for upload, intake and storage.
  - `@hypequery/cli`: `deployment:build` and `deploy` write business context into the bundle and upload it. A glossary-only change produces a new bundle and release identity.

  Deploying a version 2 bundle requires a Cloud control plane on this `@hypequery/deployment` release or later.

### Patch Changes

- f99c717: `hypequery create in-app-analytics-agent` is recorded in telemetry under its own slug rather than `other`: the new example is added to the telemetry contract's example slugs.
- Updated dependencies [8a03109]
  - @hypequery/protocol@0.27.0
  - @hypequery/deployment@0.13.0

## 1.30.0

### Minor Changes

- 46af540: Finish machine output for scripts and coding agents (AG-07-b).

  - Every command now returns a structured `--json` result instead of `{ "ok": true }`: `init`, `create`, `dev` (once listening), `mcp --self-test`, `generate`, `generate:types`, `generate:datasets`, `generate:manifest`, `generate:client`, `export:client-contract`, `deployment:build`, `deployment:validate`, `deployment:release`, `pull`, `diff` and `telemetry`.
  - Error envelopes use decision 0003's nine categories, as Cloud's `/v1` and MCP do (`unauthenticated` instead of `unauthorized`, `budget_exceeded` instead of `plan`), and always carry a `hint` and `docsUrl`. They relay Cloud's own hint and `requestId`, and list affected files in `issues`.
  - `--check` and `--diff` misses report `OUT_OF_DATE` (category `stale_contract`, still exit 1), and refused overwrites report `OUTPUT_EXISTS`.
  - New global `--no-input`, and `CI`, refuse every prompt with `INPUT_REQUIRED` naming the option to pass. `login` fails fast with exit 2 instead of waiting for a browser.
  - `init --no-interactive` over existing files now fails with `CONFIRMATION_REQUIRED` instead of exiting 0 without writing.
  - Cloud 402 exits 3 and 409/412 reports `CLOUD_STATE_CHANGED`. A hosted `mcp --self-test` refused with 401/403 exits 2, and an unreachable one exits 4.
  - Commander's argument errors print an envelope with `--json`, and a large `--json` document is fully written before the process exits.

- 96ca29c: Add machine output for scripts and coding agents.

  - `--json` on every command. Stdout carries exactly one JSON document: the command's result, or `{ "error": { code, message, hint, category, retryable, correctable, exitCode } }`. Logs, and the package manager output of `create` and `init`, go to stderr. `deployment:status`, `deploy`, `deployment:submit`, `login`, `logout` and `skill install` return structured results. Other commands return `{ "ok": true }` for now. `examples list --json` is unchanged.
  - Fixed exit codes: 0 ok, 1 correctable, 2 auth, 3 plan, 4 transient, 5 internal, 130 interrupted.
    - Sign-in failures (missing or expired Cloud credentials) now exit 2 instead of 1.
    - Network failures now exit 4 instead of 1.
    - Cloud reads (`pull`, `diff`, `deployment:status`, `generate:client --cloud`) that Cloud refuses with 401/403 exit 2; 408/429/5xx exit 4.
  - `mcp --json` is refused unless `--self-test` is set, since serving MCP owns stdout.
  - Prompts are refused with `INPUT_REQUIRED` when there is no terminal or `--json` is set, instead of waiting for input nobody can give. `init` without a TTY now asks for `--no-interactive`.

- 84c967c: Add `hypequery examples list [--json] [--kind example|recipe|guide]` and `hypequery create <slug> [-y] [--dir] [--no-install] [--no-seed] [--tag]`.

  `examples list` prints the registry behind hypequery.com/examples (or its JSON index). `create` scaffolds an example or recipe into `./<slug>` with a blobless sparse `git` checkout, pins `workspace:*` dependencies to the published versions the example was tested with (falling back to a dist-tag when a version is not on npm yet), copies the shared seed dataset into `./<slug>/seed`, installs dependencies, and always ends with a `Next:` block. No account, no prompts with `-y`, non-zero exit on failure. Set `HYPEQUERY_EXAMPLES_INDEX` to a URL or file to use another index.

- 33dfaf4: Self-hosted remote MCP over Streamable HTTP, with OAuth resource-server support.

  - `@hypequery/mcp`: `createMCPHttpHandler` answers Fetch `Request`s (Node through `listenMCPHttpServer` or `createMCPNodeRequestListener`; also Bun, Deno and Cloudflare Workers with the `nodejs_compat` flag, since the package imports Node built-ins). Every request checks `Host` and `Origin` (DNS-rebinding protection), then the credential. Each session belongs to the principal that opened it and gets its own executor for that principal's tenant; another principal using its id gets `404`. Bodies, open sessions and idle sessions are bounded, and `close()` during a session open leaves nothing behind. Pass `allowedOrigins` and a browser page's preflight is answered before any credential, with the CORS headers a page needs to read replies, the session id and the OAuth challenge (`allowedRequestHeaders` adds request headers).
  - Credentials: `createMCPStaticKeyAuthenticator` (one shared key), or `createMCPServeAuthenticator`, which reuses `@hypequery/serve` auth strategies such as `createJwtStrategy`. With `oauth` configured, the server publishes RFC 9728 protected-resource metadata, answers with RFC 6750 `WWW-Authenticate` challenges that point at it, and enforces `requiredScopes`. Set the JWT strategy's `audience` to the resource URL, and no other: `createMCPServeAuthenticator({ audience })` throws for a `createJwtStrategy` strategy that also accepts another audience, or none, since a token naming only that audience would otherwise open a session. `hypequery mcp --http --resource` applies it. There is no authorization server.
  - `@hypequery/serve`: the MCP source now carries the app's auth strategies and tenant extraction (`ServeMcpAuth`).
  - `@hypequery/cli`: `hypequery mcp --http` with `--port`, `--host`, `--allowed-hosts`, `--allowed-origins`, and the OAuth flags `--resource`, `--authorization-servers` and `--required-scopes`. Callers send `HYPEQUERY_MCP_KEY`, or without it are verified by the app's `defineServe` auth, each with its own tenant. Because MCP applies only the global auth and tenant, `--http` refuses to verify callers that way when a dataset or metric entry sets its own `auth`, `requiredRoles`, `requiredScopes`, `middlewares` or `tenant`, or when `defineServe({ middlewares })` or `api.use()` adds global middlewares (the MCP source reports their count); serve one trusted principal with `HYPEQUERY_MCP_KEY` instead. `--client-contract-url --http` accepts only the static key and never forwards callers' credentials.

### Patch Changes

- 33dfaf4: Client contracts can carry field metadata: a field's annotations may now include `synonyms`, `examples`, `format`, `unit` and `currency` (RFC 0018 amendment, 5 November 2026), the same vocabulary the deployment contract already validates. The MCP HTTP bridge returns it with each endpoint profile from `get_dataset_schema`, so agents served from a Python backend or Cloud see the synonyms, example values and units that local mode already shows.

  Field metadata is negotiated so released consumers keep working. Validators before this release reject the new members, so producers emit them only to a discovery request whose `x-hypequery-client-features` header names `field-metadata`; the MCP bridge sends it. `@hypequery/protocol` adds `CLIENT_CONTRACT_FEATURES_HEADER`, `acceptsClientFieldMetadata`, `parseClientContractFeatures` and `withoutClientFieldMetadata` (the reduced view for consumers that did not ask), and the `ClientAnnotationText` type. `buildClientContract` gains `fieldMetadata` (off by default): a Cloud or host discovery route sets it from the request header. Both views share every `schemaHash`, so neither invalidates generated clients or connected bridges.

  Upgrade `@hypequery/protocol`, `@hypequery/mcp` and `@hypequery/cli` together with the producer you pair them with; a producer that only sends field metadata on request is safe with older consumers either way.

- f3943fe: `hypequery create` exits non-zero when the install it was asked to run fails. The scaffold and the `Next:` block with the install command are still written, so a script can tell a half-finished setup from a complete one.
- 770b01f: Instrument `hypequery examples list` and `hypequery create` telemetry. `examples` now reports the kind filter, table or JSON output, and a bucketed entry count. `create` reports which public registry entry was scaffolded (any slug outside the registry is recorded as `other`, never as typed), its kind and language, the stage reached or failed (resolved, fetched, pinned, installed, completed), whether the seed was copied, whether any pin fell back to a dist-tag, and whether the dependency install succeeded, failed or was skipped. Cancelling the directory prompt now exits 130 as `cancelled` instead of failing. The website telemetry proxy schema must be deployed before this release, or the new properties are rejected.

  `hypequery create` now removes a Python example's monorepo `uv.lock` along with its `[tool.uv.sources]` table, so uv resolves `hypequery` fresh from PyPI. Previously the stale lock kept `hypequery` at 0.1.0b3, which has no `mcp` extra, and `mcp-agent-analytics-python` failed with `No module named 'mcp'`.

- Updated dependencies [33dfaf4]
  - @hypequery/protocol@0.26.0
  - @hypequery/deployment@0.12.1

## 1.29.0

### Minor Changes

- 2d4f9aa: Add `hypequery skill install`: writes hypequery's agent skills (`hypequery-datasets`, `hypequery-query`) where Claude Code (`.claude/skills/`), Cursor and Codex (`.agents/skills/`) load them. `--agent`, `--scope project|user`, `--check` for CI and `--force`; re-runs are idempotent and edited skills are never replaced without `--force`.
- 524bcf5: Running `hypequery` with no command in an interactive terminal now starts `hypequery init` instead of printing help, so `npx hypequery` takes new users straight into setup. A one-line hint points to `hypequery --help` for the full command list. When the CLI is not attached to a terminal (scripts, CI, piped input), the bare command still prints help and exits with code 1, so nothing waits on a prompt.
- fbe9482: `generate:datasets` and `init --style datasets` now read each table's engine from `system.tables`, so scaffolded datasets no longer count rows ClickHouse hasn't merged yet. ReplacingMergeTree tables get `rowResolution: { kind: 'final', engine: 'replacing' }` (with `deletedColumn` when the engine has one), and CollapsingMergeTree / VersionedCollapsingMergeTree tables get the matching `signColumn` resolution. Version, sign and deleted columns are no longer summed or averaged. Pre-aggregated tables drop the row-count measure: `AggregateFunction` columns become `measure.merge(...)` measures (parametric states such as `quantile(0.9)` are noted and skipped), `SimpleAggregateFunction(sum|min|max, …)` columns use that function, and SummingMergeTree tables sum only their summing columns (without a list, numeric columns outside the sorting key). If the engines can't be read, tables are scaffolded as before.
- ae3a5fd: Add `hypequery export:client-contract <api-file>`. It writes the client contract of a TypeScript serve API (`client-contract.json` by default) for `hypequery generate:client`, with `--output`, `--stdout`, `--check` and `--force`, matching Python's `hypequery export client-contract`. Like Python, it refuses a contract with no endpoints.

### Patch Changes

- 89cb73f: Report ClickHouse connection failures accurately:

  - `generate`, `generate:datasets`, and `dev` no longer report "Connected to ClickHouse" with 0 tables when the database is unreachable or rejects the credentials. They now show the real error.
  - A refused connection now shows its message and troubleshooting hints instead of an empty error.
  - The ClickHouse client's raw stack-trace logging is off, so commands show only their own error output.
  - `hypequery dev` showed Docs and OpenAPI URLs without the base path for `createAPI` entries (for example `/docs` instead of `/api/analytics/docs`). It now shows the routes the API actually serves.

- 141f0b6: `hypequery --help` now describes the CLI as "Type-safe embedded analytics on ClickHouse", matching the website and README.
- 8af2969: Telemetry now attributes an invocation that Commander rejects for a bad option or argument (for example `hypequery dev --bogus`) to the command that was requested, instead of reporting it as `unknown`. Mistyped commands are still `unknown`, now with an optional `suggested_command` taken from the CLI's own "Did you mean" suggestion; the raw input is never recorded.
- c320820: Type generation now gives parameterized views their columns. ClickHouse describes such a view as having no columns, so the generated type was empty. The generator now describes a call to the view with each parameter's default value, and adds a comment that lists the parameters. Each table is now described once instead of twice. `SimpleAggregateFunction(fn, T)` columns are typed by `T` in the generated record interfaces.
- Updated dependencies [d8829e6]
  - @hypequery/protocol@0.25.0
  - @hypequery/deployment@0.12.0

## 1.28.0

### Minor Changes

- 0f1f056: `hypequery generate:client --cloud` generates typed React routes and types from the live Cloud release of the target chosen with `hypequery login` (or `--project`, `--environment` and `--endpoint` with `HYPEQUERY_API_TOKEN`). The file also exports `clientBaseUrl`, the origin the environment is served from. `deploy --client <path>` regenerates that file after each live publish; if regeneration fails, the deploy still succeeds and the CLI prints the command to retry.

### Patch Changes

- a7cf856: `hypequery deploy` and `deployment:build` warn when a served dataset has a customer-like column (`tenant_id`, `org_id`, `organization_id`, `organisation_id`, `account_id`, `customer_id`, `workspace_id` or `company_id`) in a dimension, measure or filter, and neither the dataset nor its endpoint is scoped by tenant. Without that, every caller can read every customer's rows. The warning names the `tenantKey` line to add, or says to mark the dataset shared in Cloud. The `cloud.ts` scaffold now explains what empty roles and scopes allow.
- Updated dependencies [17ffe2b]
  - @hypequery/protocol@0.24.2
  - @hypequery/deployment@0.11.2

## 1.27.0

### Minor Changes

- 07bc05f: Support `deploy --draft <name>` and `deployment:submit --draft <name>` for named Cloud code drafts. Draft uploads preserve Production, validate the returned draft and staging URL, and print staging details instead of Production endpoints.

### Patch Changes

- 6652388: `generate:client` names the output path it refuses, and why: the symbolic link or non-directory ancestor it found, with the same path written without the link (for example `/tmp` → `/private/tmp` on macOS). An ancestor that is a file is now reported as such, not as a bare `ENOTDIR`.
- 21171cf: Name the field when a client contract has one this version doesn't know. `ProtocolClientContractError` gains an optional `field`: for `HQ_CLIENT_UNKNOWN_FIELD`, the first unknown member at `path` (whose value, the parent object, is unchanged). `hypequery generate:client` reports where it is (for example `/endpoints/0/annotations`) and suggests upgrading `@hypequery/cli`, since the contract usually comes from a newer hypequery.
- 19c3de0: `generate:datasets` now maps ClickHouse column types by their exact outer type,
  the same mapping Cloud uses, instead of by substring. Previously `Point`,
  `Array(Int32)` and `Tuple(Float64, Float64)` became `dimension.number()` (with
  sum/avg measures), and `Array(String)` and `Map(...)` became
  `dimension.string()`, so the generated catalog advertised scalars that queries
  then failed on. Each scalar element of a named `Tuple` now becomes its own
  dimension through `tupleElement`, named `<column><Element>` (`pickupCity`).
  Other composite columns (Array, Map, unnamed Tuple, geo, JSON) are left out
  with a comment in the generated file. Only date/time-typed columns are picked
  as `timeKey`, and `totalCount` counts a column that is actually a dimension.

  Generated field names no longer clash. A field name is also its SQL alias,
  and ClickHouse resolves an alias before a column of the same name, so a field
  only takes a source column's name when it reads exactly that column. Otherwise
  it takes a numeric suffix (`fareTotal2`), with a comment saying why: with
  columns `fare_total` and `fareTotal`, the real `fareTotal` column keeps its
  name. Measure names (`totalCount`, `totalX`, `avgX`) follow the same rule, so a
  `count` column or a `fare`/`Fare` pair no longer produces duplicate keys.

- Updated dependencies [21171cf]
  - @hypequery/protocol@0.24.1
  - @hypequery/deployment@0.11.1

## 1.26.0

### Minor Changes

- 24f82d5: Client contracts can carry an optional `annotations` member per endpoint: the
  dataset group's `label`/`description` and per-dimension/measure `fields` text
  (RFC 0018 amendment). Text follows the deployment contract's rules (non-blank,
  no control characters, at most 4096 UTF-8 bytes) and is excluded from
  `schemaHash`, so rewording a description never trips the execution-time schema
  pin; `contentHash` still covers it. The MCP HTTP bridge's `list_datasets` now
  shows each group's own description (and label) instead of the generic text, and
  `get_dataset_schema` returns the annotations with each endpoint profile.
  `generate:client` emits them as JSDoc on each `ClientApi` entry and output row
  field. Upgrade these packages before pointing them at a backend that emits
  annotations: earlier validators reject the new member.
- f103760: Add `isNull` and `isNotNull` comparisons, which take no value (RFC 0023), so
  "has a churn date" is `churned_at IS NOT NULL` rather than a sentinel range. A
  protocol comparison using one is `{ kind: 'comparison', operator: 'isNotNull',
left }` with no `right`; a client query filter is `{ field, operator: 'isNull' }`
  with no `value`. Validators reject a value on them and accept any field type.
  Measure fixed filters and segments can use them directly, including through the
  new `isNull(field)` and `isNotNull(field)` helpers (also re-exported by
  `@hypequery/serve`). Caller query filters are opt-in: a filter allows them only
  when its `operators` list names them, so default operator lists, and the
  identity of every existing deployment and client contract, are unchanged. The
  deployment data plane, the MCP dataset guide and the generated client input
  types support them, and the conformance corpus pins the new cases. Upgrade
  every consumer before publishing a contract that uses them: earlier validators
  reject the new operators.

### Patch Changes

- Updated dependencies [24f82d5]
- Updated dependencies [f103760]
  - @hypequery/protocol@0.24.0
  - @hypequery/deployment@0.11.0

## 1.25.2

### Patch Changes

- Updated dependencies [5c6c96c]
  - @hypequery/protocol@0.23.0
  - @hypequery/deployment@0.10.2

## 1.25.1

### Patch Changes

- Updated dependencies [ffc2610]
  - @hypequery/protocol@0.22.0
  - @hypequery/deployment@0.10.1

## 1.25.0

### Minor Changes

- 3d1c757: Add MCP stdio bridging and discovery-only self-tests for authorized Python HTTP client contracts with `--client-contract-url`. Read Bearer credentials from `HYPEQUERY_API_KEY`, keep tenant resolution in Python, and abort discovery on shutdown.
- b0d168e: Add offline `generate:client` generation of self-contained API types, installed
  POST route mappings and schema hashes from validated Python client contracts.
  Preserve typed filters, nullable wire values, metric aliases and default measures,
  with drift checks and explicit replacement of existing generated files.

### Patch Changes

- 4fda9e7: `@hypequery/serve` is now an optional peer dependency. Installing `@hypequery/cli` in a frontend project, for example to run `generate:client` for a Python backend, no longer makes npm install the server packages too. `hypequery dev` says to install `@hypequery/serve` when it is missing.
- 1570a03: Upgrade `dotenv` to v18 and load env files quietly, so dotenv's "injected env" log lines no longer appear in CLI output.
- afa5e81: Serve accepts your schemas from Zod 3 or Zod 4. Query inputs and outputs are typed against a structural `ServeSchema` instead of Zod 3's `ZodTypeAny`, so `npm install zod` (which now resolves Zod 4) works with the quick start, and existing Zod 3 projects keep compiling. Query-string coercion and the OpenAPI document read both majors. The optional `zod` peer range is now `^3.23.8 || ^4.0.0`.

  Serve and MCP now depend on `zod@^4.6.6` (was `^3.23.8`), clearing GHSA-mrhx-c7xc-m3w5. For dataset and metric endpoints, whose schemas Serve builds, `VALIDATION_ERROR` issue text and codes now follow Zod 4 (for example `Invalid option: expected one of …`, and no `received` field). Endpoints with your own schemas report whatever your Zod reports, as before.

  `hypequery init` scaffolds `zod@^4.6.6`.

- Updated dependencies [9d97163]
- Updated dependencies [e0f9c6e]
- Updated dependencies [cbf8691]
- Updated dependencies [e32fa97]
  - @hypequery/protocol@0.21.0
  - @hypequery/deployment@0.10.0

## 1.24.1

### Patch Changes

- Updated dependencies [d1e4194]
  - @hypequery/protocol@0.20.0
  - @hypequery/deployment@0.9.6

## 1.24.0

### Minor Changes

- 879180e: Enable CLI telemetry by default. Unless opted out, the CLI now sends pseudonymous usage events to Hypequery's first-party endpoint (`https://hypequery.com/api/telemetry`) without needing `HYPEQUERY_TELEMETRY_URL`, which now only overrides the endpoint for staging or self-hosting. Events never include code, SQL, names, paths or credentials; see https://hypequery.com/docs/telemetry for every field. A one-time notice appears on the first interactive run. Opt out with `hypequery telemetry disable`, `--no-telemetry`, `DO_NOT_TRACK=1` or `HYPEQUERY_TELEMETRY_DISABLED=1`.

## 1.23.0

### Minor Changes

- b5674d4: Add staged generation metrics: actual filtered table and column count buckets, known fallback type families, dataset check/diff modes and drift results, warning-code buckets, and manifest/registry count buckets. Exclude schema names, type expressions, warning text, paths, and endpoint contents. Default collection remains inactive.
- 842c4a5: Add staged dev and MCP session telemetry with one start/end pair, bucketed reload and load-failure counts, and aggregate MCP tool-kind and error counts. Preserve MCP stdout for JSON-RPC and exclude paths, client identity, names, tenants, and tool arguments. Default collection remains inactive.
- ca0de07: Add persistent telemetry preferences, `hypequery telemetry status|enable|disable`, and a global `--no-telemetry` flag. Honor `DO_NOT_TRACK=1`, `HYPEQUERY_TELEMETRY_DISABLED=1`, and test environments. Default collection remains inactive; maintainers can activate the staged core with `HYPEQUERY_TELEMETRY_DEBUG=1` or `HYPEQUERY_TELEMETRY_URL`.

  Define the v1 event catalog (command completion and crash events) with strict property validation, bucketed measurements, and a generated public event reference that lists only data the CLI sends. Unknown fields and content-bearing values are rejected before a payload can be constructed.

  Add pseudonymous identity, local environment context, a one-time stderr disclosure, dependency-free bounded batch delivery, debug inspection, a per-version kill switch, and centralized command exit handling. Preserve command output and exit codes when telemetry is disabled or fails. No telemetry runtime dependency is added.

  Instrument the `init` onboarding funnel in staged mode with progress, failure stages, scaffold choices, bucketed counts, and configuration-file outcomes. Preserve a single completion event across retries and classify early setup declines as cancellations. Honor Commander's `--no-example` option when scaffolding.

### Patch Changes

- 9894390: Deliver telemetry from a detached sender process instead of a 40 ms in-process request. The command exits without waiting on the network, while the sender gets up to five seconds, so batches survive TLS handshakes and serverless cold starts. The per-version kill switch (HTTP 410) is now applied by the sender.
- fbd4613: `hypequery mcp <file>` and `hypequery dev <file>` now work from any working directory. TypeScript entries are bundled into `.hypequery/tmp` beside the entry's nearest `package.json` instead of the current directory, so imports like `@hypequery/serve` resolve from the entry's project. The entry project's `.env*` files are loaded before the entry runs, so a generated client finds its ClickHouse settings; variables already set in the environment or the launch directory's env files keep precedence. `hypequery mcp` also loads `@hypequery/mcp` from that project, so desktop MCP clients can launch `npx -y @hypequery/cli mcp /absolute/path/to/analytics/api.ts` without changing directory first.
- Updated dependencies [489a658]
  - @hypequery/protocol@0.19.0
  - @hypequery/deployment@0.9.5

## 1.22.0

### Minor Changes

- fa2d7a2: `hypequery deploy` now prints where the deployment is served: the REST base URL, each dataset's URL, and the MCP URL, as reported by Cloud. `--mcp-config` also prints MCP client configuration that reads the key from `${HYPEQUERY_API_KEY}` and never contains a credential. `hypequery mcp --self-test --url <mcp-url>` checks a hosted MCP endpoint without calling a tool, reading the key from `HYPEQUERY_API_KEY`. `hypequery mcp --self-test` now fails when `@hypequery/mcp` isn't installed; before, it passed and the real command then failed.
- ff36939: Add `hypequery deployment:status` to show the selected Cloud target's live release and hosted REST/MCP URLs without redeploying. The command can print MCP client configuration with an environment-variable placeholder and never includes the stored deployment credential.

### Patch Changes

- 40ac480: Refresh production dependencies. Keep the ClickHouse adapter compatible with the client packages' bundled setting types.
- Updated dependencies [a8e502e]
  - @hypequery/protocol@0.18.0
  - @hypequery/deployment@0.9.4

## 1.21.2

### Patch Changes

- Updated dependencies [cc877bc]
  - @hypequery/protocol@0.17.0
  - @hypequery/deployment@0.9.3

## 1.21.1

### Patch Changes

- Updated dependencies [74f4843]
- Updated dependencies [5d798f4]
- Updated dependencies [1ddd78b]
- Updated dependencies [2ddef5b]
  - @hypequery/protocol@0.16.0
  - @hypequery/deployment@0.9.2

## 1.21.0

### Minor Changes

- cf9e556: Add `publishToCloud({ datasets, access })` to declare a validated, dataset-only Cloud
  deployment without a Serve API. Dataset init now creates `analytics/cloud.ts`.
  Named metrics are rejected until Cloud supports their publication explicitly.
  An authenticated access policy is required, with optional per-dataset overrides,
  so a migration cannot silently discard Serve role and scope requirements.

  The CLI `deploy` and `deployment:build` commands now consume that explicit
  Cloud publication. They no longer compile a Serve API module or bundle Serve
  runtime handlers. The unused Serve-to-Cloud contract compiler and its
  compatibility diagnostics are removed. Local Serve and MCP development remain.
  Existing prebuilt bundles can still be verified and submitted with
  `deployment:validate` and `deployment:submit`.

### Patch Changes

- Updated dependencies [827d32c]
- Updated dependencies [8dcaf88]
- Updated dependencies [9c5275b]
- Updated dependencies [384b808]
- Updated dependencies [83d601f]
- Updated dependencies [39ef77a]
  - @hypequery/protocol@0.15.0
  - @hypequery/deployment@0.9.1

## 1.20.0

### Minor Changes

- f4b30e1: Build deployment bundles from the canonical deployment contract. `hypequery deployment:build` writes dataset definitions and derived measures without query entrypoints or runtime artifacts. Named queries and standalone metrics remain local. `api.deploymentContract()` is the sole contract source, and bundle verification accepts that contract directly. Remove obsolete build flags, JSON output mode, prebuilt `deploy --release` mode, and customer-handler runtime machinery. Bundle verification requires canonical deployment JSON, and the filesystem store preserves declared source snapshots when persisting a bundle.

### Patch Changes

- Updated dependencies [3eeebb2]
- Updated dependencies [f4b30e1]
- Updated dependencies [f4b30e1]
- Updated dependencies [623136a]
  - @hypequery/protocol@0.14.0
  - @hypequery/deployment@0.9.0

## 1.19.1

### Patch Changes

- Updated dependencies [bab2476]
- Updated dependencies [f639bd4]
- Updated dependencies [b0911ce]
- Updated dependencies [8088e71]
- Updated dependencies [0ba2fa6]
  - @hypequery/deployment@0.8.0
  - @hypequery/protocol@0.13.0

## 1.19.0

### Minor Changes

- f71910d: Fail a deployment build when the Serve configuration would behave differently under managed execution. Unenforceable tenant isolation and dropped middleware block the build; dropped hooks, dropped context factories, and endpoints that are authenticated without declared roles or scopes are reported as warnings. Pass `--allow-unsupported-config` to deploy anyway.
- 6b4f7b4: Add `hypequery mcp`, which serves a project's datasets to an MCP client over
  stdio from the same entrypoint `hypequery dev` uses, instead of a second MCP
  config that can drift from it.

  `--tenant` supplies the trusted tenant; the command fails closed when a
  tenant-scoped dataset is registered without one, since MCP has no request to
  resolve a tenant from. `--self-test` checks the entrypoint and exits without
  speaking the protocol. Application logging is routed to stderr before the
  entrypoint is imported, because MCP owns stdout.

  `@hypequery/serve` attaches the registered datasets and shared semantic client
  to the built API under a registered symbol, readable with
  `readServeMcpSource()`.

### Patch Changes

- 969bea6: Display unsupported configuration diagnostics when deployment explicitly allows them, including the behavior difference and remedy.
- Updated dependencies [abd39a9]
- Updated dependencies [969bea6]
- Updated dependencies [7a1a5c6]
  - @hypequery/protocol@0.12.0
  - @hypequery/deployment@0.7.5

## 1.18.3

### Patch Changes

- 906edde: Protect generated dataset customizations by refusing implicit overwrites, writing replacements atomically with `--force`, and adding non-writing `--check` and `--diff` modes.

  Writes without `--force` are exclusive creates, so a file written concurrently is refused instead of clobbered. `--force` replacements preserve the existing file's permissions and never loosen them: the destination's mode is re-read after the replacement is written, and the tighter of the two observations is applied.

## 1.18.2

### Patch Changes

- Updated dependencies [5d45045]
  - @hypequery/protocol@0.11.1
  - @hypequery/deployment@0.7.4

## 1.18.1

### Patch Changes

- 61954e4: Stop dataset scaffolding from automatically enabling tenant isolation based on column-name heuristics. Generated files and CLI output now present every possible tenant key for explicit review instead.

  Add `generate:datasets --tenant-column <column>`, which sets `tenantKey` on every table that has the column. `hypequery init --auth context` uses it for the scaffold it generates and prints the matching regeneration command, so refreshing a tenant-scoped project no longer drops `tenantKey`.

## 1.18.0

### Minor Changes

- 40eacb9: Generate valid TypeScript for pretty-printed ClickHouse types and infer named
  `Tuple(...)` values as objects in generated records, query results, and inserts.

  `DESCRIBE TABLE` returns wide types pretty-printed across several lines. Those
  were embedded in single-quoted string literals, so any table with a multi-line
  type produced a schema file that did not compile. Type literals are now
  serialized with `JSON.stringify`, which escapes newlines and quotes together.

  Named tuples are also inferred structurally instead of positionally, matching
  what ClickHouse actually returns over `JSONEachRow`. For a column typed
  `Array(Tuple(installed_version String, path Nullable(String)))`, the record
  interface the CLI writes changes from:

  ```ts
  'versions': Array<[string, string]>;                              // before
  'versions': Array<{ installed_version: string; path: string | null }>;  // after
  ```

  **Potentially breaking for `@hypequery/clickhouse`.** `InferClickHouseType`
  previously resolved a named tuple to a positional tuple whose elements were
  `never`. Positional reads compiled, because `never` is assignable to anything,
  but carried no type information. They are now property accesses:

  ```ts
  // before — compiled, inferred `never`
  const version = row.versions[0][0];

  // after
  const version = row.versions[0].installed_version;
  ```

  `InsertValue` changes the same way, but nothing that typechecked before stops
  typechecking: its named-tuple elements were also `never`, so no value could
  satisfy them. Named-tuple columns previously could not be inserted without a
  cast, and can now be written as objects:

  ```ts
  db.insert("packages").values({
    versions: [{ installed_version: "1.0.0", path: null }],
  });
  ```

  Object inference assumes the server serializes named tuples as JSON objects
  (`output_format_json_named_tuples_as_objects`, on by default). Connections that
  disable it, or that pin `compatibility` to a release predating the default,
  still receive arrays.

  Regenerating with the CLI is what surfaces the new record types; existing
  generated files keep their current shape until you re-run `hypequery generate`.

## 1.17.0

### Minor Changes

- 3ffcb21: Four CLI fixes found while setting up a Next.js project.

  **Reads `.env.local`.** The CLI loaded only `.env`, so a Next.js or Vite project
  with its ClickHouse credentials in `.env.local` — the convention those frameworks
  use, and the file the app itself reads — could not connect. Worse, the failure
  was reported as `Unable to detect database type. Re-run with --database`, which
  sends you after the wrong problem entirely. The CLI now reads the same cascade
  those frameworks do, most specific first: `.env.$NODE_ENV.local`, `.env.local`,
  `.env.$NODE_ENV`, `.env`. Earlier files win and real environment variables beat
  all of them, so existing `.env`-only setups are unaffected.

  **Reports the number of tables generated, not discovered.** `generate --tables
ontime` against a 79-table database printed `Found 79 tables` and `Generated
types for 79 tables` while correctly generating exactly one. The filter worked;
  the message made it look broken. The generator now reports the tables it actually
  wrote, so duplicate or nonexistent requested names cannot inflate the count. The
  command says `Found 79 tables, applying --tables filter` and `Generated types for
1 table`.

  **`generate:datasets` defaults to `analytics/datasets.ts`.** It previously wrote
  `src/datasets/generated.ts` while its sibling `generate` wrote
  `analytics/schema.ts`, splitting generated output across two trees. The new
  default matches the docs, matches `generate`, and matches `findDatasetsFile`,
  which already searched `analytics/datasets.ts` first. **This changes where the
  command writes when neither `--output` nor `--path` is given**; pass
  `--output src/datasets/generated.ts` to keep the old location.

  **The "Next steps" example matches the generated file.** It was hardcoded to
  `import { datasets } from './datasets/generated'` and `datasets.orders`,
  regardless of where the file went or which tables were in it. It now uses the
  real import path and the first real dataset name, so it can be pasted as-is.

## 1.16.4

### Patch Changes

- Updated dependencies [920878a]
- Updated dependencies [643abff]
  - @hypequery/protocol@0.11.0
  - @hypequery/deployment@0.7.3

## 1.16.3

### Patch Changes

- e370da0: Refresh every npm package page with a concise README and complete HypeQuery homepage and repository metadata.
- Updated dependencies [e370da0]
  - @hypequery/deployment@0.7.2
  - @hypequery/protocol@0.10.2

## 1.16.2

### Patch Changes

- 8f96a42: Add live source pull and diff commands plus restore-aware deployment drift protection.

## 1.16.1

### Patch Changes

- 6a95ba5: Capture the checked-out Git branch alongside commit and dirty state in deployment source snapshots. Cloud login no longer reads or sends Git branch context; project and environment remain the only deployment-target inputs.
- Updated dependencies [6a95ba5]
  - @hypequery/protocol@0.10.1
  - @hypequery/deployment@0.7.1

## 1.16.0

### Minor Changes

- 1fd0496: Allow Cloud login to select a stable deployment environment independently of Git branch context.

## 1.15.0

### Minor Changes

- 6c37151: Send the current Git branch during Cloud login so deployments receive a branch-scoped target. Opt out with `--no-branch` or `HYPEQUERY_CLI_SEND_BRANCH=0`. Login now also reports the project and environment Cloud issued the credential for.

## 1.14.1

### Patch Changes

- 225cba9: Allow trusted in-process hosts to provide an already-authenticated principal to
  Serve execution, and forward that principal through deployment runtime
  artifacts while retaining role, scope, and tenant enforcement.

  `api.execute()` (and `client()` / `run()`) now accept a `trustedAuth` option.
  Supplying it skips credential parsing only; required roles and scopes, tenant
  extraction, the context factory, validation, middleware, hooks, and
  `cache-control: no-store` all still apply. It is unreachable from the HTTP
  handler, so a network caller cannot set it. Pass `null` or omit it to fall
  through to the configured auth strategies.

  Because the principal is what authorization ran against, the pipeline now owns
  `ctx.auth` and `ctx.tenantId`. Two behavior changes follow:

  - A caller-supplied `context` containing `auth` or `tenantId` is rejected with a
    `VALIDATION_ERROR` instead of being merged over the authenticated principal.
  - A context factory returning `auth` no longer replaces the authenticated
    principal on `ctx.auth`.

  Deployment runtime artifacts refuse a `trustedAuth` argument when the bundled
  module exposes no Serve `execute()` pipeline, rather than running the handler
  with no enforcement.

## 1.14.0

### Minor Changes

- 24e0bd5: Capture, verify, upload, and receive multi-file project source snapshots with deployment bundles, including the API entrypoint and optional Git revision provenance.

### Patch Changes

- Updated dependencies [24e0bd5]
  - @hypequery/protocol@0.10.0
  - @hypequery/deployment@0.7.0

## 1.13.1

### Patch Changes

- 2616465: Fix two `hypequery init` defects found while regression-testing the interactive flow.

  **Ctrl+C now aborts.** `prompts.override({ onCancel })` was a no-op — `override` maps question _names_ to pre-supplied answers, not options — so an aborted prompt was indistinguishable from an unanswered one and each caller's `?? default` answered on the user's behalf. Pressing Ctrl+C at every prompt still scaffolded a full project and printed "Setup complete!". Prompts now receive a real `onCancel` handler that raises `PromptCancelledError`, which the CLI reports as `Cancelled.` and exits `130`.

  **chDB scaffolding works on the canary channel.** Canary builds pin siblings to `0.0.0-canary-*`, which cannot satisfy `chdb`'s `peerOptional @hypequery/clickhouse@">=2.1.2"`, so npm aborted the scaffold install with `ERESOLVE` and `hypequery init --database chdb` ended with "chdb is not installed". Canary installs on npm now pass `--legacy-peer-deps`; stable installs and other package managers are unchanged.

## 1.13.0

### Minor Changes

- 0e52fd9: Complete the interactive `init` path with database-driver and authentication
  choices, skip unused ClickHouse credential questions, and warn before
  scaffolding outside a directory containing `package.json`.

### Patch Changes

- f049012: Drop the `@hypequery/clickhouse` dependency from the CLI.

  `hypequery generate` reached into `@hypequery/clickhouse/cli` for the two
  functions it needed (`generateTypes`, `clickhouseToTsType`), which pulled the
  entire query builder — roughly 1.1 MB — into every CLI install. The generator
  now lives in the CLI itself, so `npx @hypequery/cli` installs neither the
  query builder nor its module graph.

  Nothing changes for users. The query builder is still what the scaffolder
  installs into _your_ project, and `@hypequery/clickhouse/cli` plus the
  `hypequery-generate-types` bin keep working exactly as before.

## 1.12.1

### Patch Changes

- e7a2ae8: Fix `ERR_MODULE_NOT_FOUND: Cannot find package '@hypequery/clickhouse'` on a clean install.

  `@hypequery/clickhouse` backs `hypequery init` and `hypequery generate`, but it was declared as an _optional_ peer dependency while being imported statically. Package managers skipped installing it (pnpm skips peers entirely; npm skips optional ones), so every command — including `hypequery --help` — crashed before running on a fresh `npx @hypequery/cli` install. It is now a regular dependency.

  Type generators are also loaded on demand, so a failure to resolve one no longer takes down unrelated commands.

## 1.12.0

### Minor Changes

- ec3cc55: Add a one-command deployment workflow that builds, prepares, and submits an API
  module, while exposing prebuilt uploads through `deployment:submit`.

  `hypequery deploy <api-module>` now orchestrates build → release → submission,
  and resolves the Cloud endpoint and token before building so a missing or
  expired login fails immediately instead of after a full bundle build.

  `hypequery deploy <bundle> --release <file>` still works but is deprecated and
  now prints a warning. Use `hypequery deployment:submit <bundle> --release
<file>` instead.

## 1.11.0

### Minor Changes

- e28bfed: Add browser-based Cloud login with PKCE, OS credential-vault storage, logout,
  and automatic authenticated deployment.

  `hypequery deploy` now also accepts an `http://127.0.0.1` or `http://localhost`
  submission endpoint for local Cloud development, warning that the token is sent
  in cleartext; all other endpoints still require HTTPS. `HYPEQUERY_API_TOKEN`
  must now be paired with `--endpoint` or `HYPEQUERY_DEPLOYMENT_ENDPOINT` — the
  CLI never combines one explicit value with the other from the stored login
  profile. A `HYPEQUERY_API_TOKEN` left in a project `.env` is picked up by this
  rule and must be unset to use `hypequery login`.

## 1.10.4

### Patch Changes

- e64edf3: Run bundled deployment queries through their Serve `execute` wrapper so
  runtime context factories and input/output validation remain active.

## 1.10.3

### Patch Changes

- Updated dependencies [ce908d8]
  - @hypequery/deployment@0.6.0

## 1.10.2

### Patch Changes

- 25adcdc: Remove the experimental local Studio flag, playground telemetry, and the optional
  Gateway dependency. `hypequery dev` continues to provide the development server,
  API documentation, OpenAPI contract, watch mode, and terminal execution logs.

## 1.10.1

### Patch Changes

- 4bff661: Clean up the experimental local gateway when dev-server startup fails.

## 1.10.0

### Minor Changes

- b775d7c: Add anonymous, opt-out usage telemetry to the experimental playground gateway. Telemetry is a no-op until an ingest endpoint is configured, prints a one-time disclosure on first enabled run, and never captures SQL, query names, inputs, results, or paths (machine UUID + hashed project id only; endpoint names hashed, durations bucketed). Opt out with `hypequery dev --no-telemetry`, `HYPEQUERY_TELEMETRY_DISABLED=1`, or `DO_NOT_TRACK=1`; it is also auto-disabled in CI.

## 1.9.5

### Patch Changes

- Updated dependencies [04abd3c]
  - @hypequery/protocol@0.9.0
  - @hypequery/deployment@0.5.1

## 1.9.4

### Patch Changes

- Updated dependencies [7097da6]
  - @hypequery/deployment@0.5.0
  - @hypequery/protocol@0.8.0

## 1.9.3

### Patch Changes

- Updated dependencies [9a8ac57]
  - @hypequery/deployment@0.4.0
  - @hypequery/protocol@0.7.0

## 1.9.2

### Patch Changes

- Updated dependencies [3de49ce]
- Updated dependencies [eb5faec]
- Updated dependencies [35af6f4]
  - @hypequery/deployment@0.3.0

## 1.9.1

### Patch Changes

- Updated dependencies [268818b]
- Updated dependencies [7afcf16]
  - @hypequery/deployment@0.2.0
  - @hypequery/protocol@0.6.0

## 1.9.0

### Minor Changes

- 7c4be46: Add authenticated, idempotent streaming submission of verified deployment
  bundles and target-bound releases.

## 1.8.0

### Minor Changes

- 3a8cad6: Add deterministic target-bound deployment release envelopes and a CLI command
  that prepares them only from fully verified deployment bundles.

### Patch Changes

- Updated dependencies [3a8cad6]
  - @hypequery/protocol@0.5.0

## 1.7.0

### Minor Changes

- b92a0a1: Add versioned deployment bundle manifests, canonical identities, deterministic
  bundle directory builds, and strict filesystem verification for deployment and
  runtime artifact bytes.

### Patch Changes

- Updated dependencies [b92a0a1]
  - @hypequery/protocol@0.4.0

## 1.6.0

### Minor Changes

- fdec655: Build deterministic Node runtime artifacts automatically when deployment metadata references Serve handlers.

## 1.5.0

### Minor Changes

- 05d2a4d: Add canonical deployment contract encoding and domain-separated identities, expose deployment generation on Serve APIs, and add CLI build and validation commands for deployment artifacts.

### Patch Changes

- Updated dependencies [05d2a4d]
  - @hypequery/protocol@0.3.0

## 1.4.0

### Minor Changes

- 28e5abe: `hypequery init --database chdb` scaffolds a project straight onto embedded ClickHouse (chDB) — no server or credentials, and no `.env` is created or updated. The scaffolded `client.ts` uses `createQueryBuilder({ adapter: chdbAdapter({ session }) })` from `chdb/hypequery`, `chdb` is installed as a scaffold dependency instead of relying on `CLICKHOUSE_*` env vars, and the credential prompts are replaced by a single storage question (in-memory by default, or an on-disk session directory such as `./analytics.chdb` via `--chdb-path`).

  `hypequery generate --database chdb [--chdb-path <dir>]` introspects the embedded session — the type generator's client seam is now satisfiable by a chDB session, so schema types regenerate without an HTTP connection. Persistent sessions are selected explicitly with `--chdb-path`; in-memory sessions remain process-local and start empty in a later CLI invocation. Dependency-based detection produces an actionable explicit-command hint rather than silently opening an empty session. Dataset scaffolding during `init` uses the same embedded introspection client instead of falling back to an HTTP ClickHouse connection. `chdb` stays out of the CLI's own dependencies; it is resolved dynamically from the user's project and a missing install produces an actionable error instead of a resolution failure.

## 1.3.1

### Patch Changes

- 688a9e2: Harden logging and diagnostics without changing public APIs: never mark
  authenticated or tenant-aware responses as publicly cacheable, log the
  parameterized SQL template instead of a value-substituted string, and redact
  connection URLs in CLI output and error messages.

## 1.3.0

### Minor Changes

- d7259f0: Tighten semantic API type inference, add projection-aware dataset and metric result
  types, preserve projected rows through React analytics hooks, and add static manifest
  generation for Next.js clients.

  BREAKING (types only, no runtime change): dataset and metric result rows are now
  projection-typed. `DatasetQueryResultFor` / `MetricResultFor` rows — including the
  `output` types produced by `InferApiType` / `InferAPIType` and the result of
  `createDatasetClient().execute()` — no longer expose dimension keys or `period`
  unless the query selects them via `dimensions` / `by`. Code that read dimension
  fields off default (non-projected) result types must now pass the projection in
  the query it executes.

## 1.2.1

### Patch Changes

- b116f9d: Improve `generate:datasets` measure heuristics so ID and coordinate columns are emitted as dimensions but not nonsensical sum/avg measures.

## 1.2.0

### Minor Changes

- 75349dd: Add first-class semantic dataset scaffolding to the CLI.

  - `hypequery init` can now scaffold either the query or dataset workflow, select
    ClickHouse tables, generate an API entrypoint, and optionally add a
    context-based authentication scaffold.
  - Add `hypequery generate:datasets` for generating typed dataset definitions
    from an existing ClickHouse schema, with include/exclude table controls.
  - Improve project discovery, generated ClickHouse type handling, prompts, and
    dependency installation for the new scaffold layouts.

## 1.1.2

### Patch Changes

- 29761f3: Release `@hypequery/clickhouse` as `2.0.0` and include the related CLI patch release.

  For `@hypequery/clickhouse`, this release includes:

  - a refactor toward an explicit query-node internal model
  - stricter `withRelation()` behavior for chained relationships
  - stricter tuple `IN` validation and improved empty-set filter semantics
  - additive `groupBy()` behavior and improved aggregation inference
  - support for ClickHouse-native builder features such as `arrayJoin()`, `leftArrayJoin()`, `limitBy()`, and `withTotals()`
  - exported built-in time-bucketing helpers such as `toStartOfMinute()` through `toStartOfYear()`
  - `url` as the preferred ClickHouse connection field, while keeping deprecated `host` compatibility

  For `@hypequery/cli`, this release includes:

  - stricter non-interactive setup behavior with cleaner failure paths
  - NodeNext-safe generated scaffold imports
  - improved scaffold dependency installation, including `zod` and aligned canary sibling versions
  - support for `--skip-connection` during init scaffolding

- Updated dependencies [29761f3]
  - @hypequery/clickhouse@2.0.0

## 1.1.2

### Patch Changes

- Harden the CLI for release and generated scaffold reliability. This includes:

  - stricter non-interactive `init` behavior, including cleaner failure paths when connection validation fails
  - support for `--skip-connection` during scaffolding
  - NodeNext-safe generated relative imports such as `./client.js` and `./schema.js`
  - improved scaffold dependency installation, including `zod`
  - aligned canary scaffold dependency versions when scaffolding from a canary CLI build
  - cleaner cancellation and overwrite flows during interactive setup

## 1.1.1

### Patch Changes

- cfaa3c5: Fix tuple type inference in generated types from the `hypequery generate` command to properly render positional tuple types instead of falling back to `string`. This includes:

  - Added helper functions `splitTopLevelArgs`, `unwrapType`, and `getPrimitiveTsType` for better maintainability
  - Added support for `Tuple(...)` types to render as positional TypeScript tuple types
  - Added support for `LowCardinality` wrapper types
  - Added support for nested tuple types within `Array`, `Map`, and `Nullable` wrappers
  - Added test coverage for tuple type inference scenarios

## 1.1.0

### Minor Changes

- 66a6ca4: Update the CLI scaffolding and package guidance to use the current `initServe()` + `query({ ... })` + `serve({ queries })` path by default.

  - generate `analytics/queries.ts` templates that destructure `{ query, serve }` from `initServe(...)`
  - scaffold example queries using object-style `query({ ... })` definitions instead of the older chained builder-first serve style
  - emit an exported `api = serve({ queries: { ... } })` shape by default
  - align CLI docs and generated comments with the current main-path docs and dev workflow

  This makes new projects start on the current serve/query API without needing a separate migration step after scaffolding.

### Patch Changes

- Updated dependencies [66a6ca4]
  - @hypequery/serve@0.2.0

## 1.0.0

### Patch Changes

- Updated dependencies [cc466d5]
  - @hypequery/clickhouse@1.6.0

## 0.0.9

### Patch Changes

- Re-release to ensure CI builds `dist` artifacts before publishing so the CLI ships with compiled sources.

## 0.0.8

### Patch Changes

- 4bbab53: Enable query execution stats logging in dev server. Removed "Coming soon!" placeholder as the feature is already implemented via `serveDev`.
- Updated dependencies [4bbab53]
  - @hypequery/serve@0.0.7

## 0.0.7

### Patch Changes

- f99e80e: Pre-release improvements:
  - CLI loading spinners, serve runtime fixes, and React integration updates
- Updated dependencies [f99e80e]
  - @hypequery/serve@0.0.4
