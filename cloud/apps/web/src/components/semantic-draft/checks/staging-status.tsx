"use client";
import {
  RiCheckLine as Check,
  RiErrorWarningLine as Warning,
  RiLoader4Line as Spinner,
} from "@remixicon/react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import type { GateResult } from "@/lib/semantic-draft/checks/gate-types";
import { FailingChecksList } from "./failing-checks";
import type { StagingStatus } from "./use-auto-staging";

/** Where staging is, after "Saved": shared by the draft chat and the Data Model. */
export function StagingStatusLabel({
  status,
  failing = [],
  contract,
}: {
  status: StagingStatus;
  /** The failing checks, so "N checks failing" can open what each one found. */
  failing?: readonly GateResult[];
  contract?: unknown;
}) {
  if (status.kind === "idle") return null;
  if (status.kind === "failing" && failing.length)
    return (
      <Popover>
        <PopoverTrigger
          data-slot="staging-status"
          className="inline-flex items-center gap-1 rounded-sm text-base text-text-dim underline decoration-dotted underline-offset-2 hover:text-foreground"
        >
          <Warning aria-hidden className="size-3.5 text-draft" />
          {status.count} check{status.count === 1 ? "" : "s"} failing
        </PopoverTrigger>
        <PopoverContent
          align="end"
          className="max-h-[60vh] w-[420px] max-w-[calc(100vw-2rem)] overflow-y-auto p-3 text-base"
        >
          <p className="mb-2 font-medium">
            Staging keeps the last passing version until these pass.
          </p>
          <FailingChecksList gates={failing} contract={contract} />
        </PopoverContent>
      </Popover>
    );
  return (
    <span
      data-slot="staging-status"
      className="inline-flex items-center gap-1 text-base text-text-dim"
      title="Staging is prepared after you save: every check runs, then the staging URL serves the draft."
    >
      {status.kind === "ready" ? (
        <>
          <Check aria-hidden className="size-3.5 text-success" />
          Staging ready
        </>
      ) : status.kind === "preparing" ? (
        <>
          <Spinner aria-hidden className="size-3.5 animate-spin motion-reduce:animate-none" />
          Preparing staging…
        </>
      ) : status.kind === "failing" ? (
        <>
          <Warning aria-hidden className="size-3.5 text-draft" />
          {status.count} check{status.count === 1 ? "" : "s"} failing
        </>
      ) : status.kind === "unreachable" ? (
        <>
          <Warning aria-hidden className="size-3.5 text-destructive" />
          Can&apos;t reach ClickHouse · retrying
        </>
      ) : status.kind === "unverified" ? (
        <span className="inline-flex items-center gap-1" title={status.reason}>
          <Warning aria-hidden className="size-3.5 text-draft" />
          {status.count} measure{status.count === 1 ? "" : "s"} unverified
        </span>
      ) : status.kind === "error" ? (
        <>
          <Warning aria-hidden className="size-3.5 text-destructive" />
          Couldn&apos;t prepare staging
        </>
      ) : (
        "Staging soon"
      )}
    </span>
  );
}
