# Runtime tenant authority

A dataset's tenant key (`tenantKey`) is the row filter. A role or endpoint
scope does not prove which tenant a caller may query. The gateway (`apps/web`)
resolves the tenant before handing a request to the executor
(`apps/executor`), which applies the dataset's predicate. A dataset request's
body, query string and MCP tool arguments never set the tenant. The app's
screens call a tenant a customer.

Every runtime credential belongs to one project. The URL names the project
(`/api/gateway/{project}/…` on the app's origin, or
`{project}.{customer domain}`), and a credential issued for another project
does not authenticate there. Customer JWTs need care on this point: they are
tied to a project only by its issuer configuration (see the cautions below).

What each kind of caller can resolve:

| Caller | Tenant |
| --- | --- |
| API key, bound tenants | Exactly one of its 1 to 32 tenants |
| API key, trusted backend | The one tenant its request names, or none |
| End-user token (minted, customer JWT, managed signing key, tenant sign-in) | Exactly the one tenant the token or its grant names |
| MCP OAuth connection | One of the tenants it was approved for, or none when approved for internal data only |
| Member's browser session on the REST gateway | None, or one tenant named by a member who can manage API keys |
| Member in the app's chat and dashboards, or through the member connector | None, or every tenant for a member whose role has `data:all-customers` |

"None" reaches only datasets without a tenant key. A tenant-required dataset
queried with no tenant is refused by the executor (failure category
`tenant-required`) and no query runs. Only the last row can read more than one
tenant in a request. See "Reads across every customer" below.

## API keys

An API key (`hqgw_`) has one of two explicit tenant policies:

- **Bound tenants:** the key has 1 to 32 permitted tenant IDs. A key with one
  ID uses it automatically when there is no header. A key with several IDs
  must send `x-hypequery-tenant-id`, and the gateway verifies membership on
  every request. A mismatched or missing selection is refused before execution
  (on REST, `403 HQ_CLOUD_GATEWAY_TENANT_FORBIDDEN`).
- **Trusted backend:** a server owned by the customer may assert any tenant in
  `x-hypequery-tenant-id`. The customer backend must authenticate its own end
  user and establish that user's tenant before it makes the request. With no
  header the request runs with no tenant.

The policy is a required choice when a key is created. The app has no
operation that changes a key's stored policy. To change it, revoke the key and
create another.

A key may name a customer the project never registered: only end-user tokens
need a registered one. Once a customer is in the registry described below,
disabling or removing it closes it to keys as well. A key bound to it, or a
trusted backend naming it, is refused on its next request with the same `403`
as a tenant the key may not select, and the project's Logs record
`HQ_CLOUD_ACCESS_TENANT_DISABLED`
(`apps/web/src/lib/embed-access/disabled-tenant.ts`).

## Members of the organisation

The gateway accepts a member's browser session only on the app's own origin,
for a same-origin browser request, on a project the member can reach. On the
customer domain the cookie is removed before a dataset, MCP or embed request
is handled, so a session is never an identity there.

Organisation membership alone gives a session no tenant. Two role capabilities
(`apps/web/src/lib/organizations/capabilities.ts`) add to that:

- **`credentials:manage`** (Owner and Admin). On the REST gateway
  (`sessionCaller` in `apps/web/src/lib/gateway/rest-callers.ts`) such a
  member may send `x-hypequery-tenant-id` to test a dataset as one customer.
  Any well-formed tenant ID is accepted, because these members could create a
  trusted-backend key anyway. The header from any other member is refused
  (`403 HQ_CLOUD_GATEWAY_TENANT_FORBIDDEN`). Without the header the session
  runs with no tenant.
- **`data:all-customers`**. See "Reads across every customer" below.

On a project's MCP endpoint a session's tenant header is not read. The session
has no tenant there, so it cannot list or query tenant-required datasets.

## End-user tokens

**Minted tokens (decision 0015).** A customer's backend uses an API key to
mint a short-lived end-user token: `POST /embed/tokens` on the customer
domain, or `POST /api/gateway/{project}/embed/tokens` on the app's origin.
The token (`hqemb_`) is signed by the instance with the keys in
`EMBED_TOKEN_SIGNING_KEYS`. It names one subject, one tenant, one permission
set and optional constraints, for one project, for at most 15 minutes. Only
API keys can mint. MCP OAuth connections cannot.

At minting:

