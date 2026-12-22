"use client";

import Link from "next/link";
import { useState } from "react";

import { authClient } from "@/lib/client/auth-client";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { ErrorNotice } from "@/components/ui/error-notice";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

export function ResetPassword({
  token,
  expired = false,
}: {
  token: string | null;
  /** The emailed link came back refused. */
  expired?: boolean;
}) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [pending, setPending] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(
    expired ? "That link has expired or was already used. Send a new one." : null,
  );

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setPending(true);
    setError(null);
    const { error } = token
      ? await authClient.resetPassword({ newPassword: password, token })
      : await authClient.requestPasswordReset({ email, redirectTo: "/reset-password" });
    setPending(false);
    if (error) {
      setError(error.message ?? "Something went wrong. Try again.");
      return;
    }
    setDone(true);
  }

  return (
    <Card>
      <CardHeader className="space-y-3 p-7 pb-5 sm:p-8 sm:pb-5">
        <CardTitle className="text-2xl font-semibold">
          {token ? "Choose a new password" : "Reset your password"}
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-4 p-7 pt-3 sm:p-8 sm:pt-3">
        {done ? (
          <div className="space-y-3 bg-accent-soft p-4 text-body-sm text-accent">
            <p className="text-base font-medium">
              {token ? "Password changed" : "Check your email"}
            </p>
            {token ? (
              <Button asChild className="h-9 w-full rounded-md text-base">
                <Link href="/login">Sign in</Link>
              </Button>
            ) : null}
          </div>
        ) : (
          <form onSubmit={onSubmit} className="space-y-4">
            {error ? <ErrorNotice message={error} className="text-left" /> : null}
            {token ? (
              <div className="space-y-2">
                <Label htmlFor="password" className="text-base font-medium text-foreground">
                  New password
                </Label>
                <Input
                  id="password"
                  name="password"
                  type="password"
                  autoComplete="new-password"
                  minLength={10}
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  disabled={pending}
                />
              </div>
            ) : (
              <div className="space-y-2">
                <Label htmlFor="email" className="text-base font-medium text-foreground">
                  Email
                </Label>
                <Input
                  id="email"
                  name="email"
                  type="email"
                  autoComplete="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  disabled={pending}
                />
              </div>
            )}
            <Button
              type="submit"
              loading={pending}
              loadingText="Saving…"
              className="h-9 w-full rounded-md text-base"
              disabled={pending}
            >
              {token ? "Change password" : "Send reset link"}
            </Button>
          </form>
        )}
      </CardContent>
    </Card>
  );
}
