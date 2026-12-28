"use client";
import { useState } from "react";
import { TurnReply } from "@hypequery/embed/internal/ui";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { setupTables, storedSize } from "@/lib/semantic-draft/setup/setup";
import { tableNameOf } from "@hypequery/onboard-engine/table-ref";
import { isUploadDatabase } from "@/lib/uploads/upload-database";

const VISIBLE_TABLES = 8;
type SetupTable = ReturnType<typeof setupTables>[number];

/** Which tables to analyse, pre-ticked from the business description. */
export function SetupTablePicker({
  tables,
  chosen,
  onChange,
  onAnalyse,
  busy,
}: {
  tables: readonly SetupTable[];
  chosen: readonly string[];
  onChange: (tables: string[]) => void;
  onAnalyse: () => void;
  busy: boolean;
}) {
  const [showAll, setShowAll] = useState(false);
  // Earlier answers may name a table the app can't model; it isn't analysed.
  const picked = chosen.filter((name) =>
    tables.some((table) => table.name === name && !table.blocked),
  );
  const title = "Which tables do you want to report on?";
  const visible = showAll ? tables : tables.slice(0, VISIBLE_TABLES);
  // Several databases: a heading per database, tables by their own name under it.
  const grouped = new Set(tables.map((table) => table.database)).size > 1;
  const groups = grouped
    ? [...new Set(visible.map((table) => table.database))].map((database) => ({
        database,
        total: tables.filter((table) => table.database === database).length,
        tables: visible.filter((table) => table.database === database),
      }))
    : [{ database: null, total: tables.length, tables: visible }];
  return (
    <TurnReply>
      <section
        aria-label={title}
        className="hq-rise space-y-3 rounded-xl border border-border bg-card p-4 text-base"
      >
        <h3 className="font-medium">{title}</h3>
        <p className="text-muted-foreground">
          I&apos;ve ticked the ones that match what you described.
        </p>
        <fieldset className="overflow-hidden rounded-lg border border-border">
          <legend className="sr-only">Tables to report on</legend>
          {groups.map((group) => (
            <div
              key={group.database ?? ""}
              role={group.database ? "group" : undefined}
              aria-label={group.database ? `Database ${group.database}` : undefined}
            >
              {group.database ? (
                <p className="flex items-center justify-between border-b border-border/60 bg-muted/40 px-3 py-1.5 text-base font-medium">
                  <code className="font-mono">{group.database}</code>
                  <span className="font-normal text-muted-foreground">
                    {group.total} table{group.total === 1 ? "" : "s"}
                  </span>
                </p>
              ) : null}
              {group.tables.map((table) => (
                <label
                  key={table.name}
                  className={`flex items-center gap-3 border-b border-border/60 px-3 py-2 text-base last:border-b-0 ${table.blocked ? "text-muted-foreground" : "cursor-pointer"}`}
                >
                  <Checkbox
                    disabled={Boolean(table.blocked)}
                    checked={picked.includes(table.name)}
                    onChange={(event) =>
                      onChange(
                        event.target.checked
                          ? [...picked, table.name]
                          : picked.filter((name) => name !== table.name),
                      )
                    }
                  />
                  <span className="min-w-0">
                    <code className="block truncate font-mono">
                      {grouped ? tableNameOf(table.name) : table.name}
                    </code>
                    {table.blocked ? (
                      <span className="block text-base">
                        Can&apos;t model yet: it {table.blocked}.
                      </span>
                    ) : null}
                  </span>
                  <span className="ml-auto shrink-0 text-base text-muted-foreground">
                    {[
                      table.rows === undefined ? null : `${table.rows.toLocaleString()} rows`,
                      table.bytes === undefined ? null : storedSize(table.bytes),
                      // An uploaded file's storage engine is ours, not something its owner chose.
                      isUploadDatabase(table.database) ? null : table.engine,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </span>
                </label>
              ))}
            </div>
          ))}
          {tables.length > VISIBLE_TABLES && !showAll ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="w-full justify-start px-3 text-muted-foreground"
              onClick={() => setShowAll(true)}
            >
              + {tables.length - VISIBLE_TABLES} more tables
            </Button>
          ) : null}
        </fieldset>
        <Button type="button" size="sm" disabled={!picked.length || busy} onClick={onAnalyse}>
          Analyse {picked.length} table{picked.length === 1 ? "" : "s"}
        </Button>
      </section>
    </TurnReply>
  );
}