- the key's own policy must allow the tenant. A bound key with one tenant may
  omit `tenantId`. A trusted backend must name it;
- the permission set must exist in the project;
- the tenant must be an enabled customer of the project. By default
  (`tenantRegistration` is `automatic`) a tenant the key may serve is
  registered the first time it is used, up to 10,000 such tenants per project.
  When the project is set to `listed`, the tenant must already be registered:
  in Settings › Customers, or with `POST /embed/tenants` from the customer's
  backend (a bound key can register only its own tenants). A disabled or
  removed customer is refused in both modes.

On each request the gateway:

- verifies the signature, type, issuer, audience (this project) and expiry,
  and refuses a token older than 15 minutes whatever expiry it claims;
- reads the minting key's live row, so revoking the key or letting it expire
  stops its tokens on the next request;
- requires the token's tenant to be one that key's policy allows, and an
  enabled customer under the same registration rule as at minting. A tenant
  header may only repeat the token's tenant;
- reads the permission set live and answers a dataset outside it exactly as
  an unpublished one;
- forwards the permission set (as a `hypequery-field-visibility` record) and
  the constraints to the executor beside the caller's query, never inside it.

Constraints are at most eight filters the minter enforces on every query.
Each is `{ filter, operator, value }`, where `filter` is one of the dataset's
declared filters, `operator` is `eq` or `in`, and an `in` list has at most 100
values. A filter may be constrained once.

The executor's data plane (`@hypequery/deployment`) then enforces both: a
hidden field, or a `relationship.field` whose join key or target is hidden, is
refused exactly like an unknown one; each constraint is ANDed onto the query
as a comparison on a declared filter; and a dataset that can't enforce a
constraint is refused as forbidden (`HQ_SEMANTIC_CONSTRAINT_UNENFORCEABLE`)
instead of skipping it.

End-user tokens run as `embed:<credential>:<subject>` with the key's roles and
scopes, narrowed to the permission set's datasets and fields. They are refused
on draft routes. A project's MCP endpoint accepts them as an end user: the
tenant and permission set come from the token, never from a header, and no
`mcp:invoke` scope is needed (`apps/web/src/lib/mcp/authorization.ts`).

**Customer JWTs.** Instead of minting, a project can trust its own identity
provider (Auth0, Clerk, Cognito, …). An Owner or Admin configures one issuer
per project: issuer, audience, an https JWKS URL, the claims that carry the
subject, tenant and optionally the permission set and constraints, a default
permission set if no claim names one, and what its tokens act under. That is
either one of the project's API keys, or a credential the app creates and
owns for the issuer, which cannot be presented as a bearer token and is
revoked when the issuer is removed. A bearer that is a JWT is then:

- verified against that key set with an allowed asymmetric algorithm (never
  HS*), the exact issuer and audience, a required `exp`, and a lifetime no
  longer than configured (one hour by default);
- mapped through the configured claims; a malformed tenant, set name or
  constraints claim refuses the token rather than widening it;
- resolved exactly like a minted token: the credential's live state, the
  customer registry and the permission set all apply on every request.

The key set is fetched only over https on port 443 from a host that resolves
solely to public addresses, pinned to the address checked, without redirects,
with a 64 KB cap and an absolute three-second deadline including name
resolution. A key set that contains private or symmetric keys is refused. It
is cached for ten minutes and refetched at most every 30 seconds for an
unknown key, so provider rotation works. If the provider is unreachable, the
last good keys keep working for up to 24 hours, with 30 seconds between
retries. Saving an issuer fetches its key set once to confirm it, and needs
the right to manage API keys (`credentials:manage`), because the issuer acts
with a credential's access. The app reports when that credential has expired
or been revoked, which stops every token.

Two cautions when mapping claims:

- Map the tenant and permission set only from claims the end user can't edit
  (for example Auth0 `app_metadata`, never `user_metadata`); otherwise an end
  user could choose their own tenant or any permission set in the project.
  Registered claims (`iss`, `aud`, `exp`, `nbf`, `iat`, `jti`) can't be mapped.
- Customer JWTs are bound to a project only by its issuer and audience. Give
  each project its own audience, or one project will accept another's tokens.

**Managed signing keys (decision 0019).** The app can generate an Ed25519 key
pair for a project. It stores only the public key and shows the private key
once. The customer's backend signs its own tokens with it: audience
`hypequery-agent:{project}`, claims `sub`, `tenant`, `permission_set` and
optional `constraints`, and a lifetime of at most 15 minutes. Each key acts
under a credential the app owns, and its tokens are resolved exactly like a
minted token. A token naming a revoked key is refused on the next request.

