"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { authClient } from "@/lib/client/auth-client";
import { safeCallbackUrl } from "@/lib/http/safe-callback-url";
import {
  OAUTH_RESUME_PATH,
  isSignedOAuthQuery,
  requiresFreshSignIn,
} from "@/lib/mcp-oauth/login-resume";
import { SignInForm } from "@/components/auth/sign-in-form";
import { useSignInMethods } from "@/components/auth/sign-in-methods";
import { SIGNUP_DISABLED, SIGNUP_DISABLED_MESSAGE } from "@/lib/sign-in/refusals";

function LoginContent() {
  const { data: session } = authClient.useSession();
  const methods = useSignInMethods();
  const searchParams = useSearchParams();
  const requestedCallback = searchParams.get("callbackUrl");
  // An MCP client's authorization: middleware kept its signed query, and
  // the resume route sends sign-in back into it (lib/mcp-oauth/login-resume).
  const query = new URLSearchParams(searchParams.toString());
  const isOAuthAuthorization = isSignedOAuthQuery(query);
  const callbackURL = isOAuthAuthorization ? OAUTH_RESUME_PATH : safeCallbackUrl(requestedCallback);
  // The client asked for a new sign-in (prompt=login, max_age): continuing
  // with this session would only bring the browser straight back here.
  const offerContinue = !!session && !(isOAuthAuthorization && requiresFreshSignIn(query));
  const isCliAuthorization = callbackURL.startsWith("/cli/authorize?");
  const wantsToJoin = searchParams.get("intent") === "join";
  const refusal = searchParams.get("error") === SIGNUP_DISABLED ? SIGNUP_DISABLED_MESSAGE : null;

  return (
    <div className="mx-auto w-full max-w-[400px]">
      {offerContinue ? (
        <div className="space-y-4 bg-bg/90 p-7 text-body-sm">
          <p className="text-muted-foreground">
            You are signed in as <span className="font-mono">{session?.user.email}</span>.
          </p>
          <Button asChild className="h-9 w-full rounded-md">
            {isOAuthAuthorization ? (
              // A full navigation: a router prefetch would run the resume
              // route ahead of the click.
              <a href={callbackURL}>Continue</a>
            ) : (
              <Link href={callbackURL}>Continue</Link>
            )}
          </Button>
        </div>
      ) : wantsToJoin ? (
        <Card>
          <CardHeader className="space-y-3 p-7 pb-5 sm:p-8 sm:pb-5">
            <CardTitle className="text-3xl font-medium leading-tight tracking-[-0.03em]">
              Join an existing organisation
            </CardTitle>
            <CardDescription className="max-w-sm text-base leading-relaxed">
              You need an invitation from an organisation owner or admin.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-5 p-7 pt-3 sm:p-8 sm:pt-3">
            <div className="space-y-3 bg-accent-soft p-4 text-base leading-relaxed text-muted-foreground">
              <p>Ask them to invite your work email from their organisation settings.</p>
              <p>
                Then open the invitation link in that email. It will sign you in and confirm which
                organisation you are joining.
              </p>
            </div>
            <Button asChild className="h-9 w-full rounded-md text-base">
              <Link href="/login">Back to sign in</Link>
            </Button>
          </CardContent>
        </Card>
      ) : (
        <>
          <SignInForm
            title="Sign in or create your account"
            description={
              methods.password
                ? "Use your work email."
                : methods.providers.some(({ id }) => id === "google")
                  ? "Continue with Google or use your work email. No password required."
                  : "Use your work email. We'll send you a sign-in link; no password required."
            }
            cta="Continue with email"
            initialError={refusal}
            newUserCallbackURL="/onboarding/organisation"
            callbackURL={callbackURL}
          />
          {isCliAuthorization ? (
            <p className="mt-4 bg-accent-soft px-3.5 py-3 text-base leading-relaxed text-muted-foreground">
              Open the sign-in email on this computer. The CLI callback points to this machine and
              will not complete from a phone or another device.
            </p>
          ) : null}
          <p className="mt-5 text-center text-base text-muted-foreground">
            Joining a team?{" "}
            <Link
              href="/login?intent=join"
              className="font-medium text-foreground underline decoration-border-strong underline-offset-4 transition hover:decoration-foreground"
            >
              See how invitations work
            </Link>
          </p>
          <p className="mt-2 text-center text-base text-text-dim" hidden={!methods.magicLink}>
            Can’t access your account?{" "}
            <Link
              href="/recover-account"
              className="text-muted-foreground underline decoration-border-strong underline-offset-4 transition hover:text-foreground"
            >
              Send a recovery link
            </Link>
          </p>
        </>
      )}
    </div>
  );
}

export default function LoginPage() {
  return (
    <Suspense>
      <LoginContent />
    </Suspense>
  );
}
