"use client";

import { useEffect, useLayoutEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { useForm, useWatch } from "react-hook-form";

import { trackOnboarding } from "@/components/onboarding/funnel-tracker";
import { OnboardingPageHeading } from "@/components/onboarding/onboarding-page-heading";
import { OnboardingProgress } from "@/components/onboarding/onboarding-shell";
import { ONBOARDING_STEP } from "@/components/onboarding/onboarding-styles";
import {
  OrganisationOnboardingForm,
  type WorkspaceFormValues,
} from "@/components/onboarding/organisation-onboarding-form";
import { useExistingWorkspace } from "@/components/onboarding/use-existing-workspace";
import { ErrorNotice } from "@/components/ui/error-notice";
import { Skeleton } from "@/components/ui/skeleton";
import { formatUserCode, normalizeUserCode } from "@/lib/cli-auth/user-code";
import { authClient } from "@/lib/client/auth-client";
import { errorMessage } from "@/lib/client/error-message";
import { RequestError } from "@/lib/client/fetch";
import { onboardingApi } from "@/lib/onboarding/client";
import { suggestWorkspaceSlug } from "@/lib/onboarding/workspace-slug";

/** The first project's name when none is given. */
const DEFAULT_PROJECT_NAME = "Analytics";

/**
 * A new account made from the CLI device sign-in page arrives with
 * `?cli_device=<code>`. Once it has an organisation it goes back to approve
 * that code, not on through setup. Only a well-formed user code is honoured,
 * so this can't redirect anywhere else.
 */
function cliDeviceReturn() {
  const code = normalizeUserCode(
    new URLSearchParams(window.location.search).get("cli_device") ?? "",
  );
  return code ? `/cli/device?code=${formatUserCode(code)}` : null;
}

/** Whether the server refused the URL, not the workspace. */
const isSlugRefusal = (failure: unknown): failure is RequestError =>
  failure instanceof RequestError && (failure.body as { field?: unknown } | null)?.field === "slug";

function WorkspaceSkeleton() {
  return (
    <div role="status" aria-label="Loading organisation">
      <span className="sr-only">Loading…</span>
      <Skeleton className="h-8 w-1/2" />
      <div className="mt-8 space-y-5">
        {[0, 1, 2].map((item) => (
          <div key={item} className="space-y-2">
            <Skeleton className="h-3.5 w-16" />
            <Skeleton className="h-9 w-full" />
          </div>
        ))}
        <div className="pt-2">
          <Skeleton className="h-12 w-full rounded-[10px]" />
        </div>
      </div>
    </div>
  );
}

/**
 * Setup's first step: the organisation, its first project and the URL that
 * names both, created together by `POST /api/onboarding/workspace`.
 */
export default function OrganisationOnboardingPage() {
  const router = useRouter();
  const [apiError, setApiError] = useState<string | null>(null);
  const [takenSlug, setTakenSlug] = useState<string | null>(null);
  // What the page showed when Continue was pressed holds while auth refetches.
  const [submitted, setSubmitted] = useState<{ existing: boolean } | null>(null);
  // Once the member types in the URL it stays theirs, even when emptied.
  const [slugEdited, setSlugEdited] = useState(false);
  const { organization, project, loaded, error, retry } = useExistingWorkspace({
    paused: Boolean(submitted),
  });

  const form = useForm<WorkspaceFormValues>({
    mode: "onChange",
    defaultValues: { organisationName: "", projectName: DEFAULT_PROJECT_NAME, slug: "" },
  });
  const organisationName = useWatch({ control: form.control, name: "organisationName" });
  const projectName = useWatch({ control: form.control, name: "projectName" });

  // Before paint, so the form never shows empty values first.
  useLayoutEffect(() => {
    if (!organization || project === undefined || submitted || form.formState.isDirty) return;
    form.reset(
      {
        organisationName: organization.name,
        projectName: project?.name ?? DEFAULT_PROJECT_NAME,
        slug: project?.endpointSlug ?? organization.slug,
      },
      { keepDefaultValues: false },
    );
    void form.trigger();
  }, [form, form.formState.isDirty, organization, project, submitted]);

  // A new workspace's URL follows its names until the member edits it.
  const existing = submitted ? submitted.existing : Boolean(organization);
  useEffect(() => {
    if (existing || slugEdited) return;
    if (!organisationName && !form.formState.dirtyFields.organisationName) return;
    form.setValue("slug", suggestWorkspaceSlug(organisationName, projectName), {
      shouldValidate: true,
    });
  }, [
    existing,
    form,
    slugEdited,
    form.formState.dirtyFields.organisationName,
    organisationName,
    projectName,
  ]);

  async function onSubmit(values: WorkspaceFormValues) {
    setApiError(null);
    setSubmitted({ existing: Boolean(organization) });
    try {
      const { organizationId } = await onboardingApi.saveWorkspace({
        organisation: { name: values.organisationName },
        project: { name: values.projectName },
        slug: values.slug,
      });
      const { error: activeError } = await authClient.organization.setActive({ organizationId });
      if (activeError) {
        throw new Error(activeError.message ?? "Could not activate the organisation.");
      }
      // Best effort, without holding up navigation; keepalive outlives the page.
      void trackOnboarding({ step: "organisation", event: "completed" });
      void trackOnboarding({ step: "project", event: "completed" });
      // Always on to step 2, "Step 1 of 2" holds: a workspace with data
      // sees it there (its upload files or connection) and continues to chat.
      router.push(cliDeviceReturn() ?? "/onboarding/clickhouse");
    } catch (failure) {
      if (isSlugRefusal(failure)) {
        setTakenSlug(failure.status === 409 ? values.slug : null);
        form.setError("slug", { message: failure.message });
      } else setApiError(errorMessage(failure, "Could not create the workspace."));
      setSubmitted(null);
    }
  }

  const busy = Boolean(submitted) || form.formState.isSubmitting;

  // Hold the step until what it shows is known: the title, values and focus depend on it.
  if (!loaded)
    return (
      <div className={ONBOARDING_STEP}>
        <OnboardingProgress step={1} />
        {error ? <ErrorNotice message={error} onRetry={retry} /> : <WorkspaceSkeleton />}
      </div>
    );

  return (
    <div className={ONBOARDING_STEP}>
      <OnboardingPageHeading
        step={1}
        title={existing ? "Workspace details" : "Create your workspace"}
      />
      <OrganisationOnboardingForm
        form={form}
        busy={busy}
        error={apiError}
        slugLocked={Boolean(project?.currentRevision)}
        takenSlug={takenSlug}
        currentSlug={project?.endpointSlug ?? null}
        onSlugEdit={() => setSlugEdited(true)}
        onSubmit={onSubmit}
      />
    </div>
  );
}
