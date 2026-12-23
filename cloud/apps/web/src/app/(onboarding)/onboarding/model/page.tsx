import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { getOrganizationContext } from "@/lib/organizations/request-context";
import { can } from "@/lib/organizations/capabilities";
import { setupStage, setupStageHref } from "@/lib/onboarding/stage";
import { getDefaultDeploymentTarget } from "@/lib/projects/provisioning";
import { readManagedBy } from "@/lib/semantic-draft/draft/store";

export const dynamic = "force-dynamic";

/**
 * The model step. Nobody is asked "code or UI?" (decision 0020 §7): a project
 * is built in the app unless code is deployed to it, so this goes straight to
 * the assistant, whose first screen also shows the CLI commands for starting
 * in a repository. A project already deployed from code has its overview.
 */
export default async function OnboardingModelPage() {
  const h = new Headers(await headers());
  const context = await getOrganizationContext(h);
  const target = context ? await getDefaultDeploymentTarget(context.organization.id, h) : null;
  const stage = setupStage({
    organization: context,
    target,
    canBuild: context ? can(context.membership.role, "deployment:publish") : undefined,
    managedBy: target ? await readManagedBy(target.project.id) : undefined,
  });
  // This page is the model step's router: the step itself is the setup chat.
  redirect(stage === "model" ? "/chat" : setupStageHref(stage));
}
