"use client";

import { useState } from "react";
import { captureEvent } from "@/lib/analytics/browser";
import { authClient } from "@/lib/client/auth-client";
import { Button } from "@/components/ui/button";
import type { SignInMethods } from "@/lib/sign-in/config";

type Provider = SignInMethods["providers"][number];

export function ProviderSignInButton({
  provider,
  callbackURL,
  newUserCallbackURL,
  disabled = false,
  onError,
}: {
  provider: Provider;
  callbackURL: string;
  newUserCallbackURL: string;
  disabled?: boolean;
  onError: (message: string | null) => void;
}) {
  const [pending, setPending] = useState(false);

  async function onSignIn() {
    setPending(true);
    onError(null);
    captureEvent("sign_in_started", { method: provider.id });
    // The OpenID Connect provider signs in the same way as the built-in ones:
    // Better Auth registers it as a social provider under its id.
    const { error } = await authClient.signIn.social({
      provider: provider.id,
      callbackURL,
      newUserCallbackURL,
      errorCallbackURL: "/login",
    });

    if (error) {
      setPending(false);
      captureEvent("sign_in_failed", { method: provider.id });
      onError(error.message ?? `Could not continue with ${provider.label}.`);
    }
  }

  return (
    <Button
      type="button"
      variant="outline"
      className="w-full"
      disabled={disabled || pending}
      loading={pending}
      loadingText="Connecting…"
      onClick={onSignIn}
    >
      {provider.id === "google" ? <GoogleIcon /> : null}
      Continue with {provider.label}
    </Button>
  );
}

function GoogleIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" className="size-4">
      <path
        fill="#4285F4"
        d="M21.6 12.23c0-.71-.06-1.4-.18-2.07H12v3.92h5.38a4.6 4.6 0 0 1-2 3.02v2.54h3.24c1.9-1.75 2.98-4.33 2.98-7.41Z"
      />
      <path
        fill="#34A853"
        d="M12 22c2.7 0 4.98-.9 6.63-2.36l-3.25-2.54c-.9.6-2.05.96-3.38.96-2.61 0-4.82-1.76-5.61-4.13H3.04v2.62A10 10 0 0 0 12 22Z"
      />
      <path
        fill="#FBBC05"
        d="M6.39 13.93A6 6 0 0 1 6.08 12c0-.67.11-1.32.31-1.93V7.45H3.04A10 10 0 0 0 2 12c0 1.61.39 3.14 1.04 4.55l3.35-2.62Z"
      />
      <path
        fill="#EA4335"
        d="M12 5.94c1.47 0 2.79.5 3.83 1.5l2.87-2.88A9.63 9.63 0 0 0 12 2a10 10 0 0 0-8.96 5.45l3.35 2.62C7.18 7.7 9.39 5.94 12 5.94Z"
      />
    </svg>
  );
}
