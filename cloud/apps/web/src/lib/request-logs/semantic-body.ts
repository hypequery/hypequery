import {
  validateProtocolEventOperation,
  validateProtocolSemanticQuery,
  type ProtocolDatasetQuery,
  type ProtocolEventOperation,
} from "@hypequery/protocol";

/**
 * Keep an invalid or unexpected body out of storage without losing the outcome row.
 *
 * Checked at extension 1, then at extension 2 (RFC 0015), as the executor
 * picks the invocation version: a query with a relationship measure, a
 * segment, a sub-day grain or a calculation is valid only at extension 2, and
 * checking it at 1 alone would log it with no body.
 */
export function retainedDatasetQuery(body: unknown): ProtocolDatasetQuery | null {
  if (body == null) return null;
  for (const extension of [1, 2] as const) {
    try {
      const query = validateProtocolSemanticQuery(body, { extension });
      return query.kind === "dataset" ? query : null;
    } catch {
      // Not valid at this extension; try the next.
    }
  }
  return null;
}

/**
 * What request history keeps of a call's body: a validated dataset query, or
 * a validated funnel or retention (AN-V3), and nothing else.
 */
export function retainedRequestBody(
  body: unknown,
): ProtocolDatasetQuery | ProtocolEventOperation | null {
  const kind = typeof body === "object" && body !== null ? (body as { kind?: unknown }).kind : null;
  if (kind !== "funnel" && kind !== "retention") return retainedDatasetQuery(body);
  try {
    return validateProtocolEventOperation(body);
  } catch {
    return null;
  }
}
