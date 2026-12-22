/**
 * The executor's own table (`@hypequery-app/execution-contract`), so the
 * gateway and the executor answer a failure with the same status. Takes the
 * failure rather than its category: a query stopped at the execution
 * deadline is a 504, not a client's 499.
 */
export { semanticFailureHttpStatus } from "@hypequery-app/execution-contract";
