"use client";

import { useEffect } from "react";

import { Button } from "@/components/ui/button";

import "./globals.css";

/**
 * The last resort: the root layout itself failed, so this replaces it and
 * must bring its own <html>. It uses nothing the layout sets up.
 */
export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error(error);
  }, [error]);

  return (
    <html lang="en">
      <body className="flex h-dvh items-center justify-center bg-bg p-6 text-text antialiased">
        <div className="w-full max-w-[440px] space-y-4">
          <h1 className="text-2xl font-medium leading-tight">
            hypequery could not start this page
          </h1>
          <p className="text-base leading-relaxed text-muted-foreground">
            Something went wrong before the page could be drawn. Your data has not been changed.
          </p>
          {error.digest ? (
            <p className="text-sm text-muted-foreground">
              Reference <code className="font-mono">{error.digest}</code>, which is also in the
              server&apos;s log.
            </p>
          ) : null}
          <Button size="sm" variant="outline" onClick={reset}>
            Try again
          </Button>
        </div>
      </body>
    </html>
  );
}
