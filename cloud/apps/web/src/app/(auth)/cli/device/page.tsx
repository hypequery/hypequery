import type { Metadata } from "next";
import { headers } from "next/headers";
import { redirect } from "next/navigation";

import { auth } from "@/auth";
import { AuthNotice } from "@/components/auth/auth-notice";
import { SignInForm } from "@/components/auth/sign-in-form";
import { isDeviceGrantRefusal, resolveDeviceGrant } from "@/lib/cli-auth/device-approval";
import { formatUserCode, normalizeUserCode } from "@/lib/cli-auth/device-code";
import { consumeDeviceLookup } from "@/lib/cli-auth/device-rate-limit";
import { findPendingDeviceAuthorization } from "@/lib/cli-auth/device-store";
import { readCliMembership } from "@/lib/cli-auth/membership";
import { canAuthorizeCli } from "@/lib/management-tokens/policy";
import { getDefaultDeploymentTarget, listDeploymentTargets } from "@/lib/projects/provisioning";
import { setupRoute } from "@/lib/onboarding/stage";
import { DeviceCodeEntry } from "./device-code-entry";
import { CliDeviceApproveClient } from "./device-client";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Sign in the hypequery CLI" };

type SearchParams = Record<string, string | string[] | undefined>;

/**
 * The device sign-in approval page (RFC 8628 `verification_uri`). The
 * code arrives typed (the CLI is never given a link carrying it). A `code`
 * in the URL only finds the request: approving still needs the member to
 * type the code from their terminal, so a link someone else sent can't be
 * approved in one click. Signed out, the page
 * offers sign-in or sign-up by magic link and comes back here; a new account
 * names its organisation first and is then returned here too. Nothing about
 * a code is looked up until a member is signed in, and each lookup counts
 * against their rate limit.
 */
export default async function CliDevicePage({
  searchParams,
}: {
  searchParams: Promise<SearchParams>;
}) {
  const params = await searchParams;
  const typed = typeof params.code === "string" ? params.code : "";
  const userCode = typed ? normalizeUserCode(typed) : null;
  if (!userCode) {
    return (
      <DeviceCodeEntry
        error={typed ? "That isn't a valid code. Check the code in your terminal." : undefined}
      />
    );
  }
  const code = formatUserCode(userCode);

  const requestHeaders = await headers();
  const session = await auth.api.getSession({ headers: requestHeaders });
  if (!session?.user) {
    return (
      <div className="mx-auto w-full max-w-[400px]">
        <SignInForm
          title="Sign in to approve the CLI"
          description={`Sign in or create an account to approve the hypequery CLI sign-in with code ${code}. You'll come back here to approve it.`}
          cta="Continue with email"
          callbackURL={`/cli/device?code=${code}`}
          newUserCallbackURL={`/onboarding/organisation?cli_device=${code}`}
        />
        <p className="mt-4 bg-accent-soft px-3.5 py-3 text-base leading-relaxed text-muted-foreground">
          You can open the sign-in email on any device. Only continue if you started this sign-in
          from your own terminal.
        </p>
      </div>
    );
  }

  const organization = await auth.api
    .getFullOrganization({ headers: requestHeaders })
    .catch(() => null);
  if (!organization) redirect(`${setupRoute({ organization })}?cli_device=${code}`);
  const membership = await readCliMembership(organization.id, session.user.id);
  if (!membership || !canAuthorizeCli(membership.role)) {
    return (
      <AuthNotice
        title="CLI sign-in unavailable"
        description="Your role can't sign in the CLI. Ask an organisation Admin to change it, then run the login command again."
      />
    );
  }

  const limit = await consumeDeviceLookup(session.user.id);
  if (!limit.allowed) {
    return (
      <AuthNotice
        title="Too many attempts"
        description="Wait a minute, then reload this page or enter the code again."
      />
    );
  }
  const pending = await findPendingDeviceAuthorization({ userCode });
  if (!pending) {
    return (
      <DeviceCodeEntry error="This code has expired or was already used. Run the login command again for a new one." />
    );
  }

  const [selectedTarget, targets] = await Promise.all([
    getDefaultDeploymentTarget(organization.id, requestHeaders),
    listDeploymentTargets(organization.id),
  ]);
  const grant = await resolveDeviceGrant({
    pending,
    organizationId: organization.id,
    role: membership.role,
    projectId: selectedTarget?.project.id ?? null,
  });
  if (isDeviceGrantRefusal(grant)) {
    return <AuthNotice title="This sign-in can't be approved" description={grant.message} />;
  }

  return (
    <CliDeviceApproveClient
      userCode={code}
      requestedAt={pending.createdAt.toISOString()}
      email={session.user.email}
      organizationId={organization.id}
      organizationName={organization.name}
      projects={targets.map((target) => ({ id: target.project.id, name: target.project.name }))}
      selectedProjectId={grant.project?.id ?? null}
      projectLimited={grant.projectLimited}
      capabilities={grant.capabilities}
    />
  );
}
