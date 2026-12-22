import type { ProtocolDeploymentReleaseTarget } from "@hypequery/protocol";
import type { JWTVerifyGetKey } from "jose";
import type { ActiveDeploymentContract } from "@/lib/control-plane/active-contract";
import type { EmbedSigningKeys } from "@/lib/config/embed-signing-keys";
import type { EmbedJwtIssuer } from "@/lib/embed-jwt/store";
import { verifyCustomerJwt } from "@/lib/embed-jwt/verify";
import { embedTenantSchema, signEmbedToken } from "@/lib/embed-tokens/token";
import type { AuthenticatedGatewayCredential } from "@/lib/gateway-credentials/store";
import { resolveCredentialTenant } from "@/lib/gateway-credentials/tenant-authority";
import type { EmbedStoredPermissionDatasets } from "@/lib/embed-access/types";
import type { CustomerAccessMode } from "./access-mode";
import { diagnoseCustomerJwt } from "./jwt-diagnosis";
import {
  describeProveFailure,
  failureFromGatewayResponse,
  type ProveFailure,
} from "./prove-failures";
import { provingQuery } from "./prove-query";

/** Prove it's test token lives five minutes, and is never returned to the browser. */
export const PROVE_TOKEN_TTL_SECONDS = 5 * 60;
/** The end user the test token names; it is the member checking, not a customer's user. */
export const PROVE_SUBJECT = "hypequery-prove-it";

export interface ProveInput {
  /** The customer to query as; read from the sample token instead when one is sent. */
  readonly tenantId: string | null;
  /** A browser origin to call from, or null for a server call (no Origin). */
  readonly origin: string | null;
  /** The permission set for the test token; otherwise the issuer's default, then All datasets. */
  readonly permissionSetId: string | null;
  /** A JWT from the member's app (JWT mode): it is sent instead of a minted token. */
  readonly sampleToken: string | null;
}

/**
 * The member running the proof, however they reached the app: a browser
 * session, a management token or a connector grant. The no-customer step
 * runs as them on the data path, with their live access.
 */
export interface ProveMember {
  readonly userId: string;
}

export interface ProveContext {
  readonly member: ProveMember;
  /** The app origin the member reached; the no-customer call is addressed to it. */
  readonly cloudOrigin: string;
  readonly projectId: string;
  readonly endpointSlug: string;
  readonly customerOrigin: string;
  readonly target: ProtocolDeploymentReleaseTarget;
}

/** Everything Prove it reads or calls, so each step can be tested on its own. */
export interface ProveDependencies {
  readonly readAccess: (projectId: string) => Promise<{
    readonly mode: CustomerAccessMode | null;
    readonly credential: { readonly id: string } | null;
  }>;
  readonly readTenantRegistration: (projectId: string) => Promise<"automatic" | "listed">;
  readonly readIssuer: (projectId: string) => Promise<EmbedJwtIssuer | null>;
  readonly readContract: (
    target: ProtocolDeploymentReleaseTarget,
  ) => Promise<ActiveDeploymentContract | undefined>;
  readonly listPermissionSets: (projectId: string) => Promise<
    readonly {
      readonly id: string;
      readonly name: string;
      readonly datasets: EmbedStoredPermissionDatasets;
    }[]
  >;
  readonly findTenant: (
    projectId: string,
    tenantKey: string,
  ) => Promise<{ readonly enabled: boolean } | null>;
  readonly readCredential: (
    credentialId: string,
    target: ProtocolDeploymentReleaseTarget,
  ) => Promise<AuthenticatedGatewayCredential | null>;
  readonly checkJwks: (uri: string) => Promise<unknown>;
  readonly keysFor: (uri: string) => JWTVerifyGetKey;
  readonly signingKeys: () => EmbedSigningKeys | null;
  /** The customer origin's gateway, as a browser or server reaches it. */
  readonly customerGateway: (request: Request, path: readonly string[]) => Promise<Response>;
  /** The app data path as the member, with the given contract and never a tenant. */
  readonly memberGateway: (
    member: ProveMember,
    request: Request,
    path: readonly string[],
    target: ProtocolDeploymentReleaseTarget,
    snapshot: ActiveDeploymentContract,
  ) => Promise<Response>;
  readonly now?: () => Date;
}

