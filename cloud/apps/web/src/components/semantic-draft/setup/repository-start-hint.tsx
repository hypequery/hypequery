"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import { RiCloseLine as Close, RiGitRepositoryLine as Repository } from "@remixicon/react";
import { IconButton } from "@/components/ui/button";

/**
 * The first screen's other way in (decision 0020 §7): nobody is asked "code or
 * UI?", so a member who already has a model in a repository sees the CLI here
 * and can leave the assistant. Deploying from code makes the project
 * code-owned; the CLI setup page shows the exact commands and the live status.
 * A project built from uploaded files has no repository to start from, so it
 * shows nothing; nor does anything until the connection's origin is known.
 */
export function RepositoryStartHint() {
  const [dismissed, setDismissed] = useState(false);
  const [origin, setOrigin] = useState<string | null | undefined>(undefined);
  useEffect(() => {
    let active = true;
    void fetch("/api/clickhouse/connection", { cache: "no-store" })
      .then((response) => (response.ok ? response.json() : null))
      .then((body: { connection?: { origin?: string } } | null) => {
        if (active) setOrigin(body?.connection?.origin ?? null);
      })
      .catch(() => {
        if (active) setOrigin(null);
      });
    return () => {
      active = false;
    };
  }, []);
  if (dismissed || origin === undefined || origin === "upload") return null;
  return (
    <section
      aria-label="Start in your repository"
      className="flex shrink-0 items-center gap-3 border-b border-border bg-card px-4 py-2 text-base"
    >
      <Repository aria-hidden className="size-4 shrink-0 text-text-dim" />
      <span className="min-w-0">
        <span className="font-medium">Already have a model in your repository?</span>
        <span className="text-muted-foreground">
          {" "}
          · Deploy it with <code className="font-mono text-base">npx hypequery deploy</code>.{" "}
        </span>
        <Link
          href="/onboarding/datasets"
          className="whitespace-nowrap underline decoration-border-strong underline-offset-4 hover:text-foreground"
        >
          Set up with the CLI
        </Link>
      </span>
      <IconButton
        type="button"
        variant="ghost"
        tooltip="Dismiss"
        className="ml-auto size-7 shrink-0"
        onClick={() => setDismissed(true)}
      >
        <Close aria-hidden className="size-4" />
      </IconButton>
    </section>
  );
}
