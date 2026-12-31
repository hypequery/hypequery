import Link from "next/link";
import { RiErrorWarningLine as AlertTriangle } from "@remixicon/react";

import { draftReviewHref } from "@/components/app/workspace-selection";
import { Button } from "@/components/ui/button";
import type { DraftBreakingWarning as Warning } from "@/lib/deployments/impact/draft-impact";
import { plural } from "@/lib/text/format";

function list(items: readonly string[], limit = 3) {
  const shown = items.slice(0, limit);
  const rest = items.length - shown.length;
  return rest > 0 ? `${shown.join(", ")} and ${rest} more` : shown.join(", ");
}

/**
 * "This draft breaks key X": the API keys and MCP clients that used
 * a field the draft breaks, with a way into Review before publishing.
 */
export function DraftBreakingWarning({ warning }: { warning: Warning }) {
  const fields = warning.fields.map((field) => field.label);
  const affected = warning.callers.length > 0;
  return (
    <section
      role={affected ? "alert" : "status"}
      aria-label="Breaking changes in this draft"
      className={
        affected
          ? "mx-3 mt-3 flex flex-col gap-3 rounded-lg border border-amber-500/40 bg-amber-500/5 p-3 text-base sm:flex-row sm:items-start"
          : "mx-3 mt-3 flex flex-col gap-3 rounded-lg border border-border bg-card p-3 text-base sm:flex-row sm:items-start"
      }
    >
      <AlertTriangle
        aria-hidden
        className={`size-4 shrink-0 ${affected ? "text-amber-600" : "text-muted-foreground"}`}
      />
      <div className="min-w-0 flex-1 space-y-1.5">
        {affected ? (
          <>
            <p className="font-semibold text-foreground">
              Draft <span className="font-mono">{warning.draftName}</span> breaks{" "}
              {list(warning.callers.map((caller) => caller.label))}
            </p>
            <ul className="space-y-1 text-muted-foreground">
              {warning.callers.slice(0, 5).map((caller) => (
                <li key={`${caller.actorKind}:${caller.actorId}`}>
                  <span className="font-medium text-foreground">{caller.label}</span>
                  {/* A member's grant is always MCP, and its label says so. */}
                  {caller.actorKind === "credential"
                    ? ` · ${caller.transports.map((transport) => transport.toUpperCase()).join(", ")}`
                    : null}
                  {" · "}
                  {caller.requests.toLocaleString()} request{caller.requests === 1 ? "" : "s"} using{" "}
                  <span className="font-mono">{list(caller.fields)}</span>
                </li>
              ))}
            </ul>
            <p className="text-muted-foreground">
              From Published requests in the last {plural(warning.days, "day")}, matched on the
              dataset, measures, dimensions and filters each request named.
              {warning.truncated ? " Only the most recent query shapes were checked." : ""}
            </p>
          </>
        ) : (
          <p className="text-muted-foreground">
            Draft <span className="font-mono">{warning.draftName}</span> has breaking changes (
            <span className="font-mono">{list(fields)}</span>), but no API key or MCP client used
            them on Published in the last {plural(warning.days, "day")}.
          </p>
        )}
      </div>
      <Button asChild size="sm" variant={affected ? "default" : "outline"} className="shrink-0">
        <Link href={draftReviewHref(warning.draftId)}>Review changes</Link>
      </Button>
    </section>
  );
}