export type ProveResult =
  | {
      readonly ok: true;
      readonly dataset: string;
      readonly tenantId: string;
      /** The filter each row passed: `column = tenant`, when the contract names the column. */
      readonly tenantFilter: string;
      readonly rowCount: number;
      readonly origin: string | null;
      /** A minted five-minute token, or the member's own JWT. */
      readonly via: "minted" | "your-token";
      /** The customer was new and registered on first use by this check. */
      readonly registered: boolean;
      /** The call naming no customer, and why it was refused. */
      readonly noTenant: { readonly status: number; readonly message: string };
    }
  | { readonly ok: false; readonly failure: ProveFailure; readonly message: string };

const fail = (failure: ProveFailure): ProveResult => ({
  ok: false,
  failure,
  message: describeProveFailure(failure),
});

async function readJson(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return null;
  }
}

/**
 * Customer access step 4: proves the project serves one
 * customer's rows to that customer's users, and nothing to a call naming no
 * customer, through the real gateway rather than a simulation.
 *
 * Each precondition a member can get wrong is checked first and named.
 *Then a test token for the chosen customer, signed for five minutes
 * under the credential the mode uses (the issuer's for JWTs, the step's server
 * key otherwise), or the member's own JWT, queries one customer-scoped dataset
 * on the customer origin. The token never leaves the server.
 */
