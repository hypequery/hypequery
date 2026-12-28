"use client";
import { useState } from "react";
import Link from "next/link";
import { RiGitRepositoryLine as Repository } from "@remixicon/react";
import { requestJson } from "@/lib/client/fetch";
import { useLoaded } from "@/lib/client/use-loaded";
import { SetupBanner } from "./setup-banner";

/** Where the project's data comes from: its own ClickHouse, or uploaded files. */
const readOrigin = async () => {
  const { connection } = await requestJson<{ connection?: { origin?: string } | null }>(
    "/api/clickhouse/connection",
  );
  return connection?.origin ?? null;
};

/**
 * The first screen's other way in (decision 0020 §7): nobody is asked "code or
 * UI?", so a member who already has a model in a repository sees the CLI here
 * and can leave the assistant. Deploying from code makes the project
 * code-owned; the CLI setup page shows the exact commands and the live status.
 * A project built from uploaded files has no repository to start from, so it
 * shows nothing.
 */
export function RepositoryStartHint() {
  const [dismissed, setDismissed] = useState(false);
  const { data: origin, error } = useLoaded(readOrigin);
  // A failed read still shows it: the CLI needs nothing from the connection.
  if (dismissed || (origin === undefined && !error) || origin === "upload") return null;
  return (
    <SetupBanner
      label="Start in your repository"
      icon={<Repository aria-hidden className="size-4 shrink-0 text-text-dim" />}
      title="Already have a model in your repository?"
      onDismiss={() => setDismissed(true)}
    >
      Deploy it with <code className="font-mono text-base">npx hypequery deploy</code>.{" "}
      <Link
        href="/onboarding/datasets"
        className="whitespace-nowrap underline decoration-border-strong underline-offset-4 hover:text-foreground"
      >
        Set up with the CLI
      </Link>
    </SetupBanner>
  );
}
