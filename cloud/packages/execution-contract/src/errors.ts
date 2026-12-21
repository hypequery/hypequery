export type CloudExecutionContractErrorCode =
  | "HQ_EXEC_BODY_TOO_LARGE"
  | "HQ_EXEC_BODY_INVALID"
  | "HQ_EXEC_ENVELOPE_INVALID"
  | "HQ_EXEC_UNKNOWN_FIELD"
  | "HQ_EXEC_TARGET_INVALID"
  | "HQ_EXEC_ACTIVATION_INVALID"
  | "HQ_EXEC_REQUEST_ID_INVALID"
  | "HQ_EXEC_PRINCIPAL_INVALID"
  | "HQ_EXEC_TENANT_INVALID"
  | "HQ_EXEC_CUSTOMERS_INVALID"
  | "HQ_EXEC_VISIBILITY_INVALID"
  | "HQ_EXEC_CONSTRAINTS_INVALID"
  | "HQ_EXEC_OPERATION_INVALID"
  | "HQ_EXEC_OPERATION_NOT_HOSTED";

/**
 * A validation failure at the internal execution boundary.
 *
 * **The message never contains a rejected value.** This error is raised on the
 * gateway's own request path and on the worker's, and both log it. A tenant
 * identifier, a filter argument, or a principal subject echoed into a message
 * would be a customer value written to an operational log by a component whose
 * whole job is to refuse that value — so `path` says *where* the fault is and
 * the code says *what kind* it is, and neither says what was sent.
 */
export class CloudExecutionContractError extends Error {
  readonly code: CloudExecutionContractErrorCode;
  readonly path: string;

  constructor(code: CloudExecutionContractErrorCode, path: string, summary: string) {
    super(`${code} at ${path}: ${summary}`);
    this.name = "CloudExecutionContractError";
    this.code = code;
    this.path = path;
  }
}

export function contractError(
  code: CloudExecutionContractErrorCode,
  path: string,
  summary: string,
): never {
  throw new CloudExecutionContractError(code, path, summary);
}
