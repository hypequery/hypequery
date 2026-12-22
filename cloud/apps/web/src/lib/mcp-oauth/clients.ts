import { eq } from "drizzle-orm";
import { db } from "@/db";
import { mcpOAuthClient } from "@/db/schema";

/** A registered OAuth client's display name, for the consent page; undefined when unknown. */
export async function readMcpOAuthClient(clientId: string) {
  const [client] = await db
    .select({ name: mcpOAuthClient.name })
    .from(mcpOAuthClient)
    .where(eq(mcpOAuthClient.clientId, clientId))
    .limit(1);
  return client;
}
