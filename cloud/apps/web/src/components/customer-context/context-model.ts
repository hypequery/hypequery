/** A layer in the list: the all-customers note, or one customer's by its id. */
export type LayerKey = "all" | `tenant:${string}`;

export const ALL_CUSTOMERS: LayerKey = "all";
export const tenantLayer = (tenantId: string): LayerKey => `tenant:${tenantId}`;
export const tenantOf = (key: LayerKey): string | null =>
  key === "all" ? null : key.slice("tenant:".length);

/**
 * One-click starters for an empty layer (decision 0024 §6), each a sentence
 * to edit in place. The all-customers ones name no customer.
 */
export const STARTERS: Record<"all" | "customer", readonly { label: string; text: string }[]> = {
  all: [
    {
      label: "What revenue means",
      text: "Revenue means net revenue: after refunds and discounts, before tax.",
    },
    { label: "Week start", text: "Weeks start on Monday." },
    {
      label: "Don't guess",
      text: "Never speculate about data you can't see; say what's missing instead.",
    },
    {
      label: "Tone",
      text: "Answer in plain business language; avoid our internal table and field names.",
    },
  ],
  customer: [
    { label: "Fiscal year", text: "Their fiscal year starts on 1 April." },
    { label: "Currency", text: "They report in EUR." },
    { label: "Naming", text: 'They call regions "territories" and products "plans".' },
    { label: "What matters", text: "They care most about weekly active users and churn." },
  ],
};

/** Adds a starter on its own line after what's there. */
export function insertStarter(current: string, starter: string): string {
  const trimmed = current.replace(/\s+$/, "");
  return trimmed ? `${trimmed}\n${starter}` : starter;
}
