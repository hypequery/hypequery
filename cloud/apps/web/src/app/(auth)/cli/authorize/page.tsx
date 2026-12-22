import { AuthNotice } from "@/components/auth/auth-notice";
import { headers } from "next/headers";
import { redirect } from "next/navigation";

import { auth } from "@/auth";
import { CliAuthorizeClient } from "./authorize-client";
import { clientAddress, consumeCliAuthorizationStart } from "@/lib/cli-auth/device-rate-limit";
import { CLI_ENVIRONMENT_UNSUPPORTED } from "@/lib/cli-auth/policy";
import { canAuthorizeCli } from "@/lib/management-tokens/policy";
import { isCliAuthState, parseLoopbackRedirectUri } from "@/lib/cli-auth/pkce";
import { isPkceS256Challenge } from "@/lib/secrets/pkce";
import { createCliAuthorizationRequest, readCliAuthorizationRequest } from "@/lib/cli-auth/store";
import { readCliMembership } from "@/lib/cli-auth/membership";
import { isGitBranchName } from "@/lib/projects/branch-target";
import { getDefaultDeploymentTarget, listDeploymentTargets } from "@/lib/projects/provisioning";
import { setupRoute } from "@/lib/onboarding/stage";

type SearchParams = Record<string, string | string[] | undefined>;

function value(input: string | string[] | undefined) {
  return typeof input === "string" ? input : "";
}

export default async function CliAuthorizePage({
  searchParams,
}: {
  searchParams: Promise<SearchParams>;
}) {
  const params = await searchParams;
  // `hypequery login --environment` from an older CLI. The app has projects only.
  if (params.environment !== undefined) {
    return (
      <AuthNotice
        title="Environments are not supported"
        description={CLI_ENVIRONMENT_UNSUPPORTED}
      />
    );
  }
  // The CLI arrives with the PKCE parameters inline. After sign-in the browser
  // comes back with only an opaque handle, because the loopback redirect URI
  // cannot survive Better Auth's callbackURL validation.
  const requestId = value(params.request);
  const parked = requestId ? await readCliAuthorizationRequest({ id: requestId }) : null;
  const expiredHandle = requestId.length > 0 && !parked;

  const redirectUri = parked
    ? parseLoopbackRedirectUri(parked.redirectUri)
    : parseLoopbackRedirectUri(value(params.redirect_uri));
  const codeChallenge = parked ? parked.codeChallenge : value(params.code_challenge);
  const state = parked ? parked.state : value(params.state);
  const requestedBranch = parked ? (parked.branch ?? "") : value(params.branch);
  const codeChallengeMethod = parked ? "S256" : value(params.code_challenge_method);
  // The CLI says up front that it will ask for a management token, so
  // the page can name that access and the approval can be bound to it.
  const managementToken = parked
    ? parked.managementToken
    : value(params.management_token) === "true";
  if (
    expiredHandle ||
    !redirectUri ||
    !isPkceS256Challenge(codeChallenge) ||
    !isCliAuthState(state) ||
    codeChallengeMethod !== "S256" ||
    (requestedBranch.length > 0 && !isGitBranchName(requestedBranch))
  ) {
    return (
      <AuthNotice
        title="Invalid CLI authorization request"
        description="Return to your terminal and run the login command again."
      />
    );
  }

  const requestHeaders = await headers();
  const session = await auth.api.getSession({ headers: requestHeaders });
  if (!session?.user) {
    // Parking writes a row, and anyone can open this page.
    if (!parked) {
      const limit = await consumeCliAuthorizationStart(clientAddress(requestHeaders));
      if (!limit.allowed) {
        return (
          <AuthNotice
            title="Too many attempts"
            description="Wait a minute, then run the login command again."
          />
        );
      }
    }
    const handle = parked
      ? requestId
      : await createCliAuthorizationRequest({
          redirectUri,
          codeChallenge,
          state,
          branch: requestedBranch || undefined,
          managementToken,
        });
    const callbackUrl = `/cli/authorize?request=${handle}`;
    redirect(`/login?callbackUrl=${encodeURIComponent(callbackUrl)}`);
  }
  const organization = await auth.api
    .getFullOrganization({ headers: requestHeaders })
    .catch(() => null);
  if (!organization) redirect(setupRoute({ organization }));
  const membership = await readCliMembership(organization.id, session.user.id);
  if (!canAuthorizeCli(membership?.role)) {
    return (
      <AuthNotice
        title="CLI authorization unavailable"
        description="Your role can't sign in the CLI. Ask an organisation Admin to change it, then run the login command again."
      />
    );
  }
  const [selectedTarget, targets] = await Promise.all([
    getDefaultDeploymentTarget(organization.id, requestHeaders),
    listDeploymentTargets(organization.id),
  ]);
  if (!selectedTarget) redirect(setupRoute({ organization, target: selectedTarget }));

  return (
    <CliAuthorizeClient
      email={session.user.email}
      organizationName={organization.name}
      projects={targets.map((target) => ({ id: target.project.id, name: target.project.name }))}
      selectedProjectId={selectedTarget.project.id}
      requestedBranch={requestedBranch || undefined}
      managementToken={managementToken}
      redirectUri={redirectUri}
      codeChallenge={codeChallenge}
      state={state}
    />
  );
}
