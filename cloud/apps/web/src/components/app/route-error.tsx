"use client";

import Link from "next/link";
import { useEffect } from "react";

import { Button } from "@/components/ui/button";

import { RouteProblem } from "./route-problem";

export interface RouteErrorProps {
  readonly error: Error & { digest?: string };
  readonly reset: () => void;
}

/**
 * What an error boundary draws. The message stays on the server: a production
 * build gives the browser only `digest`, which is also in the server's log
 * beside the real error, so whoever runs the instance can match the two.
 */
export function RouteError({ error, reset }: RouteErrorProps) {
  useEffect(() => {
    console.error(error);
  }, [error]);

  return (
    <RouteProblem
      title="This page could not be shown"
      actions={
        <>
          <Button size="sm" onClick={reset}>
            Try again
          </Button>
          <Button asChild size="sm" variant="outline">
            <Link href="/">Go to the start</Link>
          </Button>
        </>
      }
    >
      <p>Something went wrong while loading it. Your data has not been changed.</p>
      {error.digest ? (
        <p className="text-sm">
          Reference <code className="font-mono">{error.digest}</code>, which is also in the
          server&apos;s log.
        </p>
      ) : null}
    </RouteProblem>
  );
}
