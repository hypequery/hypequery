"use client";

import { useEffect, useState } from "react";
import { CodeBlock } from "../../code-block";
import { ErrorNotice } from "../../error-notice";
import { Skeleton } from "../../skeleton";
import type { AnalysisTile, ChartDisplay } from "../lib/document";
import type { DashboardFilters } from "../lib/tile-query";
import { useDashboardSource, type TileSql, type TileSqlStatement } from "../source";
import { tileRunKey } from "../use-tile-result";

/** A parameter as a SQL literal reads: strings quoted, lists bracketed, null as NULL. */
export function sqlLiteral(value: unknown): string {
  if (value === null || value === undefined) return "NULL";
  if (typeof value === "string") return `'${value.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`;
  if (Array.isArray(value)) return `[${value.map(sqlLiteral).join(", ")}]`;
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

function Statement({ statement }: { statement: Pick<TileSqlStatement, "sql" | "parameters"> }) {
  return (
    <div className="space-y-2">
      <CodeBlock>
        <code className="language-sql">{statement.sql}</code>
      </CodeBlock>
      {statement.parameters.length > 0 ? (
        <dl
          aria-label="Parameters"
          className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-0.5 px-1 text-base"
          style={{ fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace" }}
        >
          {statement.parameters.map((value, index) => (
            <div key={index} className="contents">
              <dt className="text-muted-foreground">?{index + 1}</dt>
              <dd className="min-w-0 break-words text-foreground">{sqlLiteral(value)}</dd>
            </div>
          ))}
        </dl>
      ) : null}
    </div>
  );
}

/**
 * The SQL the database runs for the tile the preview shows, as the
 * executor planned it, every statement in the order the tile sends them.
 * Read only while shown; a draft that changes reads again once it settles.
 */
export function TileSqlView({
  tile,
  display,
  view,
}: {
  /** The settled draft; none while it can't run. */
  tile: AnalysisTile | null;
  display?: ChartDisplay | undefined;
  view?: DashboardFilters | undefined;
}) {
  const { compileTile } = useDashboardSource();
  const key = tile ? JSON.stringify([tileRunKey(tile), display ?? null, view ?? null]) : null;
  const [state, setState] = useState<
    | { readonly key: string; readonly sql: TileSql }
    | { readonly key: string; readonly error: string }
    | null
  >(null);

  useEffect(() => {
    if (!key || !tile || !compileTile) return;
    const controller = new AbortController();
    compileTile(
      tile,
      { kind: "preview", ...(display ? { display } : {}), ...(view ? { view } : {}) },
      controller.signal,
    ).then(
      (sql) => setState({ key, sql }),
      (error: unknown) => {
        if (controller.signal.aborted) return;
        setState({
          key,
          error: error instanceof Error ? error.message : "The SQL could not be read.",
        });
      },
    );
    return () => controller.abort();
    // `key` stands for the tile, display and view.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, compileTile]);

  if (!state || state.key !== key) {
    // The last statements stay, dimmed, until the new ones replace them.
    if (state && "sql" in state)
      return (
        <div aria-busy className="opacity-60 transition-opacity">
          <Statements sql={state.sql} />
        </div>
      );
    return (
      <div aria-busy aria-label="Loading SQL" className="space-y-2 py-1">
        <Skeleton className="h-4 w-1/3" />
        <Skeleton className="h-4 w-2/3" />
        <Skeleton className="h-4 w-1/2" />
        <Skeleton className="h-4 w-3/5" />
      </div>
    );
  }
  if ("error" in state) return <ErrorNotice message={state.error} />;
  return <Statements sql={state.sql} />;
}

function Statements({ sql }: { sql: TileSql }) {
  const many = sql.statements.length > 1;
  return (
    <div className="space-y-4">
      {sql.error ? <ErrorNotice message={sql.error} /> : null}
      {sql.statements.length === 0 && !sql.error ? (
        <p className="text-base text-muted-foreground">No query ran.</p>
      ) : null}
      {sql.statements.map((statement, index) => (
        <section
          key={index}
          aria-label={many ? `Query ${index + 1}` : "Query"}
          className="space-y-2"
        >
          {many ? (
            <h4 className="text-base font-medium text-muted-foreground">Query {index + 1}</h4>
          ) : null}
          {statement.preflight.map((check, at) => (
            <Statement key={`preflight-${at}`} statement={check} />
          ))}
          <Statement statement={statement} />
        </section>
      ))}
    </div>
  );
}
