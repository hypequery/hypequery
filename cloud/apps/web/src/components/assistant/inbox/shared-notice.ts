/**
 * What a member is told when they send something to the team, so sharing a
 * private chat's question and answer is their choice. One quiet sentence, at
 * each send step: Report a problem, Send to your team, a metric request.
 */
export const SHARED_WITH_TEAM = "Your question and this answer will be sent to your team.";

/** A metric request carries only the request, in the member's words. */
export const REQUEST_SHARED_WITH_TEAM = "Your request will be sent to your team.";

/**
 * The embedded chat's Report a problem: the company's team, named generically.
 * Defined in the embed package, whose answer card shows it at the send step.
 */
export { SHARED_WITH_PRODUCT_TEAM } from "@hypequery/embed/internal/ui";
