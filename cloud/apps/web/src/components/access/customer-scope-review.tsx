"use client";
import { useCallback, useEffect, useState } from "react";
import { RiArrowDownSLine as Chevron } from "@remixicon/react";
import { Button } from "@/components/ui/button";
import { Callout } from "@/components/ui/callout";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { errorMessage } from "@/lib/client/error-message";
import { requestJson, withJson } from "@/lib/client/fetch";
import { useAsyncAction } from "@/lib/client/use-async-action";
import { plural } from "@/lib/text/format";
import { cn } from "@/lib/utils";
import { AgentPrompt } from "@/components/ui/agent-prompt";
import { CopyableCodeBlock } from "@/components/ui/copyable-code-block";
import { scopeInCodePrompt, scopeViaLinkPrompt } from "@/lib/onboarding/agent-prompts";
import type { DatasetCustomerScope } from "@/lib/customer-access/contract-customer-scope";
import { ErrorNotice } from "@/components/ui/error-notice";
import { HYPEQUERY_CLI_COMMAND } from "@/lib/code/cli";

const PATH = "/api/onboarding/customer-scope";

type ScopeState = { live: boolean; datasets: DatasetCustomerScope[]; unsettled: number };

/** One dataset's line: scoped, shared on purpose, or flagged with both ways to settle it. */
export function CustomerScopeRow({
  scope,
  busy,
  onShared,
}: {
  scope: DatasetCustomerScope;
  busy: boolean;
  onShared: () => void;
}) {
  const [fixing, setFixing] = useState(false);
  const flagged = scope.candidate !== null && !scope.shared;
  return (
    <li className="space-y-2 px-3 py-1.5">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
        <code className="font-mono text-base">{scope.dataset}</code>
        <span className={flagged ? "text-base text-draft" : "text-base text-muted-foreground"}>
          {scope.scoped
            ? `Each customer sees only their rows${scope.scopedBy ? ` (by ${scope.scopedBy})` : ""}`
            : scope.shared
              ? "Shared with every customer, confirmed"
              : flagged
                ? scope.via
                  ? `Every customer's rows are readable (belongs to ${scope.via.dataset} by ${scope.candidate})`
                  : `Every customer's rows are readable (${scope.candidate} isn't used)`
                : "Shared with every customer"}
        </span>
      </div>
      {scope.candidate !== null && flagged ? (
        <Collapsible open={fixing} onOpenChange={setFixing}>
          <div className="flex flex-wrap gap-2">
            <CollapsibleTrigger asChild>
              <Button type="button" size="sm" disabled={busy}>
                Scope it in code
                <Chevron
                  aria-hidden
                  className={cn("size-4 transition-transform", fixing && "rotate-180")}
                />
              </Button>
            </CollapsibleTrigger>
            <Button type="button" size="sm" variant="outline" loading={busy} onClick={onShared}>
              It&apos;s shared on purpose
            </Button>
          </div>
          <CollapsibleContent>
            {/* Padding, not a margin on the content: the height it opens to leaves margins out. */}
            <div className="space-y-2 pt-2">
              {scope.via ? (
                // No customer column to name yet: the dataset needs one from what it belongs to first.
                <AgentPrompt
                  prompt={scopeViaLinkPrompt({
                    dataset: scope.dataset,
                    key: scope.candidate,
                    via: scope.via.dataset,
                    customerColumn: scope.via.customerColumn,
                  })}
                />
              ) : (
                <>
                  <CopyableCodeBlock
                    label={`Add to the ${scope.dataset} dataset`}
                    language="typescript"
                    code={`tenantKey: '${scope.candidate}',`}
                  />
                  <CopyableCodeBlock
                    label="Then deploy again"
                    language="shell"
                    code={`${HYPEQUERY_CLI_COMMAND} deploy analytics/cloud.ts`}
                  />
                  <AgentPrompt
                    prompt={scopeInCodePrompt({ dataset: scope.dataset, column: scope.candidate })}
                  />
                </>
              )}
            </div>
          </CollapsibleContent>
        </Collapsible>
      ) : null}
    </li>
  );
}

