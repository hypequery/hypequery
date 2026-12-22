"use client";
import { SIGNED_IN_HOME } from "@/lib/http/safe-callback-url";

import { useState } from "react";
import { captureEvent } from "@/lib/analytics/browser";
import { authClient } from "@/lib/client/auth-client";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ProviderSignInButton } from "@/components/auth/provider-sign-in-button";
import { useSignInMethods } from "@/components/auth/sign-in-methods";
import { ErrorNotice } from "@/components/ui/error-notice";
import Link from "next/link";

/** The failure in one line, as ErrorNotice shows it. */
function formatAuthError(message: string) {
  if (message.toLowerCase().includes("invalid origin"))
    return "Sign-in unavailable. This address is not configured for authentication. Open the app from its configured URL or contact support.";
  return `Couldn’t sign you in. ${message}`;
}

type Mode = "password" | "create" | "link";

/**
 * Sign-in with whatever this deployment offers (`useSignInMethods`): its
 * providers, a password, a magic link. Our hosted deployment shows Google and
 * the magic link; a self-hosted instance without mail shows the password form.
 */
export function SignInForm({
  title,
  description,
  cta,
  newUserCallbackURL = "/onboarding/organisation",
  callbackURL = SIGNED_IN_HOME,
  initialError = null,
}: {
  title: string;
  description: string;
  cta: string;
  newUserCallbackURL?: string;
  callbackURL?: string;
  /** A refusal the sign-in came back with (`/login?error=…`). */
  initialError?: string | null;
}) {
  const methods = useSignInMethods();
  const [mode, setMode] = useState<Mode>(methods.password ? "password" : "link");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [name, setName] = useState("");
  const [pending, setPending] = useState(false);
  const [sent, setSent] = useState<"link" | "verification" | null>(null);
  const [error, setError] = useState<string | null>(initialError);
  const formattedError = error ? formatAuthError(error) : null;

  function switchTo(next: Mode) {
    setMode(next);
    setError(null);
  }

  async function onPasswordSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!email || !password) return;
    setPending(true);
    setError(null);
    const creating = mode === "create";
    captureEvent("sign_in_started", { method: "password" });
    const { data, error } = creating
      ? await authClient.signUp.email({
          email,
          password,
          name: name.trim() || email,
          // Where the confirmation link leads: an invitation, for one.
          callbackURL: newUserCallbackURL,
        })
      : await authClient.signIn.email({ email, password });
    if (error) {
      setPending(false);
      setError(error.message ?? "Something went wrong. Try again.");
      captureEvent("sign_in_failed", { method: "password" });
      return;
    }
    // With mail the address is confirmed first, so sign-up returns no session.
    if (creating && !data?.token) {
      setPending(false);
      setSent("verification");
      return;
    }
    // A full navigation, so the server reads the new session.
    window.location.assign(creating ? newUserCallbackURL : callbackURL);
  }

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!email) return;
    setPending(true);
    setError(null);
    captureEvent("sign_in_started", { method: "magic_link" });
    const { error } = await authClient.signIn.magicLink({
      email,
      callbackURL,
      newUserCallbackURL,
      errorCallbackURL: "/login",
    });
    setPending(false);
    if (error) {
      setError(error.message ?? "Something went wrong. Try again.");
      captureEvent("sign_in_failed", { method: "magic_link" });
      return;
    }
    setSent("link");
    captureEvent("magic_link_sent");
  }

  return (
    <Card>
      <CardHeader className="space-y-3 p-7 pb-5 sm:p-8 sm:pb-5">
        <CardTitle className="text-2xl font-semibold">{title}</CardTitle>
        <CardDescription className="max-w-sm text-base leading-relaxed">
          {description}
        </CardDescription>
      </CardHeader>
      <CardContent className="p-7 pt-3 sm:p-8 sm:pt-3">
        {sent ? (
          <div className="space-y-2 bg-accent-soft p-4 text-body-sm text-accent">
            <p className="text-base font-medium">Check your email</p>
            <p className="text-muted-foreground">
              {sent === "link" ? (
                <>
                  We sent a magic link to <span className="font-mono">{email}</span>. It expires in
                  5 minutes.
                </>
              ) : (
                <>
                  We sent a confirmation link to <span className="font-mono">{email}</span>.
                </>
              )}
            </p>
          </div>
        ) : (
          <div className="space-y-4">
            {methods.providers.map((provider) => (
              <ProviderSignInButton
                key={provider.id}
                provider={provider}
                callbackURL={callbackURL}
                newUserCallbackURL={newUserCallbackURL}
                disabled={pending}
                onError={setError}
              />
            ))}

            {formattedError ? <ErrorNotice message={formattedError} className="text-left" /> : null}

            {methods.providers.length > 0 && (methods.password || methods.magicLink) ? (
              <div className="flex items-center gap-3">
                <div className="h-px flex-1 bg-border" />
                <span className="text-base font-medium text-text-dim">or</span>
                <div className="h-px flex-1 bg-border" />
              </div>
            ) : null}

            {mode !== "link" && methods.password ? (
              <form onSubmit={onPasswordSubmit} className="space-y-4">
                {mode === "create" ? (
                  <div className="space-y-2">
                    <Label htmlFor="name" className="text-base font-medium text-foreground">
                      Name
                    </Label>
                    <Input
                      id="name"
                      name="name"
                      autoComplete="name"
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      disabled={pending}
                    />
                  </div>
                ) : null}
                <div className="space-y-2">
                  <Label htmlFor="email" className="text-base font-medium text-foreground">
                    Email
                  </Label>
                  <Input
                    id="email"
                    name="email"
                    type="email"
                    autoComplete="email"
                    placeholder="you@company.com"
                    required
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    disabled={pending}
                  />
                </div>
                <div className="space-y-2">
                  <div className="flex items-baseline justify-between">
                    <Label htmlFor="password" className="text-base font-medium text-foreground">
                      Password
                    </Label>
                    {mode === "password" && methods.passwordReset ? (
                      <Link
                        href="/reset-password"
                        className="text-body-sm text-muted-foreground underline decoration-border-strong underline-offset-4 transition hover:text-foreground"
                      >
                        Forgot password?
                      </Link>
                    ) : null}
                  </div>
                  <Input
                    id="password"
                    name="password"
                    type="password"
                    autoComplete={mode === "create" ? "new-password" : "current-password"}
                    minLength={mode === "create" ? 10 : undefined}
                    required
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    disabled={pending}
                  />
                </div>
                <Button
                  type="submit"
                  loading={pending}
                  loadingText={mode === "create" ? "Creating…" : "Signing in…"}
                  className="h-9 w-full rounded-md text-base"
                  disabled={pending}
                >
                  {mode === "create" ? "Create account" : "Sign in"}
                  <span aria-hidden>→</span>
                </Button>
                <div className="flex flex-wrap justify-between gap-x-4 gap-y-1 text-body-sm">
                  <Button
                    type="button"
                    variant="link"
                    size="sm"
                    className="h-auto p-0 text-muted-foreground"
                    onClick={() => switchTo(mode === "create" ? "password" : "create")}
                  >
                    {mode === "create" ? "Sign in instead" : "Create an account"}
                  </Button>
                  {methods.magicLink ? (
                    <Button
                      type="button"
                      variant="link"
                      size="sm"
                      className="h-auto p-0 text-muted-foreground"
                      onClick={() => switchTo("link")}
                    >
                      Email me a sign-in link
                    </Button>
                  ) : null}
                </div>
              </form>
            ) : null}

            {mode === "link" && methods.magicLink ? (
              <>
                <form onSubmit={onSubmit} className="space-y-4">
                  <div className="space-y-2">
                    <Label htmlFor="email" className="text-base font-medium text-foreground">
                      Work email
                    </Label>
                    <Input
                      id="email"
                      name="email"
                      type="email"
                      autoComplete="email"
                      placeholder="you@company.com"
                      required
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      disabled={pending}
                    />
                  </div>
                  <Button
                    type="submit"
                    loading={pending}
                    loadingText="Sending…"
                    className="h-9 w-full rounded-md text-base"
                    disabled={pending}
                  >
                    {cta}
                    <span aria-hidden>→</span>
                  </Button>
                </form>
                {methods.password ? (
                  <Button
                    type="button"
                    variant="link"
                    size="sm"
                    className="h-auto p-0 text-muted-foreground"
                    onClick={() => switchTo("password")}
                  >
                    Use a password
                  </Button>
                ) : null}
              </>
            ) : null}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
