# @hypequery/mcp

## 0.19.2

### Patch Changes

- 950e333: An MCP server started with `--client-contract-url` accepts hour and minute periods with a UTC offset (`2026-10-25T02:00:00+02:00`), which `@hypequery/datasets` 1.0 servers will send. Before, it refused the whole result. Update it before the server it reads from.
- Updated dependencies [9bc31ed]
- Updated dependencies [90c1e86]
- Updated dependencies [c1ea933]
  - @hypequery/datasets@0.39.0

## 0.19.1

### Patch Changes

- 164dcf0: Link to the hypequery homepage from each package README.
- Updated dependencies [09848da]
- Updated dependencies [421e2c4]
- Updated dependencies [8c73c55]
- Updated dependencies [5599c03]
- Updated dependencies [12b73c5]
- Updated dependencies [9b54876]
- Updated dependencies [9faa859]
- Updated dependencies [e5ee279]
- Updated dependencies [6fbcc16]
- Updated dependencies [b1181d5]
- Updated dependencies [48014cf]
- Updated dependencies [2690c85]
- Updated dependencies [164dcf0]
  - @hypequery/datasets@0.38.0
  - @hypequery/protocol@0.32.1

## 0.19.0

### Minor Changes

- 50ce87c: `createMCPHttpHandler` is now stateless and serves MCP 2026-07-28, while still serving 2025-era clients.

  - 2026-07-28 clients send self-contained requests (`server/discover`, per-request `_meta`, `Mcp-Method`/`Mcp-Name` headers). 2025-era clients keep working: `initialize` is answered without an `Mcp-Session-Id`, and their later requests stand alone too. `GET` and `DELETE` are answered `405`, because there is no standing stream and no session.
  - Nothing is held in memory between requests, so you can run any number of processes behind any load balancer. Sticky routing is no longer needed.
  - Every request is authenticated, and every request that lists or calls tools or prompts gets an executor from `createExecutor` for its principal. `initialize`, `server/discover` and notifications never reach the backend. `createExecutor` therefore runs per request: keep it cheap, or cache inside it.
  - New options: `maxConcurrentRequests` (default 100, `503` beyond it) and `catalogTtlMs` (the `ttlMs` on 2026-07-28 `tools/list`/`prompts/list` results, default 0; `cacheScope` is always `private`).
  - Deprecated: `maxSessions`, `sessionIdleTimeoutMs` and `MCPHttpHandler.sessionCount`. The options are still validated and are otherwise ignored; `sessionCount` is always 0.
  - `HypequeryMCPHttpExecutor` no longer latches after the backend's contract changes. It adopts the new contract in place, and the next `tools/list` shows it. A backend `409` during a query is still `MCP_STALE_CONTRACT`, now retryable, with the message "list tools again" instead of "reconnect".
  - Browser CORS now allows the `mcp-method` and `mcp-name` request headers, and no longer lists the session headers or `GET`/`DELETE`.

  The 2026-07-28 serving comes from `@modelcontextprotocol/server` v2, used only inside the HTTP handler. `MCPToolExecutor`, `HypequeryMCPProtocolServer` and stdio still use `@modelcontextprotocol/sdk` v1 types, so code that compiles against them is unaffected.

## 0.18.0

### Minor Changes

- 34c6c94: Datasets can declare multi-stage measures (RFC 0034, Proposed): a two-stage value now has one name and one definition, instead of a `nested` or `total` calculation rebuilt on every query.

  - `measure.nested(input, { grain, then })` evaluates `input` per the query's grouping plus `grain`, then reduces those values with `then` (`sum`, `avg`, `min` or `max`). `measure.nested('units', { grain: ['sku'], then: 'max' })` is the busiest SKU's units in each group. `timeGrain: 'day'` also groups the first stage by day, for "average daily revenue per month". `fillTimeGrain: true` counts days with no rows as 0 (sum or count inputs, with one bounded time range).
  - `measure.total(input, { keep })` or `{ exclude }` puts `input` at a coarser grouping on every row. `measure.total('units', { keep: ['product'] })` is each product's units, whatever else the query groups by. `keep: []` is the grand total.
  - They chain: a nested or total measure may read another one, directly or through a derived measure, up to three deep. Cycles are refused when the dataset is defined.
  - Every stage reads one scoped population (tenant, row policies, enforced constraints, filters, segments). No stage reads the source table, so none can see another tenant's rows.
  - Query calculations read them like any measure. `formula`, `rank`, `share`, `total` and `nested` work, and `shift`, `compare`, `trailing` and `toDate` windows re-evaluate every stage over the earlier period's or the window's rows. A `cumulative` window, a `filter` calculation and `other` ranking refuse them by name.
  - Contract 3 gains `kind: "nested"` and `kind: "total"` records, and the contract 3 feature registry gains `nestedMeasures` and `totalMeasures`. A deployment that declares neither keeps its version, bytes and identity.
  - RFC 0019: a nested or total measure is visible only when every dimension it groups by is visible (and the time field, with a `timeGrain`).
  - Catalogs, the agent-safe projection, MCP `get_dataset_schema` and the MCP dataset guide list them with their kind and grouping. The deployment data plane accepts them as `window` inputs, except `cumulative`, and refuses them as `other` rankings.
  - ClickHouse only in this version. Other dialects and the backend execution path refuse them by name. Python parity is a follow-up; until then Python's contract validator refuses a deployment that declares one.

  Consumer-breaking: `ProtocolDeploymentMeasureV3` may now be a `ProtocolDatasetNestedMeasure` or `ProtocolDatasetTotalMeasure`, and `ProtocolContract3Feature` gains `nestedMeasures` and `totalMeasures`. In `@hypequery/datasets`, `DatasetMeasureDefinition` gains `NestedMeasureDefinition` and `TotalMeasureDefinition`, catalog measure `kind` may be `nested` or `total`, and `splitDatasetMeasures` returns a `multiStage` record. Migration: handle the new kinds in any exhaustive `switch` over measure kinds or `Record` over contract 3 features. A contract 3 consumer on an older `@hypequery/protocol` refuses a deployment that declares one, so upgrade it (for hypequery Cloud, deployment intake) before publishing such a model.

