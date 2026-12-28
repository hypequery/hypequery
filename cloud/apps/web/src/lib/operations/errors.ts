/**
 * Every error a registry operation can return, with what an agent needs to
 * recover (decision 0019 §6). The envelope extends `/v1`'s existing
 * `{ error: { code, message } }`, and categories follow decision 0003.
 *
 * A code never changes meaning once released. Each one has a docs page at
 * `docsUrl`, generated from this catalog through `operations-v1.json`.
 */
export const ERROR_CATEGORIES = [
  "correctable_input",
  "unauthenticated",
  "forbidden",
  "tenant_unavailable",
  "budget_exceeded",
  "cancelled",
  "stale_contract",
  "unavailable",
  "internal",
] as const;
export type ErrorCategory = (typeof ERROR_CATEGORIES)[number];

type ErrorSpec = {
  readonly status: number;
  readonly category: ErrorCategory;
  readonly retryable: boolean;
  /** The next action, in one sentence. */
  readonly hint: string;
};

export const OPERATION_ERRORS = {
  UNAUTHENTICATED: {
    status: 401,
    category: "unauthenticated",
    retryable: false,
    hint: "Sign in to hypequery, or send a valid bearer token.",
  },
  FORBIDDEN: {
    status: 403,
    category: "forbidden",
    retryable: false,
    hint: "Ask an organisation Admin to do this, or to change your role.",
  },
  INVALID_REQUEST_ORIGIN: {
    status: 403,
    category: "forbidden",
    retryable: false,
    hint: "Send the request from the hypequery app, or authenticate with a bearer token instead of a cookie.",
  },
  OPERATION_NOT_FOUND: {
    status: 404,
    category: "correctable_input",
    retryable: false,
    hint: "Check the method and path against operations-v1.json.",
  },
  INVALID_INPUT: {
    status: 400,
    category: "correctable_input",
    retryable: false,
    hint: "Fix the fields listed in `issues`, then retry.",
  },
  PROJECT_NOT_FOUND: {
    status: 404,
    category: "correctable_input",
    retryable: false,
    hint: "List projects (`projects.list`) and use one of their slugs.",
  },
  VERSION_NOT_FOUND: {
    status: 404,
    category: "correctable_input",
    retryable: false,
    hint: "List versions (`releases.list`) and use one of their labels.",
  },
  RELEASE_MOVED: {
    status: 409,
    category: "stale_contract",
    retryable: false,
    hint: "Read the current state again (`releases.status` or `drafts.list`), show the user what changed, then retry with the new values.",
  },
  RELEASE_CHANGE_REFUSED: {
    status: 409,
    category: "correctable_input",
    retryable: false,
    hint: "Read the message: it names the guard that refused the change and how to clear it.",
  },
  DRAFT_NOT_FOUND: {
    status: 404,
    category: "correctable_input",
    retryable: false,
    hint: "List drafts (`drafts.list`) and use one of their ids.",
  },
  DRAFT_NOT_CHECKABLE: {
    status: 409,
    category: "correctable_input",
    retryable: false,
    hint: "Number checks here are for code drafts with a saved release; deploy the draft again from code first.",
  },
  DRAFT_NOT_READY: {
    status: 422,
    category: "correctable_input",
    retryable: false,
    hint: "Fix what the message names in the draft (or the code, for a code draft), then publish again.",
  },
  CONNECTION_NOT_SAVED: {
    status: 404,
    category: "correctable_input",
    retryable: false,
    hint: "Call connections_link and give the user its link to enter the connection in the dashboard (or `connections.save` from the CLI); never ask for the password in chat.",
  },
  CONNECTION_AUTH_FAILED: {
    status: 422,
    category: "correctable_input",
    retryable: false,
    hint: "Call connections_link so the user can correct the ClickHouse user and password in the dashboard (or `connections.save` from the CLI), then run `connections.test`. Never ask for the password in chat.",
  },
  CONNECTION_UNREACHABLE: {
    status: 502,
    category: "unavailable",
    retryable: true,
    hint: "Check the host and port, and that ClickHouse accepts connections from hypequery's egress addresses; then run `connections.test` again.",
  },
  CONNECTION_QUERY_FAILED: {
    status: 422,
    category: "correctable_input",
    retryable: false,
    hint: "ClickHouse refused the check query: grant the user what the message names, then run `connections.test`.",
  },
  CONNECTION_DATABASE_LOCKED: {
    status: 409,
    category: "correctable_input",
    retryable: false,
    hint: "Keep the default database while a release is live; add other databases to `databases` instead.",
  },
  STALE_REVISION: {
    status: 409,
    category: "stale_contract",
    retryable: false,
    hint: "Read it again, then retry with the new expectedRevision.",
  },
  REQUEST_NOT_FOUND: {
    status: 404,
    category: "correctable_input",
    retryable: false,
    hint: "Check the request ID and project: request history goes back seven days unless the organisation set its own period. Search it with `logs.query`.",
  },
  TENANT_NOT_FOUND: {
    status: 404,
    category: "correctable_input",
    retryable: false,
    hint: "List customers (`tenants.list`) and use one of their ids.",
  },
  TENANT_EXISTS: {
    status: 409,
    category: "correctable_input",
    retryable: false,
    hint: "That customer is already registered; update it (`tenants.update`) instead.",
  },
  PERMISSION_SET_NOT_FOUND: {
    status: 404,
    category: "correctable_input",
    retryable: false,
    hint: "List permission sets (`permissionSets.list`) and use one of their ids.",
  },
  PERMISSION_SET_EXISTS: {
    status: 409,
    category: "correctable_input",
    retryable: false,
    hint: "Choose another name, or update the existing set (`permissionSets.update`).",
  },
  GRANT_NOT_FOUND: {
    status: 404,
    category: "correctable_input",
    retryable: false,
    hint: "List connections (`tenantGrants.list`) and use one of their ids.",
  },
  ISSUER_UNREADABLE: {
    status: 422,
    category: "correctable_input",
    retryable: false,
    hint: "Check the URL is public https and serves the provider's JSON (a JWKS `keys` array, or openid-configuration), then save again.",
  },
  ISSUER_REQUIRED: {
    status: 409,
    category: "correctable_input",
    retryable: false,
    hint: "Save the identity provider's JWT settings first (`jwtIssuer.save`).",
  },
  ALREADY_CONFIGURED: {
    status: 409,
    category: "correctable_input",
    retryable: false,
    hint: "Read the current settings, then save again with their expectedRevision to replace them.",
  },
  NOT_CONFIGURED: {
    status: 404,
    category: "correctable_input",
    retryable: false,
    hint: "Nothing is configured yet; save it first.",
  },
  PROJECT_EXISTS: {
    status: 409,
    category: "correctable_input",
    retryable: false,
    hint: "Choose another slug, or use the existing project (`projects.get`).",
  },
  KEY_NOT_FOUND: {
    status: 404,
    category: "correctable_input",
    retryable: false,
    hint: "List keys (`apiKeys.list` or `deployKeys.list`) and use an active key's id.",
  },
  SIGNING_KEY_NOT_FOUND: {
    status: 404,
    category: "correctable_input",
    retryable: false,
    hint: "List signing keys (`signingKeys.list`) and use an active key's id.",
  },
  SIGNING_KEY_LIMIT: {
    status: 409,
    category: "correctable_input",
    retryable: false,
    hint: "Revoke a signing key no longer in use (`signingKeys.revoke`), then create the new one.",
  },
  MANAGEMENT_TOKEN_NOT_FOUND: {
    status: 404,
    category: "correctable_input",
    retryable: false,
    hint: "List your tokens with `managementTokens.list` and use an active token's id.",
  },
  ORGANIZATION_SLUG_TAKEN: {
    status: 409,
    category: "correctable_input",
    retryable: false,
    hint: "Choose another slug: organisation slugs are unique across hypequery.",
  },
  MEMBER_NOT_FOUND: {
    status: 404,
    category: "correctable_input",
    retryable: false,
    hint: "List members (`members.list`) and use one of their ids.",
  },
  SESSION_REQUIRED: {
    status: 403,
    category: "forbidden",
    retryable: false,
    hint: "Make this change in the dashboard or with `hypequery` signed in as yourself.",
  },
  DRAFT_READ_ONLY: {
    status: 409,
    category: "correctable_input",
    retryable: false,
    hint: "This project's model lives in a repository. Explain it or answer questions; for a change, write a prompt or pull-request description for the user's coding agent.",
  },
  NOTHING_TO_CONFIRM: {
    status: 409,
    category: "correctable_input",
    retryable: false,
    hint: "Call customer_scope_list and confirm only a dataset it lists with a candidate column.",
  },
  FINDINGS_CHANGED: {
    status: 409,
    category: "stale_contract",
    retryable: false,
    hint: "Read drafts_findings again and answer with the current ids and tokens.",
  },
  RUN_CONFLICT: {
    status: 409,
    category: "stale_contract",
    retryable: false,
    hint: "Read drafts_run_status and act on the run it returns.",
  },
  DRAFT_NAME_TAKEN: {
    status: 409,
    category: "correctable_input",
    retryable: false,
    hint: "Choose another name; drafts_list shows the names in use.",
  },
  UPDATE_CONFLICTS: {
    status: 409,
    category: "correctable_input",
    retryable: false,
    hint: "Ask the user which side to keep for each conflict in drafts_update, preview with drafts_apply_update, then apply.",
  },
  OWNERSHIP_CHANGE_REQUIRED: {
    status: 409,
    category: "correctable_input",
    retryable: false,
    hint: "Tell the user the live model was built in hypequery and publishing this code draft replaces it, after which the project is managed in code; once they agree, repeat the call with takeOwnership: true.",
  },
  CONFIRMATION_REQUIRED: {
    status: 409,
    category: "correctable_input",
    retryable: false,
    hint: "Show the user what will change; once they agree, repeat the call with `confirm: true`.",
  },
  PLAN_PROJECT_LIMIT: {
    status: 402,
    category: "budget_exceeded",
    retryable: false,
    hint: "The organisation's plan has no room for another project; an Admin can upgrade it. Tell the user rather than retrying.",
  },
  PLAN_SEAT_LIMIT: {
    status: 402,
    category: "budget_exceeded",
    retryable: false,
    hint: "The organisation's plan has no free seat (members and pending invitations); remove someone or cancel an invitation, or an Admin can upgrade. Tell the user rather than retrying.",
  },
  PLAN_FEATURE_REQUIRED: {
    status: 402,
    category: "forbidden",
    retryable: false,
    hint: "The organisation's plan, or this instance's licence, doesn't include this feature. Tell the user rather than retrying.",
  },
  RATE_LIMITED: {
    status: 429,
    category: "budget_exceeded",
    retryable: true,
    hint: "Wait before trying again; the message says how long. Carry on with the task meanwhile.",
  },
  INTERNAL: {
    status: 500,
    category: "internal",
    retryable: true,
    hint: "Retry; if it keeps failing, report it with hypequery_feedback and this requestId.",
  },
} as const satisfies Record<string, ErrorSpec>;

