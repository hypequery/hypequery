import { redirect } from "next/navigation";

/**
 * The old MCP access page: customer sign-in for MCP is in Setup, and each
 * customer's connected users are on that customer's page.
 */
export default function CustomerMcpPage() {
  redirect("/settings/customers/setup#customer-mcp-sign-in-heading");
}
