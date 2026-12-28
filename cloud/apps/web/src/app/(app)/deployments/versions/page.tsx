import { redirect } from "next/navigation";

/** Published versions are a filter on Releases now. */
export default function DeploymentVersionsPage() {
  redirect("/deployments?view=versions");
}