### Patch Changes

- 29208f8: Review fixes for nested and total measures (RFC 0034):

  - **`removeFilters` on total measures.** `measure.total('units', { exclude: ['region'], removeFilters: true })` ignores the caller's filters on the dimensions the total drops: every dimension but `keep`, or `exclude`. A modelled share of all regions then stays a share of all regions when a dashboard filters to one. Filters on kept dimensions and on the time key still apply, as do tenant scope, row policies, enforced constraints and segments. A query that reads such a total under enforced constraints runs uncached, because a filter and an identical constraint no longer select the same rows.
  - **A total must group by what it keeps.** A query that selects a `keep` total without grouping by every kept dimension is refused, instead of silently returning a coarser number. `keep: []` stays the grand total.
  - **A `timeGrain` coarser than the query's buckets is refused**, for example `timeGrain: 'day'` with `by: 'hour'`.
  - **The `other` row.** A nested measure's grain on a dimension bucketed by `other` now groups by the bucketed value, as a query-level `nested` calculation does. Moving a question from one to the other no longer changes the Other row.
  - MCP `get_dataset_schema` lists `removeFilters`.

  Consumer-breaking: `ProtocolDatasetTotalMeasure` gains an optional `removeFilters: true`. A consumer that evaluates total measures must apply it; one that ignores it returns a filtered total where the model asks for an unfiltered one. Migration: honour `removeFilters` as RFC 0034 describes, or refuse contracts that set it.

- Updated dependencies [34c6c94]
- Updated dependencies [29208f8]
- Updated dependencies [817509a]
  - @hypequery/protocol@0.32.0
  - @hypequery/datasets@0.37.0

## 0.17.0

### Minor Changes