**Tenant sign-in (`hqmcu_`).** When a project has an OpenID Connect sign-in
configured, an end user can connect an MCP client by signing in through the
customer's own provider. The provider's ID token is read with the project's
JWT issuer claim mapping, and the resulting grant holds the subject, tenant,
permission set and constraints. Access tokens last ten minutes and are
accepted only on the `/mcp` endpoint they were issued for. On each request
the grant's credential, tenant and permission set are checked live as for a
customer JWT, and no header can choose another tenant. A customer found
disabled or removed ends its grants, and re-enabling it does not restore
them.

The customer domain reserves `/mcp`, everything under `/embed` and `/oauth`,
`/.well-known/jwks.json`, the OAuth metadata paths under `/.well-known`, and
`/sdk/v2/embed.js` (`apps/web/src/lib/customer-gateway/router.ts`). A dataset
published at one of those paths stays reachable at
`/api/gateway/{project}/execute/{path}`.

## Reads across every customer

A member whose role has `data:all-customers` can read a tenant-required
dataset across every customer from inside the app (decision 0022). Every
built-in role (Owner, Admin, Developer, Analyst) currently has this
capability, and the app has no setting that narrows it. Treat every member of
the organisation as able to read every customer's rows.

- It exists only for members, in two places: the gateway's member path
  (`handleMemberExecuteRequest` in
  `apps/web/src/lib/gateway/execute-handler.ts`), which the app's own chat and
  dashboards call, and the query tools of the member connector (`/mcp` on the
  app's origin). The app's code passes the scope. No header, query string,
  body field or token claim can set it, and a tenant header on these paths is
  ignored.
- On the member path the gateway checks the member's current role on each
  request and refuses one without the capability
  (`403 HQ_CLOUD_GATEWAY_ALL_CUSTOMERS_FORBIDDEN`). The member connector
  offers tenant-required datasets only to a member whose role has it.
- The request crosses to the executor as `customers: "all"` with
  `caller: "member"`. The execution contract refuses that combined with a
  tenant, field visibility or constraints, or from any other caller
  (`HQ_EXEC_CUSTOMERS_INVALID`), and `executionTenant` in
  `apps/executor/src/execution.ts` repeats the check before any query runs.
- The first such read by a member on a project each day is written to the
  organisation's audit log as `data.read_all_customers`
  (`apps/web/src/lib/gateway/all-customers-audit.ts`). The write is best
  effort and never fails the query. The request log marks each of these
  requests as covering all customers.

API keys, end-user tokens, MCP OAuth connections, tenant sign-ins and
everything served on the customer domain have no way to ask for this. For
them, any query of a tenant-required dataset needs one resolved tenant, and a
key bound to several tenants selects exactly one. Revoking a credential takes
effect on the next request because the gateway reads its stored state each
time.

## MCP endpoints

A project's MCP endpoint (`/api/gateway/{project}/mcp`, or `/mcp` on the
customer domain) applies the same policy on every HTTP request. An API key
needs the `mcp:invoke` scope. A bound key with one tenant can list and query
tenant-required datasets for that tenant. A key with several permitted
tenants must send a verified `x-hypequery-tenant-id` selection. A
trusted-backend key may assert a tenant through the same header under its
explicit server responsibility. Tool arguments and chat text cannot change the
execution tenant. A caller with no tenant is not offered tenant-required
datasets.

An interactive OAuth connection gets its tenants from the approval, not from
the user's identity. The Owner or Admin who approves the MCP client chooses up
to 32 customers from the project's enabled customers, or none. A connection
approved with none is for internal data only: it reaches datasets without a
tenant key and is refused if it names a tenant. The app's authorization
server issues a resource-bound opaque token (`hqmcp_`); the gateway
introspects it and requires the live grant before constructing the principal.
Revoking the grant, removing the approver's organisation membership or
changing their role to one that cannot approve MCP clients denies the next MCP
request. The chosen customers must be enabled at approval, and a customer
disabled or removed later is refused on the connection's next request, as for
an API key. There is no trusted-backend OAuth grant.

Related: [`tenant-failure-modes.md`](./tenant-failure-modes.md) lists what a
caller sees when a tenant is refused, and
[`threat-model.md`](./threat-model.md) places these rules among the other
boundaries.
