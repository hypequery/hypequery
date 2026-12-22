"use client";

import { PageHeading } from "@/components/app/page-heading";
import { useState } from "react";
import { RiTerminalBoxLine as Terminal } from "@remixicon/react";

import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { ErrorNotice } from "@/components/ui/error-notice";

export function CliAuthorizeClient({
  email,
  organizationName,
  projects,
  selectedProjectId,
  requestedBranch,
  managementToken,
  redirectUri,
  codeChallenge,
  state,
}: {
  email: string;
  organizationName: string;
  projects: readonly { id: string; name: string }[];
  selectedProjectId: string;
  requestedBranch?: string;
  /** The CLI asked for a management token; approving grants it. */
  managementToken: boolean;
  redirectUri: string;
  codeChallenge: string;
  state: string;
}) {
  const [authorizing, setAuthorizing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [projectId, setProjectId] = useState(selectedProjectId);
  const projectName = projects.find((project) => project.id === projectId)?.name ?? "";

  async function authorize() {
    setAuthorizing(true);
    setError(null);
    try {
      const response = await fetch("/api/cli/authorize", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          redirectUri,
          codeChallenge,
          codeChallengeMethod: "S256",
          state,
          projectId,
          ...(requestedBranch ? { branch: requestedBranch } : {}),
          ...(managementToken ? { managementToken: true } : {}),
        }),
      });
      const result = (await response.json()) as {
        redirectTo?: string;
        error?: string;
      };
      if (!response.ok || !result.redirectTo) {
        throw new Error(result.error ?? "Could not authorize the CLI.");
      }
      window.location.assign(result.redirectTo);
    } catch (requestError) {
      setError(
        requestError instanceof Error ? requestError.message : "Could not authorize the CLI.",
      );
      setAuthorizing(false);
    }
  }

  return (
    <div className="mx-auto w-full max-w-[400px] bg-bg/90 p-7">
      <Terminal className="size-5 text-accent" />
      <div className="mt-5">
        <PageHeading title="Authorize hypequery CLI" />
      </div>
      <p className="mt-2 text-base leading-relaxed text-muted-foreground">
        Sign the CLI in to <span className="font-medium text-foreground">{organizationName}</span>{" "}
        as you. It can deploy to and inspect the source of the project below
        {managementToken ? ", and manage the organisation as you" : ""}.
      </p>
      <dl className="mt-6 border-y border-border py-4 text-base">
        <div className="flex items-center justify-between gap-4">
          <dt className="text-text-dim">Signed in as</dt>
          <dd className="truncate font-mono text-foreground">{email}</dd>
        </div>
        <div className="mt-3 flex items-center justify-between gap-4">
          <dt className="text-text-dim">Project</dt>
          {projects.length > 1 ? (
            <dd className="min-w-0">
              <Select value={projectId} onValueChange={setProjectId} disabled={authorizing}>
                <SelectTrigger aria-label="Project" className="h-8 font-mono">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {projects.map((project) => (
                    <SelectItem key={project.id} value={project.id}>
                      {project.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </dd>
          ) : (
            <dd className="truncate font-mono text-foreground">{projectName}</dd>
          )}
        </div>
        <div className="mt-3 flex items-center justify-between gap-4">
          <dt className="text-text-dim">Deploy</dt>
          <dd className="text-right font-mono text-foreground">
            deploy:submit · deploy:read-source
          </dd>
        </div>
        <div className="mt-3 flex items-center justify-between gap-4">
          <dt className="text-text-dim">Deploy expires</dt>
          <dd className="text-foreground">In 12 hours</dd>
        </div>
        {/* Shown only when the CLI asked; the approval is bound to it. */}
        {managementToken ? (
          <div className="mt-3 flex items-center justify-between gap-4">
            <dt className="text-text-dim">Manage</dt>
            <dd className="text-right text-foreground">Your role, for up to 30 days</dd>
          </div>
        ) : null}
      </dl>

      {error ? <ErrorNotice message={error} className="mt-5" /> : null}

      <Button
        type="button"
        onClick={authorize}
        loading={authorizing}
        loadingText="Authorizing…"
        className="mt-6 h-9 w-full rounded-md"
      >
        Authorize CLI
      </Button>
      <p className="mt-4 text-center text-base text-text-dim">
        Return to your terminal after authorization.
        {managementToken ? " Revoke it any time in Settings › Account." : ""}
      </p>
    </div>
  );
}
