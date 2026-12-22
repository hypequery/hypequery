import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { member } from "@/db/schema";

/** The signed-in user's membership of the organization, for the CLI sign-in pages' role check. */
export async function readCliMembership(
  organizationId: string,
  userId: string,
): Promise<{ readonly role: string } | undefined> {
  const [membership] = await db
    .select({ role: member.role })
    .from(member)
    .where(and(eq(member.organizationId, organizationId), eq(member.userId, userId)))
    .limit(1);
  return membership;
}
