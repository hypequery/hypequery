import { toast } from "sonner";
import { setDashboardShared } from "@/lib/dashboards/client";

/** Shares a dashboard with the project or stops, and confirms it; a failure is the caller's to show. */
export async function shareDashboard(id: string, shared: boolean) {
  const result = await setDashboardShared(id, shared);
  if (result.ok) toast.success(shared ? "Shared with project" : "No longer shared");
  return result;
}
