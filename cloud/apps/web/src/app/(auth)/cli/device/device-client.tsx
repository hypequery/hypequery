"use client";

import { useState } from "react";
import {
  RiCheckboxCircleLine as CircleCheck,
  RiTerminalBoxLine as Terminal,
} from "@remixicon/react";

import { PageHeading } from "@/components/app/page-heading";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { normalizeUserCode } from "@/lib/cli-auth/user-code";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { ErrorNotice } from "@/components/ui/error-notice";

type Decision = "approve" | "deny";

/**
 * Approve a device sign-in. The member types the code from their
 * terminal before Approve is enabled (a link carrying the code isn't enough,
 * RFC 8628 §5.4), sees when the sign-in started, and exactly what the CLI receives: a management token acting as
 * this member, with their role or the cap the CLI asked for, on the whole
 * organisation or only the project it named.
 */
export function CliDeviceApproveClient({
  userCode,
  requestedAt,
  email,
  organizationId,
  organizationName,
  projects,
  selectedProjectId,
  projectLimited,
  capabilities,
}: {
  userCode: string;
  requestedAt: string;
  email: string;
  organizationId: string;
  organizationName: string;
  projects: readonly { id: string; name: string }[];
  selectedProjectId: string | null;
  projectLimited: boolean;
  capabilities: readonly string[] | null;
}) {
  const [pending, setPending] = useState<Decision | null>(null);
  const [done, setDone] = useState<Decision | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [projectId, setProjectId] = useState(selectedProjectId);
  const [typedCode, setTypedCode] = useState("");
  const confirmed = normalizeUserCode(typedCode) === normalizeUserCode(userCode);
  const [startedAgo] = useState(() => minutesAgo(requestedAt));
  const projectName = projects.find((project) => project.id === projectId)?.name ?? null;

  async function decide(decision: Decision) {
    setPending(decision);
    setError(null);
    try {
      const response = await fetch("/api/cli/device/approve", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          userCode,
          organizationId,
          decision,
          ...(projectId && !projectLimited ? { projectId } : {}),
        }),
      });
      const result = (await response.json().catch(() => ({}))) as { error?: string };
      if (!response.ok) throw new Error(result.error ?? "Could not complete the sign-in.");
      setDone(decision);
    } catch (requestError) {
      setError(
        requestError instanceof Error ? requestError.message : "Could not complete the sign-in.",
      );
    } finally {
      setPending(null);
    }
  }

  if (done) {
    return (
      <div className="mx-auto w-full max-w-[400px] bg-bg/90 p-7">
        <CircleCheck className="size-5 text-accent" />
        <div className="mt-5">
          <PageHeading title={done === "approve" ? "CLI signed in" : "Sign-in denied"} />
        </div>
        <p className="mt-2 text-base leading-relaxed text-muted-foreground">
          {done === "approve"
            ? "Return to your terminal. You can revoke this sign-in any time in Settings › Account."
            : "The CLI was not signed in. You can close this page."}
        </p>
      </div>
    );
  }

  return (
    <div className="mx-auto w-full max-w-[400px] bg-bg/90 p-7">
      <Terminal className="size-5 text-accent" />
      <div className="mt-5">
        <PageHeading title="Approve hypequery CLI sign-in" />
      </div>
      <p className="mt-2 text-base leading-relaxed text-muted-foreground">
        Sign a CLI in to <span className="font-medium text-foreground">{organizationName}</span> as
        you. Only approve a sign-in you started yourself, from your own terminal. If someone sent
        you a link or a code, deny it.
      </p>
      <label className="mt-5 block text-base text-text-dim" htmlFor="device-code-confirm">
        Type the code shown in your terminal
      </label>
      <Input
        id="device-code-confirm"
        value={typedCode}
        onChange={(event) => setTypedCode(event.target.value)}
        autoComplete="off"
        autoCapitalize="characters"
        spellCheck={false}
        placeholder="XXXX-XXXX"
        disabled={pending !== null}
        className="mt-2 h-10 text-center font-mono text-xl tracking-[0.2em]"
      />
      <dl className="mt-5 border-y border-border py-4 text-base">
        <div className="flex items-center justify-between gap-4">
          <dt className="text-text-dim">Started</dt>
          <dd className="text-foreground">{startedAgo}</dd>
        </div>
        <div className="mt-3 flex items-center justify-between gap-4">
          <dt className="text-text-dim">Signed in as</dt>
          <dd className="truncate font-mono text-foreground">{email}</dd>
        </div>
        <div className="mt-3 flex items-center justify-between gap-4">
          <dt className="text-text-dim">{projectLimited ? "Only project" : "Project"}</dt>
          {!projectLimited && projects.length > 1 && projectId ? (
            <dd className="min-w-0">
              <Select value={projectId} onValueChange={setProjectId} disabled={pending !== null}>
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
            <dd className="truncate font-mono text-foreground">{projectName ?? "None yet"}</dd>
          )}
        </div>
        <div className="mt-3 flex items-start justify-between gap-4">
          <dt className="text-text-dim">Access</dt>
          <dd className="text-right text-foreground">
            {capabilities === null
              ? projectLimited
                ? "Your role, changing only this project"
                : "Your role, across the organisation"
              : capabilities.length === 0
                ? "None"
                : capabilities.join(" · ")}
          </dd>
        </div>
        <div className="mt-3 flex items-center justify-between gap-4">
          <dt className="text-text-dim">Expires</dt>
          <dd className="text-foreground">In 30 days</dd>
        </div>
      </dl>

      {error ? <ErrorNotice message={error} className="mt-5" /> : null}

      <Button
        type="button"
        onClick={() => decide("approve")}
        loading={pending === "approve"}
        loadingText="Approving…"
        disabled={pending !== null || !confirmed}
        className="mt-6 h-9 w-full rounded-md"
      >
        Approve
      </Button>
      <Button
        type="button"
        variant="ghost"
        onClick={() => decide("deny")}
        loading={pending === "deny"}
        loadingText="Denying…"
        disabled={pending !== null}
        className="mt-2 h-9 w-full rounded-md"
      >
        Deny
      </Button>
      <p className="mt-4 text-center text-base text-text-dim">
        Codes expire 10 minutes after the CLI shows them.
      </p>
    </div>
  );
}

function minutesAgo(iso: string) {
  const minutes = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 60_000));
  return minutes === 0
    ? "Less than a minute ago"
    : minutes === 1
      ? "1 minute ago"
      : `${minutes} minutes ago`;
}
