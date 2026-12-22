import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { member } from "@/db/auth-schema";
import { projects } from "@/db/schema";

/** Whether the user is an Owner or Admin of the organisation the project belongs to, now. */
export async function isProjectOwnerOrAdmin(projectId: string, userId: string) {
  const [row] = await db
    .select({ role: member.role })
    .from(member)
    .innerJoin(projects, eq(projects.organizationId, member.organizationId))
    .where(and(eq(projects.id, projectId), eq(member.userId, userId)))
    .limit(1);
  return row?.role === "owner" || row?.role === "admin";
}
