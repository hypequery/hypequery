"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { authClient } from "@/lib/client/auth-client";
import { useLoaded } from "@/lib/client/use-loaded";
import { onboardingApi } from "@/lib/onboarding/client";

const LOAD_FAILED = "Could not load your workspace.";

/**
 * The workspace the member already has, if any: their active organisation (or
 * their first one, made active) and its project. `loaded` stays false until
 * all of it is known, so a failed load is never mistaken for having none;
 * `error` says what failed and `retry` loads it again.
 */
export function useExistingWorkspace({ paused }: { paused: boolean }) {
  const session = authClient.useSession();
  const list = authClient.useListOrganizations();
  const [activationError, setActivationError] = useState<string | null>(null);
  const activating = useRef(false);

  const activeId = session.data?.session.activeOrganizationId ?? null;
  const organization = list.data?.find(({ id }) => id === activeId);
  const authError = session.error ?? list.error;
  const authLoaded = Boolean(session.data) && !session.isPending && !list.isPending && !authError;
  // A member of an organisation with none active works in their first one.
  const firstId = authLoaded && !organization ? list.data?.[0]?.id : undefined;

  useEffect(() => {
    if (!firstId || activating.current || activationError) return;
    activating.current = true;
    void authClient.organization
      .setActive({ organizationId: firstId })
      .then(
        ({ error }) => (error ? (error.message ?? LOAD_FAILED) : null),
        () => LOAD_FAILED,
      )
      .then((failure) => {
        activating.current = false;
        setActivationError(failure);
      });
  }, [firstId, activationError]);

  const organizationId = organization?.id;
  // Read again when another organisation becomes active.
  const readProject = useCallback(
    () => (organizationId ? onboardingApi.project() : Promise.resolve(null)),
    [organizationId],
  );
  const project = useLoaded(readProject, { enabled: Boolean(organizationId) && !paused });

  // Once shown, the step holds while auth refetches behind it.
  const [loaded, setLoaded] = useState(false);
  if (!loaded && authLoaded && !firstId && (!organization || project.data !== undefined))
    setLoaded(true);

  const error = loaded
    ? null
    : (authError && (authError.message || LOAD_FAILED)) || activationError || project.error;
  const retry = () => {
    if (session.error) void session.refetch();
    if (list.error) void list.refetch();
    setActivationError(null);
    if (project.error) void project.reload();
  };
  return { organization, project: project.data, loaded, error, retry };
}
