import type { McpTenantRemedy } from "./authorization";

/**
 * What `query_dataset` says when a dataset needs a customer and the caller
 * has none. The executor only reports this for a dataset the caller may
 * otherwise see, so naming the remedy discloses nothing new.
 */
export function tenantRequiredMessage(remedy: McpTenantRemedy | undefined): string {
  switch (remedy) {
    case "header":
      return "This dataset is split by customer. Send the x-hypequery-tenant-id header naming the customer with each request.";
    case "consent":
      return "This dataset is split by customer, and this connection was approved for internal data only. Reconnect the MCP client and choose a customer when approving it.";
    case undefined:
      return "This dataset is split by customer, and this caller has no customer. Use an API key with the x-hypequery-tenant-id header, or an MCP connection approved for a customer.";
  }
}
