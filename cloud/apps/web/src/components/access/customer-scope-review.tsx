"use client";
import { useCallback, useEffect, useState } from "react";
import { RiArrowDownSLine as Chevron } from "@remixicon/react";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { errorMessage } from "@/lib/client/error-message";
import { requestJson } from "@/lib/client/fetch";
import { plural } from "@/lib/text/format";
import { cn } from "@/lib/utils";
import { AgentPrompt } from "@/components/ui/agent-prompt";
import { CopyableCodeBlock } from "@/components/ui/copyable-code-block";
import { useDraftHandoff } from "@/components/assistant/published/use-draft-handoff";
import {
  scopeInChatRequest,
  scopeInCodePrompt,
  scopeViaLinkPrompt,
} from "@/lib/onboarding/agent-prompts";
import type { DatasetCustomerScope } from "@/lib/customer-access/contract-customer-scope";
import { ErrorNotice } from "@/components/ui/error-notice";
import { HYPEQUERY_CLI_COMMAND } from "@/lib/code/cli";

const PATH = "/api/onboarding/customer-scope";

type ScopeState = {
  live: boolean;
  /** The model ships from the member's repository; otherwise it was built here, and changes in chat. */
  codeManaged: boolean;
  datasets: DatasetCustomerScope[];
  /** How many hold customers' rows without a tenant key. */
  unscoped: number;
};

/** One dataset's line: scoped, the same for everyone, or flagged with how to scope it. */
export function CustomerScopeRow({
  scope,
  chat,
}: {
  scope: DatasetCustomerScope;
  /** Opens a draft that asks the assistant to scope it; null when the model is managed in code. */
  chat: { starting: boolean; disabled: boolean; start: () => void } | null;
}) {
  const [fixing, setFixing] = useState(false);
  const flagged = scope.candidate !== null;
  return (
    <li className="space-y-2 px-3 py-1.5">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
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
      </div>
      {flagged && chat ? (
        <Button
          type="button"
          size="sm"
          loading={chat.starting}
          disabled={chat.disabled}
          onClick={chat.start}
        >
          Fix this in chat
        </Button>
      ) : scope.candidate !== null ? (
        <Collapsible open={fixing} onOpenChange={setFixing}>
          <CollapsibleTrigger asChild>
            <Button type="button" size="sm">
              Scope it in code
              <Chevron
                aria-hidden
                className={cn("size-4 transition-transform", fixing && "rotate-180")}
              />
            </Button>
          </CollapsibleTrigger>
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

function DatasetList({ state }: { state: ScopeState }) {
  const handoff = useDraftHandoff({ threadId: null, onHandoff: () => {} });
  const [handedOff, setHandedOff] = useState<string | null>(null);
  const startChat = (scope: DatasetCustomerScope, column: string) => {
    setHandedOff(scope.dataset);
    void handoff.start(
      scopeInChatRequest({ dataset: scope.dataset, column, via: scope.via ?? null }),
    );
  };
  return (
    <>
      <ul className="divide-y divide-border rounded-lg border border-border">
        {state.datasets.map((scope) => (
          <CustomerScopeRow
            key={scope.dataset}
            scope={scope}
            chat={
              state.codeManaged
                ? null
                : {
                    starting: handoff.starting && handedOff === scope.dataset,
                    disabled: handoff.starting,
                    start: () => {
                      if (scope.candidate !== null) startChat(scope, scope.candidate);
                    },
                  }
            }
          />
        ))}
      </ul>
      {handoff.error ? <ErrorNotice message={handoff.error} /> : null}
    </>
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
 * customer column but no tenant key. Those are scoped where the model is
 * managed: in a chat draft, or in the member's code. It warns and blocks nothing.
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
            <DatasetList state={state} />
          </CollapsibleContent>
        </Collapsible>
      ) : state?.datasets.length ? (
        <DatasetList state={state} />
      ) : null}
      {/* Re-reads the release once a flagged dataset is scoped and published. */}
      {state?.unscoped ? (
        <Button type="button" size="sm" variant="ghost" onClick={() => void load()}>
          Check again
        </Button>
      ) : null}
      {error ? <ErrorNotice message={error} onRetry={() => void load()} /> : null}
    </section>
  );
}