export async function proveCustomerAccess(
  input: ProveInput,
  context: ProveContext,
  deps: ProveDependencies,
): Promise<ProveResult> {
  const now = deps.now?.() ?? new Date();
  const access = await deps.readAccess(context.projectId);
  if (access.mode === null) return fail({ code: "access-not-chosen" });
  if (access.mode === "internal") return fail({ code: "internal-only" });

  const active = await deps.readContract(context.target);
  if (!active) return fail({ code: "no-release" });

  let issuer: EmbedJwtIssuer | null = null;
  let credentialId: string;
  if (access.mode === "jwt") {
    issuer = await deps.readIssuer(context.projectId);
    if (!issuer) return fail({ code: "issuer-missing" });
    try {
      await deps.checkJwks(issuer.jwksUri);
    } catch {
      return fail({ code: "jwks-unreachable", jwksUri: issuer.jwksUri });
    }
    credentialId = issuer.credentialId;
  } else {
    if (!access.credential) return fail({ code: "server-key-missing" });
    credentialId = access.credential.id;
  }
  const sampleToken = access.mode === "jwt" ? input.sampleToken : null;

  let tenantId: string;
  let tokenPermissionSetName: string | null = null;
  if (sampleToken !== null && issuer) {
    const diagnosis = diagnoseCustomerJwt(sampleToken, issuer, now);
    if (!diagnosis.ok) return fail(diagnosis.failure);
    const claims = await verifyCustomerJwt(sampleToken, issuer, deps.keysFor(issuer.jwksUri), now);
    if (!claims) return fail({ code: "signature-invalid" });
    tenantId = claims.tenantId;
    tokenPermissionSetName = claims.permissionSetName;
  } else {
    const parsed = embedTenantSchema.safeParse(input.tenantId ?? "");
    if (!parsed.success) return fail({ code: "tenant-invalid", tenantId: input.tenantId ?? "" });
    tenantId = parsed.data;
  }

  const sets = await deps.listPermissionSets(context.projectId);
  // A pasted token carries its own access: the gateway uses the set it names,
  // else the issuer's default, so the member's choice only shapes minted tokens.
  const preferred =
    (sampleToken === null ? input.permissionSetId : null) ?? issuer?.defaultPermissionSetId ?? null;
  let permissionSet;
  if (tokenPermissionSetName !== null) {
    permissionSet = sets.find((set) => set.name === tokenPermissionSetName);
    if (!permissionSet) {
      return fail({ code: "permission-set-unknown", name: tokenPermissionSetName });
    }
  } else if (preferred !== null) {
    permissionSet = sets.find((set) => set.id === preferred);
  } else {
    permissionSet = sets.find((set) => set.datasets === "*") ?? sets[0];
  }
  if (!permissionSet) return fail({ code: "permission-set-missing" });

  const proving = provingQuery(active.deployment, permissionSet.datasets);
  if (!proving.ok) {
    return proving.reason === "no-scoped-dataset"
      ? fail({ code: "no-scoped-dataset" })
      : fail({ code: "dataset-not-in-permission-set", dataset: proving.dataset });
  }
  const { query } = proving;

  const credential = await deps.readCredential(credentialId, context.target);
  if (!credential) return fail({ code: "server-key-revoked" });
  if (!resolveCredentialTenant(credential.tenantAuthority, tenantId).ok) {
    return fail({ code: "tenant-not-allowed-by-key", tenantId });
  }

  const tenant = await deps.findTenant(context.projectId, tenantId);
  if (tenant && !tenant.enabled) return fail({ code: "tenant-disabled", tenantId });
  if (!tenant && (await deps.readTenantRegistration(context.projectId)) === "listed") {
    return fail({ code: "tenant-not-registered", tenantId });
  }

  let token: string;
  if (sampleToken !== null) {
    token = sampleToken;
  } else {
    const keys = deps.signingKeys();
    if (!keys) return fail({ code: "signing-not-configured" });
    ({ token } = await signEmbedToken(
      {
        credentialId,
        target: context.target,
        subject: PROVE_SUBJECT,
        tenantId,
        permissionSetId: permissionSet.id,
        constraints: [],
      },
      keys,
      { now, ttlSeconds: PROVE_TOKEN_TTL_SECONDS },
    ));
  }

  const path = query.path.split("/").filter(Boolean);
  const headers = new Headers({
    host: new URL(context.customerOrigin).host,
    authorization: `Bearer ${token}`,
    "content-type": "application/json",
  });
  if (input.origin !== null) headers.set("origin", input.origin);
  const response = await deps.customerGateway(
    new Request(`${context.customerOrigin}${query.path}`, {
      method: "POST",
      headers,
      body: JSON.stringify(query.body),
    }),
    path,
  );
  const body = await readJson(response);
  if (!response.ok) {
    return fail(
      failureFromGatewayResponse(response.status, body, {
        origin: input.origin,
        tenantId,
        dataset: query.dataset,
      }),
    );
  }
  const result = body as { data?: unknown; meta?: { rowCount?: unknown } } | null;
  const rowCount =
    typeof result?.meta?.rowCount === "number"
      ? result.meta.rowCount
      : Array.isArray(result?.data)
        ? result.data.length
        : 0;

  // The same query naming no customer, as the member on the app data path:
  // a scoped dataset must refuse it. No credential is replayed; the member is
  // already authenticated, and the data path checks their live access.
  const unscoped = await deps.memberGateway(
    context.member,
    new Request(new URL(query.path, context.cloudOrigin), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(query.body),
    }),
    path,
    context.target,
    active,
  );
  if (unscoped.ok) return fail({ code: "no-tenant-answered", dataset: query.dataset });
  const refusal = (await readJson(unscoped)) as {
    error?: { message?: unknown; details?: { category?: unknown } };
  } | null;
  // Only the data plane's "no tenant" refusal proves the scope. Any other
  // failure (no access to the project, executor down) says nothing about it.
  if (refusal?.error?.details?.category !== "tenant-required") {
    return fail({
      code: "no-tenant-unverified",
      dataset: query.dataset,
      status: unscoped.status,
      message:
        typeof refusal?.error?.message === "string"
          ? refusal.error.message
          : `HTTP ${unscoped.status}`,
    });
  }

  return {
    ok: true,
    dataset: query.dataset,
    tenantId,
    tenantFilter: `${query.tenantColumn ?? "tenant"} = '${tenantId}'`,
    rowCount,
    origin: input.origin,
    via: sampleToken !== null ? "your-token" : "minted",
    registered: tenant === null,
    noTenant: {
      status: unscoped.status,
      message:
        typeof refusal?.error?.message === "string"
          ? refusal.error.message
          : `Refused with HTTP ${unscoped.status}.`,
    },
  };
}
