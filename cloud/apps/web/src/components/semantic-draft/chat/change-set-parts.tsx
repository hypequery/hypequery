"use client";
import { type ReactNode } from "react";
import type { ProtocolDeploymentContractAnyVersion } from "@hypequery/protocol";
import { RiAddLine as Plus, RiPencilLine as Pencil } from "@remixicon/react";
import { IconButton } from "@/components/ui/button";
import { type ChangeRow } from "@/lib/semantic-draft/review/change-set";
import { cn } from "@/lib/utils";
import type { DraftWorkingCopy } from "../use-draft-working-copy";
import type { DraftState } from "@/lib/semantic-draft/draft-state";

export type Contract = ProtocolDeploymentContractAnyVersion;

const BADGES = {
  added: { symbol: "+", label: "Added", className: "bg-success text-white" },
  modified: { symbol: "~", label: "Changed", className: "bg-draft text-white" },
  removed: { symbol: "−", label: "Removed", className: "bg-destructive text-white" },
} as const;

/**
 * Applies a save's result to the newest state, not the one the save started
 * from, so chat events that arrived meanwhile are not rolled back.
 */
export function mergeSaved(model: DraftWorkingCopy, saved: DraftState) {
  model.setState((current) =>
    current && current.deploymentDraftId === saved.deploymentDraftId
      ? {
          ...current,
          draft: saved.draft,
          revision: saved.revision,
          draftIdentity: saved.draftIdentity,
          gates: saved.gates,
        }
      : current,
  );
}

export function Badge({ change }: { change: ChangeRow["change"] }) {
  const badge = BADGES[change];
  return (
    <span
      title={badge.label}
      className={cn(
        "inline-flex size-5 shrink-0 items-center justify-center rounded font-mono text-base leading-none",
        badge.className,
      )}
    >
      <span aria-hidden>{badge.symbol}</span>
      <span className="sr-only">{badge.label}</span>
    </span>
  );
}

/** Card frame: header with the datasets and status, rows, and a footer. */
export function ChangeSetFrame({
  rows,
  status,
  muted = false,
  children,
  footer,
}: {
  rows: readonly ChangeRow[];
  status: ReactNode;
  muted?: boolean;
  children?: ReactNode;
  footer?: ReactNode;
}) {
  const datasets = [...new Set(rows.map((row) => row.dataset))];
  return (
    <section
      data-slot="change-set"
      aria-label={`Change set${datasets.length ? `: ${datasets.join(", ")}` : ""}`}
      className={cn(
        "overflow-hidden rounded-xl border bg-card",
        muted ? "border-border" : "border-accent-hi",
      )}
    >
      <header
        className={cn(
          "flex flex-wrap items-center gap-2.5 px-3.5 py-2.5",
          children ? "border-b" : "",
          muted ? "border-border" : "border-accent/15 bg-accent-soft",
        )}
      >
        <Plus
          aria-hidden
          className={cn("size-4", muted ? "text-muted-foreground" : "text-accent")}
        />
        <h3 className={cn("text-base font-semibold", muted && "text-muted-foreground")}>
          Change set{datasets.length ? ` · ${datasets.join(", ")}` : ""}
        </h3>
        <span className="ml-auto inline-flex items-center gap-1 text-base">{status}</span>
      </header>
      {children}
      {footer ? (
        <footer className="flex flex-wrap items-center gap-2 border-t border-border/60 px-3.5 py-2.5">
          {footer}
        </footer>
      ) : null}
    </section>
  );
}

export function RowLine({
  row,
  lead,
  actions,
  dimmed = false,
}: {
  row: ChangeRow;
  lead?: ReactNode;
  actions?: ReactNode;
  dimmed?: boolean;
}) {
  return (
    <div
      className={cn(
        "flex items-center gap-2.5 py-1.5 pl-3.5 pr-2 text-base",
        dimmed && "opacity-55",
      )}
    >
      {lead}
      <Badge change={row.change} />
      <span className="hidden w-[92px] shrink-0 text-muted-foreground sm:inline">{row.kind}</span>
      <code
        className={cn("min-w-0 truncate font-mono text-base font-medium", dimmed && "line-through")}
      >
        {row.title}
      </code>
      <span
        title={row.detail}
        className="ml-auto hidden min-w-0 max-w-[45%] truncate font-mono text-base text-muted-foreground md:inline"
      >
        {row.detail}
      </span>
      <span className="ml-auto flex shrink-0 md:ml-0">{actions}</span>
    </div>
  );
}

export function EditButton({
  row,
  disabled,
  onClick,
}: {
  row: ChangeRow;
  disabled: boolean;
  onClick: () => void;
}) {
  if (row.item !== "measure" || row.change === "removed") return null;
  return (
    <IconButton
      type="button"
      variant="ghost"
      className="size-[30px] text-muted-foreground"
      tooltip={`Edit ${row.name}`}
      disabled={disabled}
      onClick={onClick}
    >
      <Pencil className="size-[13px]" />
    </IconButton>
  );
}

/** Errors in gates 1–2 (protocol and schema): what "compiles" means on the card. */
export function compileErrors(model: DraftWorkingCopy) {
  return compileErrorMessages(model).length;
}

/** What the draft's static checks report, so a count is never all the member sees. */
export function compileErrorMessages(model: DraftWorkingCopy): string[] {
  return (model.state?.gates ?? [])
    .filter((gate) => gate.gate === "protocol" || gate.gate === "schema")
    .flatMap((gate) => gate.issues.map((issue) => issue.message));
}
