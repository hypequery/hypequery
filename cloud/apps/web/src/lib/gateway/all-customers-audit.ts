/**
 * Records a member's first read across every customer each day in the
 * organisation's audit log (decision 0022 §4): enough for an Admin to see who
 * uses it, without one event per query. Shared by the member path (the app's chat
 * and dashboards) and the member connector. Best effort: a failed write never
 * fails the query. Loaded lazily, so the gateway's other paths don't load the
 * database for it.
 */
export async function recordAllCustomersRead(projectId: string, userId: string) {
  try {
    const [{ db }, { auditEventForProject }, { sql }] = await Promise.all([
      import("@/db"),
      import("@/lib/audit/store"),
      import("drizzle-orm"),
    ]);
    await db.execute(
      auditEventForProject({
        projectId,
        actor: { type: "user", userId },
        action: "data.read_all_customers",
        targetType: "project",
        targetId: projectId,
        onlyIf: sql`NOT EXISTS (
          SELECT 1 FROM audit_event
          WHERE project_id = ${projectId} AND actor_user_id = ${userId}
            AND action = 'data.read_all_customers' AND created_at >= date_trunc('day', now())
        )`,
      }),
    );
  } catch {
    console.error("Audit event failed.", { code: "HQ_CLOUD_AUDIT_ALL_CUSTOMERS_FAILED" });
  }
}
