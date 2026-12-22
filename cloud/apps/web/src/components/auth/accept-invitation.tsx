"use client";

import { PageHeading } from "@/components/app/page-heading";
import { useState } from "react";
import { useRouter } from "next/navigation";

import { SignInForm } from "@/components/auth/sign-in-form";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { authClient } from "@/lib/client/auth-client";
import { ErrorNotice } from "@/components/ui/error-notice";

export function AcceptInvitation({ invitationId }: { invitationId: string }) {
  const router = useRouter();
  const { data: session, isPending } = authClient.useSession();
  const [accepting, setAccepting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const callbackURL = `/accept-invitation?invitationId=${encodeURIComponent(invitationId)}`;

  async function accept() {
    setAccepting(true);
    setError(null);
    const { error } = await authClient.organization.acceptInvitation({
      invitationId,
    });
    if (error) {
      setError(error.message ?? "Could not accept the invitation.");
      setAccepting(false);
      return;
    }
    router.replace("/");
    router.refresh();
  }

  if (isPending) {
    return (
      <div
        role="status"
        aria-label="Checking invitation"
        className="mx-auto w-full max-w-[400px] space-y-5 bg-bg/90 p-8"
      >
        <span className="sr-only">Checking invitation…</span>
        <Skeleton className="h-8 w-52" />
        <div className="space-y-2">
          <Skeleton className="h-3.5 w-full" />
          <Skeleton className="h-3.5 w-3/4" />
        </div>
        <Skeleton className="h-9 w-full" />
      </div>
    );
  }

  if (!session) {
    return (
      <div className="mx-auto w-full max-w-[400px]">
        <SignInForm
          title="Accept your invitation"
          description="Sign in with the email address that received this invitation."
          cta="Continue with email"
          callbackURL={callbackURL}
          newUserCallbackURL={callbackURL}
        />
      </div>
    );
  }

  return (
    <div className="mx-auto w-full max-w-[400px] bg-bg/90 p-8">
      <PageHeading title="Join the organisation" />
      <p className="mt-3 text-base leading-relaxed text-muted-foreground">
        You are signed in as <span className="font-mono">{session.user.email}</span>.
      </p>
      {error ? <ErrorNotice message={error} className="mt-5" /> : null}
      <Button
        type="button"
        onClick={accept}
        loading={accepting}
        loadingText="Joining…"
        className="mt-6 h-9 w-full rounded-md"
      >
        Accept invitation
      </Button>
    </div>
  );
}