- 027f75e: Two query-scoped calculations compute a measure at a different grain from the result's rows.

  - `total` (RFC 0026): `{ name, total: { measure, of? } }` puts the measure at the coarser grain `of` on every row. For example, a product's total units go on each of its SKU × location rows. Leave out `of` for the grand total. It accepts what `share` accepts and is computed the same way, without the division. A `sum` or `count` total is a window sum. Any other aggregation is re-aggregated from source rows and joined back, so it is exact.
  - `nested` (RFC 0032, Proposed): `{ name, nested: { measure, grain, then } }` evaluates `measure` per group of the query's dimensions plus `grain`, then aggregates those values per group of the query's dimensions with `then` (`sum`, `avg`, `min` or `max`). For example, `nested: { measure: 'units', grain: ['product'], then: 'avg' }` by region is the average units per product in each region. The measure may be any visible published measure, or an earlier `filter` or `formula` output. Window and shift measures are refused. The grain may name any dimension the caller may group by, local or one hop. The inner stage applies the query's filters, segments, tenant scope and `other` bucketing. The query's dimensions plus the grain stay within `maxDimensions`.

  Both outputs are `number` columns, reported in `meta.calculations` with kind `total` or `nested`. They can be used in `having` and `orderBy`, but they are not inputs to other calculations. A non-additive `total` and every `nested` calculation need ClickHouse. Other dialects refuse them by name, and the portable executor reports them as `unsupported-capability`. The deployment data plane checks a nested grain against what the caller may group by (RFC 0019). The MCP `query_dataset` schema advertises both kinds, and the local MCP server counts a nested calculation's dimensions plus grain against its `maxDimensions`.

  With `fill: true`, an empty period's `total` and `nested` values are `null`, whatever the server's `join_use_nulls` setting. A `count` total whose `of` keeps `period` is re-aggregated and joined over a filled series, because the series counts an empty period as `0`; like a non-additive total, it needs ClickHouse.

  Fixed: a query with more than one non-additive `share` failed on ClickHouse with `Unknown expression identifier`. This included one grouped share plus a grand-total share. Joined denominator keys are now renamed, so the outer stage can read every column.

  Consumer-breaking: `ProtocolQueryCalculation`, `ProtocolCalculationKind` and `PROTOCOL_CALCULATION_KINDS` gain `total` and `nested`. `ProtocolCalculationColumn.kind` (and datasets' `DatasetCalculationColumn.kind`) may now be `total` or `nested`, and the result validator accepts both. Migration: handle the two new kinds in any exhaustive `switch` over calculation kinds. A consumer that validates results with an older `@hypequery/protocol` refuses results that carry the new kinds, so upgrade it before requesting them.

### Patch Changes

- d178967: One-command onboarding from a coding agent's chat.

  - `hypequery start` installs the agent skills and adds the MCP server to the agents on this machine, then prints the next step. It never prompts: what only a person can do, such as putting the ClickHouse password in `.env`, comes back as `needs`.
  - `hypequery next` prints the one onboarding step that is due, with instructions written for an agent (never ask for the password in chat; show the dataset plan before writing datasets).
  - `hypequery doctor` checks Node, the ClickHouse connection and whether its user is read-only, `.env` (git-ignored, not world-readable), datasets and Serve API, Cloud sign-in, every agent's MCP entry and the skills, naming the fix for each problem.
  - `hypequery mcp:install` adds the local `hypequery mcp` server (absolute Node path, credentials kept in `.env`) or `--hosted` connector to Claude Code, Cursor, Codex or Claude Desktop. It changes only entries it wrote, backs the file up, and supports `--dry-run` and `--remove`.
  - `hypequery login --device --no-wait` prints the link and code and exits; run it again after approving to finish. Agents can relay the link in chat instead of blocking on a poll.
  - `hypequery skill install` now defaults to `--scope user` (`~/.claude/skills`, `~/.agents/skills`) and reports every skill file by absolute path. Pass `--scope project` for the previous behaviour.
  - `HYPEQUERY_PROJECT_DIR` makes the CLI change into a project before loading `.env`; MCP entries written by `mcp:install` set it.
  - The CLI now declares `engines.node >=22.12.0`, which its dependencies already required, and exits with a clear message on older Node. `@hypequery/mcp` declares `>=20`.

- Updated dependencies [0dfbeb1]
- Updated dependencies [ca72e94]
- Updated dependencies [027f75e]
  - @hypequery/datasets@0.36.0
  - @hypequery/protocol@0.31.0

## 0.16.0

### Minor Changes

- f896806: MCP query parity: `query_dataset` now offers the analysis features the semantic query protocol already runs.

  - `@hypequery/mcp`: `query_dataset` and `query_metric` accept `and` / `or` / `not` filter groups beside flat filters (each comparison keeps its field's operators), `inDateRange` relative ranges on time fields (`last 30 days`, `this quarter`, ...), and `timeKey` on datasets with alternate time axes (RFC 0029). `query_dataset` also accepts `fill` and RFC 0026 `calculations` (`filter`, `shift`, `window`, `formula`, `compare`, `rank`, `share`), `limitBy` and `other`; `orderBy` and `having` may name calculation outputs, and results carry `meta.calculations`. The flat filter form is unchanged. A new `queryFeatures` option on `createMCPExecutor` and `createMCPDiscoveryExecutor` turns each feature off (all default on); a gateway whose data plane validates under expression extension 1 sets `calculations: false`. Host `maxFilters` ceilings count comparisons inside groups (and, on a calculated query, `having` and filter-calculation conditions), as the dataset client does. A query the dataset client refuses as invalid (for example `fill` without a time range) is now `MCP_INVALID_ARGUMENTS` with the client's reasons rather than a retryable `MCP_EXECUTION_FAILED`. Deeply nested arguments are refused before parsing. The HTTP bridge (`--client-contract-url`) is unchanged: client contract 1 cannot describe these fields, so it neither advertises nor forwards them, and refuses them as before.
  - `@hypequery/datasets`: `buildCanonicalSemanticQuerySchemas`, `buildDatasetInputSchema` and `buildMetricInputSchema` take opt-in `filterGroups`, `relativeDates`, `fill` and `calculations` options (off by default, so existing schemas and manifest hashes are unchanged). With `filterGroups`, comparisons sharing an operator set share one schema shape, and groups and formulas are described once through `$ref`s to root `definitions`. New `toProtocolDatasetQuery` turns a dataset client query into the RFC 0003 dataset query envelope a semantic data plane validates. `JsonSchema` gains `pattern`, `$ref` and `definitions`. The protocol schema builders refuse `filterGroups`, `relativeDates` and `calculations` by name, since RFC 0004 schemas cannot describe them.

  The datasets API change is additive: a new `toProtocolDatasetQuery` export, new optional `SemanticQuerySchemaOptions` inputs, and new optional `JsonSchema` members (`pattern`, `$ref`, `definitions`), which schemas built without the new options never set.

  Consumer-breaking: no

### Patch Changes

- Updated dependencies [7bad2d0]
- Updated dependencies [f896806]
- Updated dependencies [7bad2d0]
- Updated dependencies [7bad2d0]
  - @hypequery/datasets@0.35.0
  - @hypequery/protocol@0.30.0

## 0.15.2

### Patch Changes

- Updated dependencies [45c9ca6]
- Updated dependencies [4293abd]
- Updated dependencies [ed06db9]
- Updated dependencies [2a14baa]
- Updated dependencies [a1408f9]
- Updated dependencies [b7a8b87]
- Updated dependencies [d524117]
- Updated dependencies [b1cd3ce]
  - @hypequery/datasets@0.34.0
  - @hypequery/protocol@0.29.0

## 0.15.1

### Patch Changes

- Updated dependencies [60eb711]
  - @hypequery/protocol@0.28.0
  - @hypequery/datasets@0.33.0

## 0.15.0

### Minor Changes

- cd398d2: `createMCPDiscoveryExecutor` accepts `businessContext`, so a hosted gateway serves a deployment's reviewed business context the way `createMCPExecutor` does: `list_datasets` carries it (in full up to 32 KiB, otherwise the summary and a pointer) and `get_business_context` is listed and returns it. The tools, results and manifest hash are identical to the local executor's for the same catalog and context; an empty document adds nothing. hypequery Cloud uses this to serve the context published in version 2 deployment bundles on the tenant `/mcp` endpoint that `@hypequery/agent` and `hypequery.agent` call.

## 0.14.0

### Minor Changes

- f99c717: `createMCPExecutor({ businessContext })` gives agents the project's reviewed business context (from `defineBusinessContext`): `list_datasets` carries it (only the summary, with `truncated: true`, when it is over 32 KB) and a new `get_business_context` tool returns all of it. Without `businessContext`, the tools and their output are unchanged. `formatBusinessContext()` renders a context as Markdown for a system prompt.

### Patch Changes

- f99c717: `get_dataset_schema` names the time dimension when the dataset's `timeKey` is a column that a dimension reads under another name (`timeKey: 'occurred_at'` with `occurredAt: dimension.timestamp({ column: 'occurred_at' })`); it was `null`. `list_datasets` counts dimensions, measures and metrics from the same projection `get_dataset_schema` returns, so derived measures are counted and the two tools agree.
- 00e2130: `query_dataset` and `query_metric` now advertise an input schema that Claude, OpenAI and other model APIs accept: valid JSON Schema draft 2020-12, one object with no top-level `anyOf`, `oneOf` or `allOf`, listing every dataset's fields with each option labelled by the datasets it belongs to. Before, an MCP client that forwards schemas unchanged, such as Claude Code, dropped `query_dataset` without any error. The server still validates every call against the exact per-dataset schema and returns a correctable `MCP_INVALID_ARGUMENTS` error, and the manifest hash is unchanged. A query tool with nothing under it (no named metric, or no directly queryable dataset) is no longer listed, so agents stop spending calls on a tool that rejects every input.

  A rejected query argument now says what is offered instead. The local server reports the problem in the dataset the call named (for example `dimensions.0: Invalid input: expected "device"`) instead of `arguments: Invalid input`, and lists the datasets when none matches. The client-contract bridge adds the names the endpoint accepts at that pointer (`Invalid client query at /dimensions/0. Offered by "orders": "amount", "country".`). Messages name only what the tool already offers, never a submitted value or key.

- 22766a7: `createMCPServeAuthenticator` now accepts `@hypequery/serve` strategies such as `createJwtStrategy(...)` and `createApiKeyStrategy(...)` under `strict` mode. `MCPServeAuthRequest.method` is typed as the new `MCPServeHttpMethod` (serve's `HttpMethod`) instead of `string`.
- 2fb4f98: A tenant-scoped caller that filters on a dataset's tenant field in `query_dataset` or `query_metric` now gets `MCP_INVALID_ARGUMENTS` (`correctable_input`, `retryable: false`, `relist: false`, `reason: "MCP_TENANT_FIELD_NOT_FILTERABLE"`) with a hint to remove the filter, instead of a retryable `MCP_EXECUTION_FAILED`. The tenant is fixed by the caller's credential, so retrying could never succeed. Grouping by the tenant field and refusing tenant arguments are unchanged.
- Updated dependencies [f99c717]
- Updated dependencies [8a03109]
  - @hypequery/datasets@0.32.0
  - @hypequery/protocol@0.27.0

## 0.13.0

### Minor Changes

- 33dfaf4: Client contracts can carry field metadata: a field's annotations may now include `synonyms`, `examples`, `format`, `unit` and `currency` (RFC 0018 amendment, 5 November 2026), the same vocabulary the deployment contract already validates. The MCP HTTP bridge returns it with each endpoint profile from `get_dataset_schema`, so agents served from a Python backend or Cloud see the synonyms, example values and units that local mode already shows.

  Field metadata is negotiated so released consumers keep working. Validators before this release reject the new members, so producers emit them only to a discovery request whose `x-hypequery-client-features` header names `field-metadata`; the MCP bridge sends it. `@hypequery/protocol` adds `CLIENT_CONTRACT_FEATURES_HEADER`, `acceptsClientFieldMetadata`, `parseClientContractFeatures` and `withoutClientFieldMetadata` (the reduced view for consumers that did not ask), and the `ClientAnnotationText` type. `buildClientContract` gains `fieldMetadata` (off by default): a Cloud or host discovery route sets it from the request header. Both views share every `schemaHash`, so neither invalidates generated clients or connected bridges.

  Upgrade `@hypequery/protocol`, `@hypequery/mcp` and `@hypequery/cli` together with the producer you pair them with; a producer that only sends field metadata on request is safe with older consumers either way.

- 33ab1d9: MCP tool errors can carry three optional host fields:

  - `hint`: the next action, in one sentence.
  - `docsUrl`: a page explaining the failure.
  - `requestId`: the host's request id.

  Set them through `MCPToolError`'s options, or pass them to `mcpToolErrorFromSemanticFailure`. Every tool's error envelope schema lists them, so MCP SDK clients accept errors that include them.

- 33dfaf4: Self-hosted remote MCP over Streamable HTTP, with OAuth resource-server support.

  - `@hypequery/mcp`: `createMCPHttpHandler` answers Fetch `Request`s (Node through `listenMCPHttpServer` or `createMCPNodeRequestListener`; also Bun, Deno and Cloudflare Workers with the `nodejs_compat` flag, since the package imports Node built-ins). Every request checks `Host` and `Origin` (DNS-rebinding protection), then the credential. Each session belongs to the principal that opened it and gets its own executor for that principal's tenant; another principal using its id gets `404`. Bodies, open sessions and idle sessions are bounded, and `close()` during a session open leaves nothing behind. Pass `allowedOrigins` and a browser page's preflight is answered before any credential, with the CORS headers a page needs to read replies, the session id and the OAuth challenge (`allowedRequestHeaders` adds request headers).
  - Credentials: `createMCPStaticKeyAuthenticator` (one shared key), or `createMCPServeAuthenticator`, which reuses `@hypequery/serve` auth strategies such as `createJwtStrategy`. With `oauth` configured, the server publishes RFC 9728 protected-resource metadata, answers with RFC 6750 `WWW-Authenticate` challenges that point at it, and enforces `requiredScopes`. Set the JWT strategy's `audience` to the resource URL, and no other: `createMCPServeAuthenticator({ audience })` throws for a `createJwtStrategy` strategy that also accepts another audience, or none, since a token naming only that audience would otherwise open a session. `hypequery mcp --http --resource` applies it. There is no authorization server.
  - `@hypequery/serve`: the MCP source now carries the app's auth strategies and tenant extraction (`ServeMcpAuth`).
  - `@hypequery/cli`: `hypequery mcp --http` with `--port`, `--host`, `--allowed-hosts`, `--allowed-origins`, and the OAuth flags `--resource`, `--authorization-servers` and `--required-scopes`. Callers send `HYPEQUERY_MCP_KEY`, or without it are verified by the app's `defineServe` auth, each with its own tenant. Because MCP applies only the global auth and tenant, `--http` refuses to verify callers that way when a dataset or metric entry sets its own `auth`, `requiredRoles`, `requiredScopes`, `middlewares` or `tenant`, or when `defineServe({ middlewares })` or `api.use()` adds global middlewares (the MCP source reports their count); serve one trusted principal with `HYPEQUERY_MCP_KEY` instead. `--client-contract-url --http` accepts only the static key and never forwards callers' credentials.

### Patch Changes

- c307bf6: `get_dataset_schema`'s output schema now declares `segments`, so datasets with segments return `structuredContent` that matches the advertised schema. Every tool's error envelope now lists `MCP_CATALOG_TOO_LARGE` among its codes. The `dataset_guide` prompt now says window and shift measures need `grain` (not `by`) and a bounded time range.
- Updated dependencies [33dfaf4]
- Updated dependencies [83606fe]
  - @hypequery/protocol@0.26.0
  - @hypequery/datasets@0.31.0

## 0.12.0

### Minor Changes

- a649997: Hosted error details on MCP tool errors: `MCPToolError` and its published error envelope carry optional `retryAfterSeconds`, `relist` and `reason` (a host's own stable code), and a new `MCP_RATE_LIMITED` code (category `budget`, retryable). `mcpToolErrorFromSemanticFailure` maps a semantic data-plane failure to the MCP error an agent receives, and `createMCPErrorResponse` is exported so hosts build tool errors exactly as the local server does.

### Patch Changes

- 148b262: Describe the package as a ClickHouse MCP server in its npm description, keywords and README, with a link to the five-minute quickstart.
- 75648f9: Add `mcpName` (`io.github.hypequery/hypequery`) to the package manifest and a `server.json`, so the server can be published to the official MCP Registry. The build and the release version step write the package version into `server.json`, since the registry verifies `mcpName` against the npm release it names. No runtime change.
- Updated dependencies [8d02067]
- Updated dependencies [872713e]
- Updated dependencies [b99de97]
- Updated dependencies [3bb485c]
- Updated dependencies [4c7cc13]
- Updated dependencies [d8829e6]
- Updated dependencies [5537990]
- Updated dependencies [ae3a5fd]
  - @hypequery/datasets@0.30.0
  - @hypequery/protocol@0.25.0

## 0.11.3

### Patch Changes

- Updated dependencies [86f9207]
  - @hypequery/datasets@0.29.0

## 0.11.2

### Patch Changes

- 17ffe2b: Strict client-query rejections say where they failed. `validateProtocolClientQuery`
  now sets a JSON Pointer on every `HQ_CLIENT_QUERY` error (`/filters/0/value`,
  `/orderBy/1/field`, `/grain` for agents) instead of the root for most of them.
  Pointers name contract members and item indexes only; an unknown member is still
  reported at the root because its name is submitted data. The shared conformance
  fixtures pin the pointers for TypeScript and Python.

  The typed endpoint schemas from `buildClientContractQuerySchemas` carry the pointer
  as the zod issue path, and the MCP HTTP bridge names it in its error message
  (`Invalid client query at /filters/0/value.`).

- Updated dependencies [4847c9c]
- Updated dependencies [17ffe2b]
- Updated dependencies [2b5ff4e]
  - @hypequery/datasets@0.28.0
  - @hypequery/protocol@0.24.2

## 0.11.1

### Patch Changes

- Updated dependencies [21171cf]
  - @hypequery/protocol@0.24.1

## 0.11.0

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
  - @hypequery/datasets@0.27.0

## 0.10.2

### Patch Changes

- Updated dependencies [5c6c96c]
  - @hypequery/protocol@0.23.0
  - @hypequery/datasets@0.26.0

## 0.10.1

### Patch Changes

- Updated dependencies [db271b2]
- Updated dependencies [3492dc9]
- Updated dependencies [18257df]
- Updated dependencies [ffc2610]
  - @hypequery/datasets@0.25.0
  - @hypequery/protocol@0.22.0

## 0.10.0

### Minor Changes

- 329f16b: Add an HTTP MCP executor over authorized Python client contracts, retaining
  endpoint-specific query permissions and schema pins. Bound discovery, tool
  manifests, streamed JSON results and execution time; reject redirects, stale
  views, private metadata and result fields outside the requested projection.
  Existing local and discovery-only executors remain supported.
  `MCPToolExecutor.listTools`, `listPrompts` and `getPrompt` accept an optional
  cancellation signal, which the protocol server now forwards from each request.

### Patch Changes

- aa10003: Exclude internal runtime and type-test programs from published package tarballs while preserving public runtime and declaration exports.
- cbf8691: MCP tools refuse a `limit` above the endpoint's `maxLimit` with `MCP_INVALID_ARGUMENTS` instead of silently clamping it, so an agent never mistakes a shortened page for the whole answer. Tool schemas built from a client contract advertise that ceiling as the `limit` maximum, and `validateProtocolClientQuery(..., 'mcp')` enforces it. HTTP requests keep clamping, as both Serve implementations do.
- afa5e81: Serve accepts your schemas from Zod 3 or Zod 4. Query inputs and outputs are typed against a structural `ServeSchema` instead of Zod 3's `ZodTypeAny`, so `npm install zod` (which now resolves Zod 4) works with the quick start, and existing Zod 3 projects keep compiling. Query-string coercion and the OpenAPI document read both majors. The optional `zod` peer range is now `^3.23.8 || ^4.0.0`.

  Serve and MCP now depend on `zod@^4.6.6` (was `^3.23.8`), clearing GHSA-mrhx-c7xc-m3w5. For dataset and metric endpoints, whose schemas Serve builds, `VALIDATION_ERROR` issue text and codes now follow Zod 4 (for example `Invalid option: expected one of …`, and no `received` field). Endpoints with your own schemas report whatever your Zod reports, as before.

  `hypequery init` scaffolds `zod@^4.6.6`.

- Updated dependencies [bc14e60]
- Updated dependencies [9d97163]
- Updated dependencies [aa10003]
- Updated dependencies [91804f0]
- Updated dependencies [4af1695]
- Updated dependencies [3661a84]
- Updated dependencies [87ed4ad]
- Updated dependencies [c1f1dd8]
- Updated dependencies [8201f86]
- Updated dependencies [9f19fc3]
- Updated dependencies [fcf39bb]
- Updated dependencies [afa5e81]
- Updated dependencies [2a9ac25]
- Updated dependencies [68b0aa8]
- Updated dependencies [e0f9c6e]
- Updated dependencies [c413f61]
- Updated dependencies [cbf8691]
- Updated dependencies [e32fa97]
- Updated dependencies [dbee699]
- Updated dependencies [bb910a4]
- Updated dependencies [636b46f]
  - @hypequery/datasets@0.24.0
  - @hypequery/protocol@0.21.0

## 0.9.0

### Minor Changes

- 064661f: Expose dataset `having` conditions (HQ-329) on every consumption surface:

  - Serve dataset endpoints accept and forward `having`. The input schema and
    OpenAPI enumerate each dataset's measures, and the endpoint description
    documents the field.
  - MCP `query_dataset` advertises and applies `having`. Local servers and hosted
    discovery gateways list identical schemas (CORE-03), so hosted execution must
    support `having` once it is wired in.
  - React `useDataset`, `useInfiniteDataset` and `useQuery('dataset:…')` accept
    `having` through the Serve API types, constrained to the dataset's measures.
    Metric hooks do not accept it.

### Patch Changes

- Updated dependencies [489a658]
- Updated dependencies [064661f]
- Updated dependencies [aada8f3]
- Updated dependencies [03ba7f2]
- Updated dependencies [0d88c0e]
  - @hypequery/datasets@0.23.0

## 0.8.6

### Patch Changes

- 9b5b523: Support one-hop relationship base measures in dataset queries through the query-builder client. Allow duplicate-insensitive aggregates through belongsTo and all base aggregates through declared hasOne relationships, preserve tenant and fixed-filter scoping, and exclude unmatched target rows from aggregate inputs. Advertise safe names and approximate metadata in runtime catalogs and input schemas, with typed projections through Serve and React.
- Updated dependencies [339deef]
- Updated dependencies [1effbb2]
- Updated dependencies [339deef]
- Updated dependencies [0841d1c]
- Updated dependencies [9b5b523]
- Updated dependencies [f30add1]
  - @hypequery/datasets@0.22.0

## 0.8.5

### Patch Changes

- 40ac480: Refresh production dependencies. Keep the ClickHouse adapter compatible with the client packages' bundled setting types.
- Updated dependencies [7c009de]
- Updated dependencies [97ee149]
- Updated dependencies [40ac480]
  - @hypequery/datasets@0.21.0

## 0.8.4

### Patch Changes

- f9205cb: Add `measure.shift` for period comparisons through the query-builder client. Shifted measures share window time-axis validation, gap filling, filters, tenant scope, and derived formulas. Catalogs and agent projections expose their intervals and time-range requirements.

  Reject shifted source ranges that cross a skipped local calendar bucket, including empty populations, rather than duplicating comparison values.

  Comparisons match partial query ranges and preserve endpoint operators. Catalogs and agent projections expose compatible grains for time measures and their formulas.

- e3ef451: Add typed authoring definitions for trailing, to-date, and cumulative dataset measures. Validate base-measure references and cumulative aggregation support, and reject execution and Cloud publishing until RFC 0015 window planning is implemented.

  Exclude window-dependent derived measures from executable catalogs and query schemas until window planning is available.

  Keep base, derived, and window definitions together in the returned dataset's `measures` registry. Retain `derivedMeasures` as a deprecated compatibility alias, while default queries and standalone metrics continue to use only base measures.

- 6e883b5: Execute trailing, to-date, and cumulative dataset measures through the query-builder client, including sparse-series filling, lookback filters, and derived formulas. Expose window parameters and time-range requirements in catalogs and agent projections. MCP dataset guides list these measures with their time-axis requirements.

  Reject ranges that cross a skipped local calendar bucket, including window lookback, instead of generating duplicate buckets and incorrect totals.

- b3a2966: Add an execution `timezone` to dataset and metric queries, with a client default
  and UTC as the fallback. Buckets, local time-key filters, windows, and period
  comparisons use the selected IANA timezone. Cache entries are separated by
  execution timezone, and Serve and MCP accept query overrides.

  Remove the metadata-only `timezone` field from semantic definitions. Set it on
  `createDatasetClient` or the query instead.

- Updated dependencies [f9205cb]
- Updated dependencies [0846e87]
- Updated dependencies [e3ef451]
- Updated dependencies [6e883b5]
- Updated dependencies [b3a2966]
  - @hypequery/datasets@0.20.0

## 0.8.3

### Patch Changes

- c48b1b0: Add `minute` and `hour` time grains (RFC 0015, HQ-77). They bucket with `toStartOfMinute`/`toStartOfHour` and appear in catalogs, semantic query schemas, and the local MCP tools.

  A new `timeGrains` dataset option restricts the grains a dataset supports, for example to refuse sub-day buckets on a `Date` time key. Queries, `.by()`, and the catalog honor it.

  Publishing to Cloud still emits deployment contract 2:

  - it refuses a sub-day `defaults.timeGrain` or pinned metric grain with an actionable error;
  - it refuses dataset-level `timeGrains` restrictions it cannot preserve;
  - published metric grain lists and rehydrated datasets stay at `day` through `year`.

- b085b08: Expose dataset segments on every query surface. Semantic input schemas, and therefore OpenAPI and the MCP tools, accept `segments` as an enum of the dataset's declared names. Serve dataset and metric endpoints, and the MCP `query_dataset`/`query_metric` tools, forward them to the query. Typed dataset and metric inputs infer declared segment names, including through Serve and React; MCP argument types can opt into a dataset-specific type. Datasets without segments keep their existing schemas.
- Updated dependencies [091b8a6]
- Updated dependencies [1740f23]
- Updated dependencies [c48b1b0]
- Updated dependencies [9bd5e10]
- Updated dependencies [9239794]
- Updated dependencies [b085b08]
  - @hypequery/datasets@0.19.0

## 0.8.2

### Patch Changes

- Updated dependencies [cf9e556]
- Updated dependencies [bcedb68]
- Updated dependencies [343377b]
  - @hypequery/datasets@0.18.0

## 0.8.1

### Patch Changes

- Updated dependencies [18a59de]
- Updated dependencies [f4b30e1]
- Updated dependencies [623136a]
- Updated dependencies [ec62f1d]
  - @hypequery/datasets@0.17.0

## 0.8.0

### Minor Changes

- 6e0743c: Bound the tool manifest itself, not only the queries it describes.

  Every existing budget limits one call. None limited what a client is handed
  before it makes one — and that is the part that grows with the deployment:
  `query_dataset` and `query_metric` carry exact enums of every published dataset,
  dimension, measure, and filter field, so the manifest scales with the catalog
  while the tool count stays at four. A two-dataset catalog already compiles to
  roughly 13.7 KiB, nearly all of it those enums. Every client pays it on every
  connection, and a model pays it out of context before a question is asked.

  `MCPCatalogBudget` adds two ceilings, configurable on both
  `HypequeryMCPExecutor` and `createMCPDiscoveryExecutor`:

  - `maxTools` — 64 by default, 256 maximum. The local server publishes a fixed
    four; this is for the hosted tool modes that publish one tool per dataset or
    per verified metric, where the count follows the catalog.
  - `maxManifestBytes` — 256 KiB by default, 1 MiB maximum.

  A breach raises `MCPCatalogBudgetError`, classified `MCP_CATALOG_TOO_LARGE` in
  the `budget` category and not retryable: the same catalog produces the same
  manifest every time. A hosted gateway is expected to catch it and choose a
  narrower tool mode.

  The manifest is refused rather than truncated. A truncated manifest would show
  an agent fewer targets than the validators behind it accept, and the manifest
  hash would stop identifying the catalog it was compiled from — which is the
  property `CORE-03` exists to preserve.

  Discovery measures the catalog before `_meta` is attached, so the provenance a
  gateway stamps on a manifest is never what pushes it over.

### Patch Changes

- Updated dependencies [8bfd22f]
  - @hypequery/datasets@0.16.0

## 0.7.0

### Minor Changes

- bab2476: Add `createMCPDiscoveryExecutor()`, a read-only tool executor that lists a
  catalog without being able to execute against it, and `_meta` provenance on the
  listed manifest.

  A hosted gateway lists tools for one principal against one activated deployment,
  before and independently of being able to run anything.
  `HypequeryMCPExecutor` cannot serve that: it requires a `DatasetClient` it would
  never call, and refuses to construct when a dataset is tenant-scoped and no
  fixed `tenantId` is configured. Both are right for a local server, where one
  process serves one tenant and every listed tool is runnable; neither holds for a
  gateway, which resolves a tenant per request through the deployment data plane.

  The discovery executor shares the schema compiler and the catalog tools rather
  than introducing a second manifest generator, which is what `CORE-03` exists to
  prevent — the schemas an agent is handed and the validators its query is checked
  against have to come from one catalog. A test pins that: the tools and manifest
  hash it produces are identical to the executor that can run them.

  `list_datasets`, `get_dataset_schema`, and the prompts answer normally.
  `query_dataset` and `query_metric` are advertised with their exact schemas and
  refuse, rather than being hidden: the manifest a client caches should be the one
  it keeps seeing once execution is wired in behind it. The refusal is not
  `MCP_UNKNOWN_TOOL`, which would invite a client to stop asking for good.

  `queryableDatasets` narrows which datasets are offered as a `query_dataset`
  target without removing them from the catalog, so a dataset a caller may not
  query directly still contributes its metrics and its joins. `query_metric` and
  `list_datasets` are unaffected. It threads through `buildCanonicalSemanticQuerySchemas`
  in `@hypequery/datasets` rather than being applied afterwards, so the manifest
  hash stays derived from one place.

  `meta` attaches `activationRevision`, `deploymentIdentity`, and `toolMode` to
  `listTools` under the `com.hypequery/` namespace the MCP spec requires of
  implementation-defined `_meta`, so a client can cache a manifest and tell when
  it went stale. Keys with no value are omitted rather than emitted empty.

### Patch Changes

- Updated dependencies [f639bd4]
- Updated dependencies [b0911ce]
- Updated dependencies [f72bba8]
  - @hypequery/datasets@0.15.0

## 0.6.0

### Minor Changes

- 737c6ee: Add output schemas, structured content with compact text fallback, tool titles
  and read-only annotations, query result metadata, and stable structured errors.
  Backend failure details and SQL remain redacted from agent-facing responses by
  default.
- c414fac: Add a public transport-neutral MCP executor and protocol server with injected
  transport support. Isolate stdio behind an explicit adapter while preserving
  the existing server, startup APIs, tool names, prompts, and behavior.
- 6c065c5: Bound MCP dataset and metric queries with effective default and maximum row,
  offset, and collection limits. Add configurable server query ceilings and use
  the package version in MCP server metadata.
- 916eef3: Propagate semantic query cancellation through the datasets client and ClickHouse
  semantic backend, and enforce MCP query deadlines and serialized-response byte
  ceilings with stable budget error classifications.
- 969bea6: Add bounded agent-oriented descriptions, examples, synonyms, formats, units, currency, timezone, freshness, ownership, sensitivity, and query defaults across dataset catalogs and deployment contracts.
- 3a28cf0: Make MCP dataset introspection agent-safe by default and expose physical catalog diagnostics only through a separately authorized debug API.
- d347f89: Add a canonical catalog-derived semantic query schema compiler with shared Zod
  validators, JSON Schemas, exact field and operator constraints, bounded closed
  objects, and deterministic manifest hashing. Migrate Serve and MCP query schemas
  to the shared compiler.

### Patch Changes

- 701229c: Resolve the package version at build time instead of reading `package.json` at
  import time.

  Importing `@hypequery/mcp` read its own manifest off `import.meta.url` as a side
  effect of module evaluation. A bundler rewrites that URL, so the `URL` handed to
  `fs` came from another realm and Node rejected it with `ERR_INVALID_ARG_TYPE` —
  which made the package impossible to import from a bundled server build at all.
  A Next.js route importing it failed while collecting page data.

  `MCP_PACKAGE_VERSION` is unchanged and still cannot drift from the manifest: it
  is generated before every build, asserted against `package.json` in tests, and
  regenerated by `prepack` so the published artifact reports the version it was
  published under. A release builds before Changesets rewrites `package.json`, so
  without that hook the tarball would have carried the previous version's string.
  Importing the package now touches no filesystem.

- Updated dependencies [9289c14]
- Updated dependencies [a061a60]
- Updated dependencies [3689e0f]
- Updated dependencies [be0a850]
- Updated dependencies [3a28cf0]
- Updated dependencies [916eef3]
- Updated dependencies [969bea6]
- Updated dependencies [3a28cf0]
- Updated dependencies [d347f89]
  - @hypequery/datasets@0.14.0

## 0.5.5

### Patch Changes

- e370da0: Refresh every npm package page with a concise README and complete HypeQuery homepage and repository metadata.
- Updated dependencies [e370da0]
  - @hypequery/datasets@0.13.3

## 0.5.4

### Patch Changes

- Updated dependencies [05ebed8]
  - @hypequery/datasets@0.13.0

## 0.5.3

### Patch Changes

- Updated dependencies [28e998f]
  - @hypequery/datasets@0.12.0

## 0.5.2

### Patch Changes

- Updated dependencies [a84beb8]
  - @hypequery/datasets@0.11.0

## 0.5.1

### Patch Changes

- Updated dependencies [379998a]
  - @hypequery/datasets@0.10.0

## 0.5.0

### Minor Changes

- b6b5111: Relationship-aware semantics: to-one relationships are now queryable end to end, and every metadata surface advertises them.

  **Querying (`@hypequery/datasets`, `@hypequery/clickhouse`):** dataset and metric queries can select, filter, and order by to-one related fields one hop deep (`dimensions: ['customer.country']`). Traversal executes as a ClickHouse `LEFT ANY JOIN` (new `leftAnyJoin` query-builder method), so base rows survive, duplicate target join keys can never fan out aggregates, and production matches the in-memory backend's first-match semantics. When runtime tenancy is active, joined targets with a `tenantKey` are scoped inside the join condition. `hasMany` remains metadata-only, and result row types include qualified fields (`row['customer.country']` is typed).

  **Metadata:** the catalog and semantic contract expose `queryable` and `fields` per relationship (replacing `execution: 'metadata_only'`; `SEMANTIC_CONTRACT_VERSION` is now 2). Generated agent tools, Serve's Zod/OpenAPI input schemas, and MCP `get_dataset_schema` all advertise the same qualified field names the validators accept — including for config-shaped datasets in MCP. Serve no longer advertises dimensions as filterable when a dataset explicitly declares `filters: {}`.

  **Validation:** `dataset()` now rejects relationship names that match the dataset's source table (the join alias would shadow the base table) or contain dots — both configurations previously failed confusingly at query time.

  **Deprecations (no removals, no behavior changes):** the plan/backend execution path is frozen in favor of `createDatasetClient({ queryBuilder })`. `createBackend`, the `backend` client option, `createInMemoryBackend`, and the `PlanNode`/`SemanticBackend` protocol exports are `@deprecated` and receive bug fixes only.

### Patch Changes

- Updated dependencies [b6b5111]
  - @hypequery/datasets@0.9.0

## 0.4.5

### Patch Changes

- Updated dependencies [53f6149]
  - @hypequery/datasets@0.8.0

## 0.4.4

### Patch Changes

- Updated dependencies [4fed0a7]
  - @hypequery/datasets@0.7.0

## 0.4.3

### Patch Changes

- Updated dependencies [98ad4b6]
  - @hypequery/datasets@0.6.0

## 0.4.2

### Patch Changes

- Updated dependencies [d7259f0]
  - @hypequery/datasets@0.5.0

## 0.4.1

### Patch Changes

- Updated dependencies [12ee5e6]
  - @hypequery/datasets@0.4.0

## 0.4.0

### Minor Changes

- 236ce16: Add catalog-backed semantic tool generation and harden SQL exposure across MCP and generated tools.

  `@hypequery/datasets`:

  - Add `generateDatasetTools` with `catalog`, `per-dataset`, and `per-metric` modes, plus `toOpenAITools`, `toAISDKTools`, and `toMcpTools` adapters. Generated tools validate agent inputs against catalog metadata and redact SQL from results by default.
  - Expand the dataset catalog with default filter operators, filter value types, supported time grains, tenant requirement, orderable fields, max result limit, and measure filter counts.
  - Export `SEMANTIC_FILTER_OPERATORS` and `SUPPORTED_TIME_GRAINS` and use the shared operator list across packages.

  `@hypequery/serve`:

  - Build semantic input schemas and endpoint descriptions from catalog metadata, including supported grains, filters, relationships, and tenant scoping.

  `@hypequery/mcp`:

  - Distinguish measures from named metrics in dataset listing and introspection (`metricCount` no longer falls back to the measure count).
  - Add an `includeSql` server option (default `false`) so `get_dataset_schema`, `query_dataset`, and `query_metric` no longer expose generated SQL to agents unless explicitly enabled for trusted debugging.

### Patch Changes

- Updated dependencies [236ce16]
  - @hypequery/datasets@0.3.0

## 0.3.0

### Minor Changes

- e6734be: Add dataset catalog metadata for measures, filters, relationships, limits, and attached named metrics. Update MCP dataset introspection and dataset querying metadata to distinguish measures from named metrics.

  Breaking MCP change: `query_dataset` now accepts `measures` only. The previous `metrics` argument for dataset queries has been removed so named metrics remain reserved for `query_metric`.

### Patch Changes

- Updated dependencies [e6734be]
  - @hypequery/datasets@0.2.1

## 0.2.0

### Minor Changes

- 75349dd: Move MCP metric and dataset tools onto the unified `DatasetClient` runtime.

  Query arguments are now validated consistently, tenant-scoped datasets require
  a trusted server-side `tenantId`, and explicit tenant-filter overrides are
  rejected. Metric and dataset responses also expose pagination metadata so MCP
  clients can continue querying while `hasMore` is true.

### Patch Changes

- Updated dependencies [ad42b98]
- Updated dependencies [75349dd]
- Updated dependencies [69b67c0]
- Updated dependencies [2f3c293]
- Updated dependencies [278924e]
  - @hypequery/datasets@0.2.0
