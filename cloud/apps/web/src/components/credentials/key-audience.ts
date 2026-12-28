/** Who a new API key is for, in the member's terms; each maps to a tenant authority. */
export type KeyAudience = "backend" | "customer" | "internal";

/** A published API to show in the first request, from the keys page. */
export type KeyExample = {
  /** The full request URL of one published dataset. */
  readonly url: string;
  readonly dataset: string;
  readonly measure: string | null;
  /** What the request selects where the dataset has no measures. */
  readonly dimension?: string | null;
  /** The dataset is customer-scoped: requests must name a customer. */
  readonly scoped: boolean;
};

/** A first request with the new key; the customer header only where it applies. */
export function firstRequest(example: KeyExample, audience: KeyAudience, customer: string | null) {
  // A key for one customer selects them itself; a backend names one per request.
  const header =
    example.scoped && audience === "backend"
      ? `  -H 'x-hypequery-tenant-id: <customer-id>' \\\n`
      : example.scoped && audience === "customer" && customer && customer.includes(",")
        ? `  -H 'x-hypequery-tenant-id: ${customer.split(",")[0]!.trim()}' \\\n`
        : "";
  const body = example.measure
    ? `{"measures":["${example.measure}"]}`
    : example.dimension
      ? `{"dimensions":["${example.dimension}"]}`
      : "{}";
  return `curl -X POST '${example.url}' \\
  -H "Authorization: Bearer $HYPEQUERY_API_KEY" \\
${header}  -H 'Content-Type: application/json' \\
  -d '${body}'`;
}
