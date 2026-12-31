"use client";
import { useCallback, useEffect, useState } from "react";
import { RiArrowDownSLine as Chevron } from "@remixicon/react";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { errorMessage } from "@/lib/client/error-message";
import { requestJson } from "@/lib/client/fetch";
import { plural } from "@/lib/text/format";
import { cn } from "@/lib/utils";
import type { DatasetCustomerScope } from "@/lib/customer-access/contract-customer-scope";
import { ErrorNotice } from "@/components/ui/error-notice";

const PATH = "/api/onboarding/customer-scope";

type ScopeState = {
  live: boolean;
  datasets: DatasetCustomerScope[];
  /** How many hold customers' rows without a tenant key. */
  unscoped: number;
};

/** One dataset's line: scoped, the same for everyone, or a warning that it isn't scoped. */
function CustomerScopeRow({ scope }: { scope: DatasetCustomerScope }) {
  const flagged = scope.candidate !== null;
  return (
    <li className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 px-3 py-1.5">
      <code className="font-mono text-base">{scope.dataset}</code>
      <span className={flagged ? "text-base text-draft" : "text-base text-muted-foreground"}>
        {scope.scoped
          ? `Each customer sees only their rows${scope.scopedBy ? ` (by ${scope.scopedBy})` : ""}`
          : flagged
            ? scope.via
              ? `Every customer's rows are readable (belongs to ${scope.via.dataset} by ${scope.candidate})`
              : `Every customer's rows are readable (${scope.candidate} isn't used)`
            : "Shared with every customer"}
      </span>
    </li>
  );
}

function DatasetList({ datasets }: { datasets: readonly DatasetCustomerScope[] }) {
  return (
    <ul className="divide-y divide-border rounded-lg border border-border">
      {datasets.map((scope) => (
        <CustomerScopeRow key={scope.dataset} scope={scope} />
      ))}
    </ul>
  );
}

/** "5 datasets show each customer only their rows; 6 are the same for everyone." */
function settledSummary(datasets: readonly DatasetCustomerScope[]) {
  if (!datasets.length) return "No datasets are published.";
  const scoped = datasets.filter((scope) => scope.scoped).length;
  const shared = datasets.length - scoped;
  const parts = [
    scoped
      ? `${plural(scoped, "dataset")} show${scoped === 1 ? "s" : ""} each customer only their rows`
      : null,
    shared
      ? `${plural(shared, "dataset")} ${shared === 1 ? "is" : "are"} the same for everyone`
      : null,
  ].filter(Boolean);
  return `${parts.join("; ")}.`;
}

/**
 * Which live datasets show each customer only their rows, and which have a
 * customer column but no tenant key. It only says so; the page's warning links to
 * how to set one.
 */
export function CustomerScopeReview({
  release,
  onLoaded,
  className = "mt-6 space-y-3 rounded-xl border border-border p-4",
  titled = true,
}: {
  /** False where the surrounding step already carries the title. */
  titled?: boolean;
  /** The live release; nothing to review before one, and a new one is reviewed afresh. */
  release: string | null;
  /** How many datasets hold customers' rows without a tenant key; null when they can't be read. */
  onLoaded: (unscoped: number | null) => void;
  /** Its frame; Customer access draws its own around it. */
  className?: string;
}) {
  const live = release !== null;
  const [state, setState] = useState<ScopeState | null>(null);
  const [error, setError] = useState<string | null>(null);
  // All scoped, the list folds to a count: it's reference, not a task.
  const [listOpen, setListOpen] = useState(false);
  const load = useCallback(async () => {
    setError(null);
    try {
      const loaded = await requestJson<ScopeState>(PATH);
      setState(loaded);
      onLoaded(loaded.unscoped);
    } catch (failure) {
      setError(errorMessage(failure, "Could not load customer access."));
      onLoaded(null);
    }
  }, [onLoaded]);
  useEffect(() => {
    if (release === null) return;
    const timer = window.setTimeout(() => void load(), 0);
    return () => window.clearTimeout(timer);
  }, [release, load]);
  if (!live || (!state && !error)) return null;
  return (
    <section aria-label="Which data is per customer" className={className}>
      <div className="space-y-1">
        {titled ? (
          <p className="text-base font-medium">Which data does each customer see?</p>
        ) : null}
        {state && !state.unscoped ? (
          <p className="text-base text-muted-foreground">{settledSummary(state.datasets)}</p>
        ) : null}
      </div>
      {state?.datasets.length && !state.unscoped ? (
        // The list is reference, a click away, grouped under its button.
        <Collapsible open={listOpen} onOpenChange={setListOpen} className="space-y-3">
          <CollapsibleTrigger asChild>
            <Button type="button" size="sm" variant="outline">
              {listOpen ? "Hide datasets" : "Show datasets"}
              <Chevron
                aria-hidden
                className={cn("size-4 transition-transform", listOpen && "rotate-180")}
              />
            </Button>
          </CollapsibleTrigger>
          <CollapsibleContent className="ml-1 border-l-2 border-border pl-5">
            <DatasetList datasets={state.datasets} />
          </CollapsibleContent>
        </Collapsible>
      ) : state?.datasets.length ? (
        <DatasetList datasets={state.datasets} />
      ) : null}
      {error ? <ErrorNotice message={error} onRetry={() => void load()} /> : null}
    </section>
  );
}