export type OperationErrorCode = keyof typeof OPERATION_ERRORS;

export const ERROR_DOCS_BASE = "https://hypequery.com/docs/errors";

export function errorDocsUrl(code: OperationErrorCode): string {
  return `${ERROR_DOCS_BASE}/${code.toLowerCase().replaceAll("_", "-")}`;
}

/** A field that failed validation, by path. */
export type InputIssue = { readonly path: string; readonly message: string };

/** Thrown by handlers and the HTTP adapter; turned into the envelope at the edge. */
export class OperationError extends Error {
  constructor(
    readonly code: OperationErrorCode,
    message: string,
    readonly issues?: readonly InputIssue[],
  ) {
    super(message);
    this.name = "OperationError";
  }
}

/** Schema issues (zod's) as INVALID_INPUT naming each field; `(root)` for the input itself. */
export function invalidInput(
  issues: readonly { readonly path: readonly PropertyKey[]; readonly message: string }[],
  message = "Some fields are invalid.",
): OperationError {
  return new OperationError(
    "INVALID_INPUT",
    message,
    issues.map((issue) => ({ path: issue.path.join(".") || "(root)", message: issue.message })),
  );
}

export type ErrorEnvelope = {
  readonly error: {
    readonly code: OperationErrorCode;
    readonly message: string;
    readonly hint: string;
    readonly docsUrl: string;
    readonly category: ErrorCategory;
    readonly retryable: boolean;
    readonly correctable: boolean;
    readonly requestId: string;
    readonly issues?: readonly InputIssue[];
  };
};

export function errorEnvelope(error: OperationError, requestId: string): ErrorEnvelope {
  const spec = OPERATION_ERRORS[error.code];
  return {
    error: {
      code: error.code,
      message: error.message,
      hint: spec.hint,
      docsUrl: errorDocsUrl(error.code),
      category: spec.category,
      retryable: spec.retryable,
      correctable: spec.category === "correctable_input",
      requestId,
      ...(error.issues?.length ? { issues: error.issues } : {}),
    },
  };
}
