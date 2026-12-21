import {
  validateProtocolSemanticInvocationFailure,
  validateProtocolSemanticInvocationResult,
  type ProtocolSemanticInvocationFailure,
  type ProtocolSemanticInvocationResult,
} from "@hypequery/protocol";
import { contractError } from "./errors.js";

/**
 * What the execution service returns, and the only thing it returns.
 *
 * Both arms are protocol envelopes the gateway can forward almost unchanged —
 * they are closed by construction, carrying no SQL, no physical source, no
 * credential, and no provider exception. Wrapping them in `ok` rather than
 * inferring from the HTTP status keeps the two boundaries independent: a 200
 * with a failure body and a 502 from a load balancer must not look alike to the
 * gateway's parser.
 */
export type CloudSemanticExecutionResponse =
  | { readonly ok: true; readonly result: ProtocolSemanticInvocationResult }
  | { readonly ok: false; readonly failure: ProtocolSemanticInvocationFailure };

export function validateCloudSemanticExecutionResponse(
  input: unknown,
): CloudSemanticExecutionResponse {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    contractError("HQ_EXEC_ENVELOPE_INVALID", "$", "expected an object");
  }
  const envelope = input as Record<string, unknown>;
  for (const key of Object.keys(envelope)) {
    if (key !== "ok" && key !== "result" && key !== "failure") {
      contractError("HQ_EXEC_UNKNOWN_FIELD", "$", "has a field that is not part of the envelope");
    }
  }

  if (envelope.ok === true) {
    if ("failure" in envelope) {
      contractError("HQ_EXEC_ENVELOPE_INVALID", "$", "a success cannot also carry a failure");
    }
    try {
      return Object.freeze({
        ok: true as const,
        result: validateProtocolSemanticInvocationResult(envelope.result),
      });
    } catch {
      contractError("HQ_EXEC_ENVELOPE_INVALID", "result", "is not a valid invocation result");
    }
  }

  if (envelope.ok === false) {
    if ("result" in envelope) {
      contractError("HQ_EXEC_ENVELOPE_INVALID", "$", "a failure cannot also carry a result");
    }
    try {
      return Object.freeze({
        ok: false as const,
        failure: validateProtocolSemanticInvocationFailure(envelope.failure),
      });
    } catch {
      contractError("HQ_EXEC_ENVELOPE_INVALID", "failure", "is not a valid invocation failure");
    }
  }

  return contractError("HQ_EXEC_ENVELOPE_INVALID", "ok", "expected true or false");
}
