"use client";

import { ONBOARDING_STEP } from "@/components/onboarding/onboarding-styles";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useForm, useWatch } from "react-hook-form";

import { authClient } from "@/lib/client/auth-client";
import { formatUserCode, normalizeUserCode } from "@/lib/cli-auth/user-code";
import { suggestWorkspaceSlug } from "@/lib/onboarding/workspace-slug";
import { OnboardingPageHeading } from "@/components/onboarding/onboarding-page-heading";
import { OnboardingProgress } from "@/components/onboarding/onboarding-shell";
import { Skeleton } from "@/components/ui/skeleton";
import { trackOnboarding } from "@/components/onboarding/funnel-tracker";
import {
  OrganisationOnboardingForm,
  type WorkspaceFormValues,
} from "@/components/onboarding/organisation-onboarding-form";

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

type ExistingProject = { name: string; endpointSlug: string; currentRevision: string | null };
/** The active organisation's project: undefined while loading, null when it has none. */
type ProjectState = ExistingProject | null | undefined;

async function loadProject(): Promise<ExistingProject | null> {
  const response = await fetch("/api/onboarding/deployment-target", { cache: "no-store" });
  if (response.status === 404) return null;
  const body = (await response.json()) as { target?: { project: ExistingProject } };
  return body.target?.project ?? null;
}

/**
 * Setup's first step: the organisation, its first project and the URL that
 * names both, created together by `POST /api/onboarding/workspace`.
 */
export default function OrganisationOnboardingPage() {
  const router = useRouter();
  const { data: session, isPending } = authClient.useSession();
  const { data: organizations, isPending: organizationsPending } =
    authClient.useListOrganizations();
  const [apiError, setApiError] = useState<string | null>(null);
  const [takenSlug, setTakenSlug] = useState<string | null>(null);
  const [advancing, setAdvancing] = useState(false);
  // What the page showed when Continue was pressed holds while auth refetches.
  const [submitted, setSubmitted] = useState<{ existing: boolean } | null>(null);
  const [project, setProject] = useState<ProjectState>(undefined);
  // Once the member types in the URL it stays theirs, even when emptied.
  const [slugEdited, setSlugEdited] = useState(false);
  const activatingRef = useRef(false);

  const activeOrganizationId = session?.session.activeOrganizationId ?? null;
  const organization = organizations?.find(({ id }) => id === activeOrganizationId);
  const authLoaded = Boolean(session) && !isPending && !organizationsPending;
  // A member of an organisation with none active works in their first one.
  const needsActivation = authLoaded && !organization && (organizations?.length ?? 0) > 0;

  const [loaded, setLoaded] = useState(false);
  if (!loaded && authLoaded && !needsActivation && (!organization || project !== undefined)) {
    setLoaded(true);
  }

  const form = useForm<WorkspaceFormValues>({
    mode: "onChange",
    defaultValues: { organisationName: "", projectName: DEFAULT_PROJECT_NAME, slug: "" },
  });
  const organisationName = useWatch({ control: form.control, name: "organisationName" });
  const projectName = useWatch({ control: form.control, name: "projectName" });

  useEffect(() => {
    if (!needsActivation || activatingRef.current || !organizations?.[0]) return;
    activatingRef.current = true;
    void authClient.organization.setActive({ organizationId: organizations[0].id }).finally(() => {
      activatingRef.current = false;
    });
  }, [needsActivation, organizations]);

  useEffect(() => {
    if (!organization || submitted) return;
    let active = true;
    void loadProject()
      .catch(() => null)
      .then((value) => {
        if (active) setProject(value);
      });
    return () => {
      active = false;
    };
  }, [organization, submitted]);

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
    const wasExisting = Boolean(organization);
    setSubmitted({ existing: wasExisting });
    try {
      const response = await fetch("/api/onboarding/workspace", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          organisation: { name: values.organisationName },
          project: { name: values.projectName },
          slug: values.slug,
        }),
      });
      const body = (await response.json().catch(() => ({}))) as {
        organizationId?: string;
        error?: string;
        field?: string;
      };
      if (!response.ok || !body.organizationId) {
        if (body.field === "slug") {
          setTakenSlug(response.status === 409 ? values.slug : null);
          form.setError("slug", { message: body.error ?? "Choose another URL." });
          setSubmitted(null);
          return;
        }
        throw new Error(body.error ?? "Could not create the workspace.");
      }

      setAdvancing(true);
      const { error: activeError } = await authClient.organization.setActive({
        organizationId: body.organizationId,
      });
      if (activeError) {
        throw new Error(activeError.message ?? "Could not activate the organisation.");
      }
      // Best effort, without holding up navigation; keepalive outlives the page.
      void trackOnboarding({ step: "organisation", event: "completed" });
      void trackOnboarding({ step: "project", event: "completed" });
      // Always on to step 2, "Step 1 of 2" holds: a workspace with data
      // sees it there (its upload files or connection) and continues to chat.
      router.push(cliDeviceReturn() ?? "/onboarding/clickhouse");
    } catch (error) {
      setApiError(error instanceof Error ? error.message : "Could not create the workspace.");
      setAdvancing(false);
      setSubmitted(null);
    }
  }

  const busy = !loaded || Boolean(submitted) || advancing || form.formState.isSubmitting;

  // Hold the step until what it shows is known: the title, values and focus depend on it.
  if (!loaded)
    return (
      <div className={ONBOARDING_STEP}>
        <OnboardingProgress step={1} />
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
