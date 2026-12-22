import { desc, eq } from "drizzle-orm";
import { db } from "@/db";
import { deploymentOperations } from "@/db/schema";

/** The project's newest operation row; readers derive its state with `deploymentOperationState`. */
export async function latestDeploymentOperation(projectId: string) {
  const [operation] = await db
    .select({
      releaseIdentity: deploymentOperations.releaseIdentity,
      status: deploymentOperations.status,
      errorMessage: deploymentOperations.errorMessage,
      updatedAt: deploymentOperations.updatedAt,
    })
    .from(deploymentOperations)
    .where(eq(deploymentOperations.projectId, projectId))
    .orderBy(desc(deploymentOperations.startedAt), desc(deploymentOperations.updatedAt))
    .limit(1);
  return operation ?? null;
}
