"use client";

import { PageHeading } from "@/components/app/page-heading";
import type { ReactNode } from "react";
import { RiPlugLine as PlugZap } from "@remixicon/react";

import { Button } from "@/components/ui/button";
import type { ConnectorScope } from "@/lib/connector/tools";
import { ErrorNotice } from "@/components/ui/error-notice";
import { ConsentFinished, useConsentDecision } from "./consent-decision";

const SCOPE_LABELS: Readonly<Record<ConnectorScope, string>> = {
  "data:read": "Ask questions about your projects' data",
  "manage:read": "See projects, releases, logs and usage",
  "manage:write": "Publish, roll back, and manage connections and customer access",
  build: "Set up projects and edit data models",
};

/** Approving a client on the hypequery connector (decision 0019 §3, §4). */
export function ConnectorAuthorizeClient({
  email,
  clientName,
  redirectHost,
  organizationName,
  scopes,
  oauthQuery,
  footer,
}: {
  email: string;
  clientName: string;
  redirectHost: string;
  organizationName: string;
  scopes: readonly ConnectorScope[];
  oauthQuery: string;
  /** Shown under the form, and dropped with it once the decision is made. */
  footer?: ReactNode;
}) {
  const { authorizing, error, handoff, decide } = useConsentDecision("/api/oauth/connector");
  const submit = (accept: boolean) => decide({ oauthQuery, accept });

  if (handoff) return <ConsentFinished clientName={clientName} handoff={handoff} />;

  return (
    <>
      <div className="mx-auto w-full max-w-[440px] bg-bg/90 p-7">
        <PlugZap className="size-5 text-accent" />
        <div className="mt-5">
          <PageHeading title={`Connect ${clientName}`} />
        </div>
        <p className="mt-2 truncate text-base text-muted-foreground">
          Signed in as <span className="text-foreground">{email}</span> in{" "}
          <span className="text-foreground">{organizationName}</span>
        </p>
        <div className="mt-6 border-t border-border pt-5 text-base">
          <p className="text-foreground">It will be able to:</p>
          <ul className="mt-2 space-y-1.5 text-muted-foreground">
            {scopes.map((scope) => (
              <li key={scope}>{SCOPE_LABELS[scope]}</li>
            ))}
          </ul>
        </div>
        <p className="mt-5 text-base text-text-dim">
          It acts as you, never beyond your role, and returns you to {redirectHost}. Disconnect it
          any time.
        </p>

        {error ? <ErrorNotice message={error} className="mt-5" /> : null}

        <div className="mt-6 grid grid-cols-2 gap-2">
          <Button
            type="button"
            variant="outline"
            disabled={authorizing}
            onClick={() => submit(false)}
            className="h-9 rounded-md"
          >
            Deny
          </Button>
          <Button
            type="button"
            onClick={() => submit(true)}
            loading={authorizing}
            loadingText="Connecting…"
            className="h-9 rounded-md"
          >
            Approve
          </Button>
        </div>
      </div>
      {footer}
    </>
  );
}
