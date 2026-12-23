"use client";
import { CopyableCodeBlock } from "@/components/ui/copyable-code-block";
import { DocumentSkeleton } from "@/components/ui/document-skeleton";
import { useEffect, useState } from "react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import type { HistoryConsent, QueryHistoryReport } from "@hypequery/onboard-engine/query-history";
import { useAsyncAction } from "@/lib/client/use-async-action";
import { draftFetch } from "@/lib/semantic-draft/client/fetch";
import { ErrorNotice } from "@/components/ui/error-notice";

/** Explicit consent; reading never happens on mount or when the checkbox changes. */
export function QueryHistoryPanel({ draftId }: { draftId?: string }) {
  const [consent, setConsent] = useState<HistoryConsent | null>(null);
  const [enabled, setEnabled] = useState(false);
  const [accounts, setAccounts] = useState("");
  const [canManage, setCanManage] = useState(false);
  const [report, setReport] = useState<QueryHistoryReport | null>(null);
  const [revision, setRevision] = useState<number | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  // Saving consent and inspecting are separate requests: neither ends the other's lock.
  const saving = useAsyncAction({ fallback: "Could not save consent." });
  const inspecting = useAsyncAction({ fallback: "Could not inspect queries." });
  const error = loadError ?? saving.error ?? inspecting.error;
  const [saved, setSaved] = useState(false);
  useEffect(() => {
    let active = true;
    async function load() {
      try {
        const response = await fetch("/api/clickhouse/query-history", { cache: "no-store" });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error);
        if (!active) return;
        setConsent(data.consent);
        setEnabled(data.consent.enabled);
        setAccounts(data.consent.serviceAccounts.join(", "));
        setCanManage(data.canManage);
        if (draftId) {
          const result = await draftFetch(draftId, "/api/semantic-draft/query-history", {
            cache: "no-store",
          });
          const body = await result.json();
          if (!result.ok) throw new Error(body.error);
          if (active) {
            setReport(body.report);
            setRevision(body.revision);
          }
        }
      } catch {
        if (active) setLoadError("Could not load query-history settings. Reload to try again.");
      }
    }
    void load();
    return () => {
      active = false;
    };
  }, [draftId]);
  function save(on: boolean = enabled) {
    if (!consent) return;
    setSaved(false);
    inspecting.reset();
    return saving.run(async () => {
      try {
        const response = await fetch("/api/clickhouse/query-history", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            enabled: on,
            expectedRevision: consent.revision,
            serviceAccounts: accounts
              .split(",")
              .map((name) => name.trim())
              .filter(Boolean),
          }),
        });
        const result = await response.json();
        if (!response.ok) throw new Error(result.error);
        setConsent(result.consent);
        setReport(null);
        setSaved(true);
        if (draftId) {
          const current = await draftFetch(draftId, "/api/semantic-draft/query-history", {
            cache: "no-store",
          });
          const body = await current.json();
          if (!current.ok) throw new Error(body.error);
          setRevision(body.revision);
        }
      } catch (failure) {
        setEnabled(consent.enabled);
        throw failure;
      }
    });
  }
  function inspect() {
    saving.reset();
    return inspecting.run(async () => {
      const response = await draftFetch(draftId, "/api/semantic-draft/query-history", {
        method: "POST",
        json: { revision },
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error);
      setReport(result.report);
      setRevision(result.revision);
    });
  }
  if (!consent && !error)
    return (
      <section aria-label="Query history">
        <DocumentSkeleton label="Loading query history" rows={2} />
      </section>
    );
  return (
    <section aria-label="Query history" className="space-y-4 text-base">
      <h4 className="text-lg font-semibold text-foreground">Learn from recent queries</h4>
      <p className="text-muted-foreground">
        While it sets up and edits your data model, the assistant can read the shape of up to 250
        recent SELECT queries on your database (from <code>system.query_log</code>) to see which
        tables, columns, filters and joins your team uses. Values are removed and queries touching
        personal data are dropped; the raw queries never reach it. It treats what it learns as hints
        to check, never as proof. Turning this off clears what was learned.
      </p>
      <label className="flex items-center gap-2">
        <Checkbox
          checked={enabled}
          disabled={!consent || !canManage || saving.running || inspecting.running}
          onChange={(event) => {
            setEnabled(event.target.checked);
            void save(event.target.checked);
          }}
        />
        Learn from recent queries
      </label>
      {!canManage && consent && <p>Ask an admin to change this setting.</p>}
      {saved && (
        <p role="status" className="text-muted-foreground">
          {enabled ? "On." : "Off. What was learned has been cleared."}
        </p>
      )}
      {draftId && (
        <Button
          size="sm"
          loading={inspecting.running}
          loadingText="Inspecting…"
          // Consent may be turning off: inspect once the save has answered.
          disabled={!consent?.enabled || revision === null || saving.running}
          onClick={() => void inspect()}
        >
          Inspect recent queries
        </Button>
      )}
      {error && <ErrorNotice message={error} />}
      {report && (
        <div className="space-y-3">
          <p>
            {report.status === "observed"
              ? `${report.scope.kept} supported queries retained from ${report.scope.inspected} inspected; ${report.scope.dropped} discarded.`
              : report.reason}
          </p>
          <p>
            Retention:{" "}
            {report.coverage.retention === "unknown" ? "unknown" : "at least 14 days observed"}.{" "}
            {report.scope.truncated
              ? "The bounded sample was truncated."
              : "Counts describe this sample only."}
          </p>
          {report.coverage.firstSeen && (
            <p>
              Observed window: {report.coverage.firstSeen} to {report.coverage.lastSeen}.
            </p>
          )}
          {report.usage.map((item) => (
            <p key={item.table}>
              {item.table}: {item.executions} sampled executions, {item.distinctUsers} distinct
              database accounts
              {item.serviceExecutions !== null
                ? `; ${item.serviceExecutions} declared service, ${item.otherExecutions} other`
                : "; service classification not configured"}
              . Columns:{" "}
              {item.columns.map((column) => `${column.column} (${column.executions})`).join(", ")}.
            </p>
          ))}
          {report.conventions.map((item) => (
            <p key={`${item.table}:${item.filter}`}>
              Observed filter: <code>{item.filter}</code> in {item.executions}/
              {item.inspectedExecutions} retained queries on {item.table}. Values are removed; this
              does not establish a shared business definition.
            </p>
          ))}
          {report.patterns.map((pattern) => (
            <details key={pattern.hash}>
              <summary>
                {pattern.executions} sampled executions · {pattern.tables.join(", ")}
              </summary>
              <CopyableCodeBlock label="Query shape" code={pattern.shape} language="sql" />
              {pattern.joins.map((join) => (
                <p key={`${join.left}:${join.right}`}>
                  Observed join: {join.left} = {join.right}. Unverified.
                </p>
              ))}
              {pattern.aggregates.length > 0 && <p>Aggregates: {pattern.aggregates.join(", ")}</p>}
            </details>
          ))}
          <p>
            Reload the draft before editing it after a scan.{" "}
            <Link
              href={draftId ? `/chat?draft=${encodeURIComponent(draftId)}` : "/chat"}
              className="underline"
            >
              Open current draft
            </Link>
          </p>
        </div>
      )}
    </section>
  );
}
