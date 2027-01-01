import { PROTOCOL_SEMANTIC_FAILURE_MESSAGES } from "@hypequery/protocol";

/** What a caller reads when a query doesn't fit its dataset. */
export const INVALID_QUERY_MESSAGE = "The query is invalid.";

/**
 * An execution failure's message as the app shows it. The protocol fixes its
 * own sentences (RFC 0014) and calls a query a "semantic query", which means
 * nothing to the people reading a tile or an API error.
 */
export const failureText = (failure: { readonly message: string }): string =>
  failure.message === PROTOCOL_SEMANTIC_FAILURE_MESSAGES["input-invalid"]
    ? INVALID_QUERY_MESSAGE
    : failure.message;
