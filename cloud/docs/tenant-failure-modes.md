# Tenant failure modes

When the app refuses a request for a customer (a tenant), the caller and the
customer see different things on purpose.

- **The caller** (an end user's browser, an MCP client, your backend) gets a
  deliberately uniform refusal. An expired token, a disabled customer, a
  customer this project never registered and a tenant key that only exists in
  another organisation all get the same status, code and message. This stops
  a caller from mapping which customers, keys or projects exist.
- **The customer** (your organisation's members, in the app) sees the specific
  reason. Each refusal is recorded in the project's request history with a
  stable code, and the Logs page explains it: what went wrong, how to fix it,
  and what the caller saw.

## Where to look in the app

- **Logs › Filter by refusal reason.** "Any refusal" lists every request
  refused before it reached a dataset (operation `access`). Each reason below
  has its own entry. `?reason=<code>` works in the URL.
- **Logs › request detail.** A refused request shows the reason, the fix, the
  caller's response and the code.
- **Logs › tenant view** (`?tenant=`). Errors are grouped by failure code, so a
  customer's refusals appear with their reasons.
- **Settings › Customer access › Prove.** This checks a sample token before
  go-live, using the same vocabulary.

## When a refusal is recorded

A refusal is recorded only when the request proves which project it belongs
to:

- a gateway key (`hqgw_`) or MCP OAuth grant that authenticated;
- a customer JWT whose signature verified against this project's JWKS;
- a hypequery-minted token (`hqemb_`) signed for this project;
- a tenant sign-in token (`hqmcu_`) whose grant was found.

A garbage token, a bad signature, a token signed for another project, or a
project with no identity provider configured is refused but **not recorded**.
Nothing in the request ties it to a project, and recording it would let
anyone write into any customer's history. If your app sees 401s that never
appear in Logs, the token isn't signed by the keys this project trusts.

Recording is best effort. It is capped at 120 refusals per project per
minute per app instance, so a replayed expired token can't flood your
history. The caller's response is the same whether or not a row was written.
No request ID header is added to a refusal, which keeps refusals identical
whether or not they were recorded. Rows follow request-log retention (seven
days by default). The end user appears as their pseudonym, never their subject.

## What the caller sees

| Group | REST and embedded chat | MCP |
| --- | --- | --- |
| Token refused | `401 HQ_CLOUD_GATEWAY_UNAUTHENTICATED` "The end-user token is invalid or expired.", `WWW-Authenticate: Bearer` | `401`, JSON-RPC `-32600` "The gateway credential is invalid or expired.", `invalid_token` challenge |
| Tenant refused | `403 HQ_CLOUD_GATEWAY_TENANT_FORBIDDEN`. Message for end-user tokens: "This end user's tenant or permission set is not available." Message for keys: "This credential cannot select that tenant." | `403`, JSON-RPC `-32600` "This credential cannot select that tenant." |
| Malformed tenant header (keys) | `400 HQ_CLOUD_GATEWAY_TENANT_INVALID` | `403`, as tenant refused |
| Limits | `429` with the code below and `Retry-After` | tool error `rate-limited` with the same code |

## Reasons

### Token refused: caller sees 401

| Code | Cause | Fix |
| --- | --- | --- |
| `HQ_CLOUD_ACCESS_TOKEN_EXPIRED` | The token is signed by your keys, but its `exp` has passed. | Mint or request a fresh token before expiry; refresh on 401. |
| `HQ_CLOUD_ACCESS_TOKEN_NOT_YET_VALID` | `nbf` or `iat` is more than 30 s in the future. This usually means clock skew. | Sync the issuer's clock; don't set `nbf` in the future. |
| `HQ_CLOUD_ACCESS_TOKEN_EXPIRY_MISSING` | There is no `exp` claim. | Configure your provider to set `exp`. |
| `HQ_CLOUD_ACCESS_TOKEN_LIFETIME_TOO_LONG` | `exp − iat` exceeds the configured maximum lifetime (15 min for minted tokens). | Shorten the lifetime, or raise the maximum in Customer access. |
| `HQ_CLOUD_ACCESS_TOKEN_ISSUER_MISMATCH` | `iss` isn't the configured issuer. | Make the issuer match exactly, trailing slash included. |
| `HQ_CLOUD_ACCESS_TOKEN_AUDIENCE_MISMATCH` | `aud` doesn't include the configured audience. | Request the token for that audience, or change it in Customer access. |
| `HQ_CLOUD_ACCESS_TOKEN_SUBJECT_INVALID` | The mapped subject claim is missing, empty or too long. | Send the claim, or change the subject claim mapping. |
| `HQ_CLOUD_ACCESS_TOKEN_TENANT_CLAIM_INVALID` | The mapped tenant claim is missing or not a valid tenant key. | Add the claim in your provider, or change the tenant claim mapping. |
| `HQ_CLOUD_ACCESS_TOKEN_PERMISSION_SET_CLAIM_INVALID` | The permission set claim is malformed, or it is absent and there is no default set. | Send a valid set name, or choose a default set. |
| `HQ_CLOUD_ACCESS_TOKEN_CONSTRAINTS_INVALID` | The constraints claim doesn't parse. The token is refused rather than run unconstrained. | Fix the constraints format ([tenant authority](tenant-authority.md)). |
| `HQ_CLOUD_ACCESS_CREDENTIAL_REVOKED` | The server key the token acts under is revoked, expired or deleted. | Create a new server key in Settings › Keys and use it for minting or Customer access. |

### Tenant refused: caller sees 403 (or 400 for a malformed key header)

| Code | Cause | Fix |
| --- | --- | --- |
| `HQ_CLOUD_ACCESS_TENANT_NOT_REGISTERED` | This project has no customer with this key, and it only accepts registered customers. A tenant sign-in whose customer is gone also lands here. The same reason is recorded whether the key exists nowhere or only in another organisation's project. | Add the customer in Customer access, or allow registration on first use. |
| `HQ_CLOUD_ACCESS_TENANT_DISABLED` | The customer is disabled or was removed. Its users, API keys and MCP connections are all refused, and its tenant sign-in grants are revoked for good. | Enable the customer if it should have access. Users sign in again. |
| `HQ_CLOUD_ACCESS_TENANT_LIMIT_REACHED` | The customer isn't registered, and the project already holds the maximum number of first-use customers (10,000). | Register the customer explicitly, or remove stale customers. |
| `HQ_CLOUD_ACCESS_PERMISSION_SET_MISSING` | The permission set the token names, or was minted with, no longer exists in this project. | Recreate the set, or send an existing name. |
| `HQ_CLOUD_ACCESS_TENANT_HEADER_MISMATCH` | `x-hypequery-tenant-id` names a different tenant than the token. | Drop the header, or repeat the token's tenant. |
| `HQ_CLOUD_ACCESS_TENANT_ID_INVALID` | The tenant key is malformed: not 1–128 of `A-Z a-z 0-9 . _ : -`. For keys the caller sees `400 HQ_CLOUD_GATEWAY_TENANT_INVALID`. | Send the key exactly as registered. |
| `HQ_CLOUD_ACCESS_TENANT_NOT_ALLOWED` | The key, or the key a token acts under, is bound to other customers. Or an internal-only MCP grant named a tenant. | Use a key bound to this customer, or a trusted-backend key. |
| `HQ_CLOUD_ACCESS_TENANT_REQUIRED` | A key bound to several customers was sent without `x-hypequery-tenant-id`. | Send the header with one of the key's customers. |
| `HQ_CLOUD_ACCESS_TENANT_POLICY_INVALID` | The key's stored customer binding is empty or malformed. | Revoke the key and create a new one. |

### Limits: caller sees 429 with this code

These codes are also recorded as the request's failure code, so Logs can
filter by them.

| Code | Cause | Fix |
| --- | --- | --- |
| `HQ_CLOUD_GATEWAY_RATE_LIMITED` | Too many requests for the key or project in a short window. | Back off until `Retry-After`. |
| `HQ_CLOUD_USER_RATE_LIMITED` | One signed-in user's MCP call rate was exceeded. | Back off until `Retry-After`. |
| `HQ_CLOUD_USER_DAILY_QUOTA_EXCEEDED` | One signed-in user reached today's allowance. | Wait for 00:00 UTC, or raise the allowance. |
| `HQ_CLOUD_TENANT_RATE_LIMITED` | The customer's per-minute rate was exceeded. | Back off, or raise the customer's rate in Customer access. |
| `HQ_CLOUD_TENANT_DAILY_QUOTA_EXCEEDED` | The customer reached today's quota. | Wait for 00:00 UTC, or raise the quota. |

### Plan: caller sees 402 with this code

| Code | Cause | Fix |
| --- | --- | --- |
| `HQ_CLOUD_PLAN_EXECUTIONS_EXHAUSTED` | Only where plans are sold: the organisation used its plan's executions. MCP: a tool error with this code as `reason`, not retryable. | Upgrade the plan; a paid plan's also renews on the 1st (UTC). See [usage metering](./usage-metering.md#plan-allowances). |

### After admission

A request that passed access and then failed is already a normal request-log
row, with the executor's code as its failure code. For example,
`HQ_SEMANTIC_CONSTRAINT_UNENFORCEABLE` means a constraint names a filter the
dataset can't enforce. A dataset outside the end user's permission set is
answered `404 HQ_CLOUD_GATEWAY_NOT_FOUND`, exactly like an unpublished path,
and is logged as a dataset request.

## Not recorded

- `HQ_CLOUD_EMBED_NOT_CONFIGURED` (503): this app deployment has no embed
  signing keys. It is an operator problem, the caller is told directly, and
  no project can be attributed.
- Origin refusals (`HQ_CLOUD_EMBED_ORIGIN_NOT_ALLOWED`): the browser origin
  isn't listed in Customer access. The caller is told directly.
- Unattributable tokens, as described above.

## Why it works this way

- **Causes are shown only to the owning organisation.** Callers get no code
  that tells them why.
- **No request ID on refusals.** Adding one only to recorded refusals would
  tell a caller which of its tokens were genuine.
- **The cap on recorded refusals is per instance**, so a replayed expired token
  costs at most 120 rows a minute.
- **The actor is the key.** An end user's refusal names the key the token acts
  under, with the end user's pseudonym when the token named a valid subject.
- **Anyone who can see Logs sees refusals** (`workspace:view`). They carry no
  query body.

## Implementation

- Reasons, copy and docs URLs: `apps/web/src/lib/request-logs/access-refusals.ts`.
- Recording: `apps/web/src/lib/request-logs/access-refusal-recorder.ts`, called
  from the REST gateway (`lib/gateway/execute-handler.ts`), `/mcp`
  (`lib/mcp/route-handler.ts`), embedded chat (`lib/embed-chat/handler.ts`)
  and embedded analyses (`lib/analyses/handler.ts`).
- Causes: `verifyCustomerJwtWithReason`, `verifyEmbedTokenWithReason`,
  `resolveEmbedPrincipal` and `diagnoseEmbedGrantMiss`. Every diagnostic read
  is scoped to the token's own project and runs only on the refusal path.
