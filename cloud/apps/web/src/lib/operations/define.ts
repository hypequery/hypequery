import type { z } from "zod";

import type { Entitlement } from "@/lib/entitlements/entitlements";
import { can, type Capability } from "@/lib/organizations/capabilities";
import type { ProvisionedDeploymentTarget } from "@/lib/projects/provisioning";
import type { OperationErrorCode } from "./errors";

/**
 * One app operation, defined once (decision 0019). The `/v1` HTTP
 * routes, the CLI's typed client (through `operations-v1.json`) and the
 * connector's tools are all generated from these definitions, so their
 * schemas, permissions and errors can't drift apart.
 */
export type OperationScope = "organization" | "project";

export type OperationMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

/** The member an operation acts as. Every check uses their live role. */
export type OperationActor = {
  readonly userId: string;
  readonly organizationId: string;
  readonly organizationSlug: string;
  readonly role: string;
  /**
   * A browser session cookie, a session bearer token, an OAuth grant on the
   * connector, or a management token (`hqmt_v1_`). Member changes run
   * as the member for every kind, and the audit log records which.
   */
  readonly via: "cookie" | "bearer" | "oauth" | "management-token";
  /**
   * A management token acting for its user: the token's id, its
   * capability cap (null for the role's own) and the project it is limited
   * to (null for the whole organisation). Absent for every other `via`.
   */
  readonly managementToken?: {
    readonly id: string;
    readonly capabilities: readonly string[] | null;
    readonly projectId: string | null;
  };
  /** The connector grant an OAuth call acts through, for the audit log. Absent for every other `via`. */
  readonly connectorGrant?: { readonly id: string };
};

/**
 * Whether the actor may use a capability now: their live role, narrowed by a
 * management token's cap (decision 0019 §3). Use this, never `can(actor.role)`.
 */
export function actorCan(actor: OperationActor, capability: Capability): boolean {
  if (!can(actor.role, capability)) return false;
  const cap = actor.managementToken?.capabilities;
  return cap == null || cap.includes(capability);
}

export type OperationChannel = {
  readonly surface: "v1" | "connector";
  /** The caller's `User-Agent`, untrusted. */
  readonly userAgent: string | null;
};

export type OperationContext<Scope extends OperationScope> = {
  readonly actor: OperationActor;
  readonly requestId: string;
  /** The app's public origin, for URLs in results (`publicAppOrigin`). */
  readonly origin: string;
  /** The incoming request, for the few operations that act as the member's own session. */
  readonly request?: Request;
  /** Which surface the call arrived on and what sent it, for records that keep their source. */
  readonly channel?: OperationChannel;
} & (Scope extends "project" ? { readonly project: ProvisionedDeploymentTarget } : unknown);

/**
 * What a handler may return for an output: `runOperation` passes the result
 * through `jsonSafe` before parsing it, so a Date may stand for a string, a
 * bigint for a number, and any array or object may be readonly.
 */
export type HandlerResult<T> = string extends T
  ? T | Date
  : number extends T
    ? T | bigint
    : T extends readonly (infer Item)[]
      ? readonly HandlerResult<Item>[]
      : T extends object
        ? { readonly [Key in keyof T]: HandlerResult<T[Key]> }
        : T;

export type OperationDefinition<
  Scope extends OperationScope = OperationScope,
  Input extends z.ZodType = z.ZodType,
  Output extends z.ZodType = z.ZodType,
> = {
  /** `resource.verb`, e.g. `projects.list`; never renamed once released. */
  readonly name: string;
  /** One sentence for docs, `--help` and the connector's tool description. */
  readonly summary: string;
  readonly scope: Scope;
  readonly capability: Capability;
  /**
   * The paid feature this operation is part of, when it is one. The runner
   * refuses an organisation whose plan doesn't include it with
   * `PLAN_FEATURE_REQUIRED`, on every surface.
   */
  readonly entitlement?: Entitlement;
  /**
   * Destructive operations need `confirm: true`. On MCP every operation that
   * isn't a GET carries `destructiveHint`, so Claude asks first.
   */
  readonly destructive: boolean;
  /** Under `/v1`; `{project}` is the project slug for project-scoped operations. */
  readonly http: { readonly method: OperationMethod; readonly path: string };
  readonly input: Input;
  readonly output: Output;
  /**
   * Where it is offered beyond `/v1` and the CLI. `connector: false` keeps it
   * off MCP: operations that return a secret, such as a new key's token, are
   * never given to a model (decision 0019 §3).
   */
  readonly surfaces?: {
    readonly connector?: boolean;
    /**
     * `build`: it opens, reads or changes a draft's model, so the connector
     * offers it under the `build` scope with the draft tools, not under
     * `manage:read` / `manage:write`.
     *
     * `any`: offered whatever scopes the client was granted, because it reads
     * and changes nothing of the member's (`feedback.create`).
     */
    readonly connectorScope?: "build" | "any";
    /** The connector tool's name when it isn't derived from the operation's (`hypequery_feedback`). */
    readonly connectorName?: string;
    /** The connector tool's title when it isn't derived from the operation's name. */
    readonly connectorTitle?: string;
    /**
     * Sets the MCP `openWorldHint`: the operation reaches someone or
     * something outside hypequery and the project's own ClickHouse, such as
     * an email to an address the caller gives.
     */
    readonly openWorld?: boolean;
  };
  /**
   * An organisation operation a project-limited management token may still
   * run: it writes only the caller's own record, and its handler confines it
   * to the token's project (`feedback.create`) or to the token itself
   * (`managementTokens.revoke`). Every other organisation change is refused
   * to such a token.
   */
  readonly allowProjectLimitedTokens?: true;
  /** Errors the handler itself raises; the adapter adds auth, input and project errors. */
  readonly errors: readonly OperationErrorCode[];
  readonly handler: (
    context: OperationContext<Scope>,
    input: z.output<Input>,
  ) => Promise<HandlerResult<z.input<Output>>>;
};

export function defineOperation<
  Scope extends OperationScope,
  Input extends z.ZodType,
  Output extends z.ZodType,
>(
  definition: OperationDefinition<Scope, Input, Output>,
): OperationDefinition<Scope, Input, Output> {
  if (definition.scope === "project" && !definition.http.path.startsWith("/projects/{project}")) {
    throw new Error(`${definition.name}: project operations live under /projects/{project}.`);
  }
  return definition;
}