function DatasetList({
  state,
  busy,
  onShared,
}: {
  state: ScopeState;
  busy: (dataset: string) => boolean;
  onShared: (dataset: string) => Promise<unknown>;
}) {
  return (
    <ul className="divide-y divide-border rounded-lg border border-border">
      {state.datasets.map((scope) => (
        <CustomerScopeRow
          key={scope.dataset}
          scope={scope}
          busy={busy(scope.dataset)}
          onShared={() => void onShared(scope.dataset)}
        />
      ))}
    </ul>
  );
}

/** "5 datasets show each customer only their rows; 6 are the same for everyone." */
function settledSummary(datasets: readonly DatasetCustomerScope[]) {
  if (!datasets.length) return "Every dataset is scoped to each customer or confirmed as shared.";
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
 * Code projects never see setup's customer question, so after deploy
 * each dataset with a customer column but no tenant key must be scoped in
 * code or confirmed as shared before onboarding finishes.
 */
export function CustomerScopeReview({
  release,
  onSettledChange,
  className = "mt-6 space-y-3 rounded-xl border border-border p-4",
  titled = true,
}: {
  /** False where the surrounding step already carries the title. */
  titled?: boolean;
  /** The live release; nothing to review before one, and a new one is reviewed afresh. */
  release: string | null;
  onSettledChange: (settled: boolean) => void;
  /** Its frame; Customer access draws its own around it. */
  className?: string;
}) {
  const live = release !== null;
  const [state, setState] = useState<ScopeState | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const confirming = useAsyncAction({ fallback: "Could not save that choice." });
  const error = loadError ?? confirming.error;
  // Settled when it first loads, the list folds to a count: it's reference, not a task.
  // Settled here, it stays open, so the row just confirmed doesn't vanish.
  const [arrivedSettled, setArrivedSettled] = useState<boolean | null>(null);
  const [listOpen, setListOpen] = useState(false);
  const apply = useCallback(
    (result: ScopeState) => {
      setState(result);
      setArrivedSettled((arrived) => arrived ?? result.unsettled === 0);
      onSettledChange(result.live && result.unsettled === 0);
    },
    [onSettledChange],
  );
  const load = useCallback(async () => {
    setLoadError(null);
    try {
      apply(await requestJson<ScopeState>(PATH));
    } catch (failure) {
      setLoadError(errorMessage(failure, "Could not load customer access."));
      // Unknown counts as unsettled, so whoever waits on the answer isn't left waiting.
      onSettledChange(false);
    }
  }, [apply, onSettledChange]);
  useEffect(() => {
    if (release === null) return;
    const timer = window.setTimeout(() => void load(), 0);
    return () => window.clearTimeout(timer);
  }, [release, load]);
  if (!live || (!state && !error)) return null;
  const confirm = (dataset: string) =>
    confirming.run(
      async () => apply(await requestJson<ScopeState>(PATH, withJson("POST", { dataset }))),
      { key: dataset },
    );
  const retry = () => {
    confirming.reset();
    void load();
  };
  return (
    <section aria-label="Which data is per customer" className={className}>
      <div className="space-y-1">
        {titled ? (
          <p className="text-base font-medium">Which data does each customer see?</p>
        ) : null}
        {state?.unsettled ? (
          <Callout variant="warning">
            {`${state.unsettled} dataset${state.unsettled === 1 ? " holds" : "s hold"} customers' rows but no tenant key, so any API key reads every customer's rows. Scope it, or confirm it's shared.`}
          </Callout>
        ) : state ? (
          <p className="text-base text-muted-foreground">{settledSummary(state.datasets)}</p>
        ) : null}
      </div>
      {state?.datasets.length && !state.unsettled && arrivedSettled ? (
        // Settled when the page loaded: the list is reference, a click away, grouped under its button.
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
            <DatasetList state={state} busy={confirming.isRunning} onShared={confirm} />
          </CollapsibleContent>
        </Collapsible>
      ) : state?.datasets.length ? (
        <DatasetList state={state} busy={confirming.isRunning} onShared={confirm} />
      ) : null}
      {/* Re-reads the release once a flagged dataset is scoped in code and deployed. */}
      {state?.unsettled ? (
        <Button type="button" size="sm" variant="ghost" onClick={retry}>
          Check again
        </Button>
      ) : null}
      {error ? <ErrorNotice message={error} onRetry={retry} /> : null}
    </section>
  );
}
