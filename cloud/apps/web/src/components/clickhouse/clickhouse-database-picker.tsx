"use client";

import { useId, useState } from "react";
import { InfoTip } from "@/components/ui/info-tip";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import {
  addableDatabaseError,
  makeDefault,
  selectionSummary,
  toggleDatabase,
  type DatabaseSelection,
  type ListedDatabase,
} from "./database-selection";
import { ErrorNotice } from "@/components/ui/error-notice";

/**
 * The databases the tested user can see, with their table counts. The user
 * checks the ones the app may read and marks one as the default, which bare
 * dataset sources read.
 */
export function ClickHouseDatabasePicker({
  databases,
  selection,
  onChange,
  error,
  truncated = false,
  disabled = false,
}: {
  databases: readonly ListedDatabase[];
  selection: DatabaseSelection;
  onChange: (selection: DatabaseSelection) => void;
  /** Why the databases couldn't be listed; they can still be added by name. */
  error?: string;
  truncated?: boolean;
  disabled?: boolean;
}) {
  const id = useId();
  const [typed, setTyped] = useState("");
  const [typedError, setTypedError] = useState<string | null>(null);
  // Chosen but not listed: saved earlier, or added by name.
  const rows: Array<ListedDatabase & { listed: boolean }> = [
    ...databases.map((item) => ({ ...item, listed: true })),
    ...selection.databases
      .filter((name) => !databases.some((item) => item.name === name))
      .map((name) => ({ name, tables: 0, listed: false })),
  ];

  function add() {
    const name = typed.trim();
    const problem = addableDatabaseError(selection, name);
    setTypedError(problem);
    if (problem) return;
    onChange(toggleDatabase(selection, name));
    setTyped("");
  }

  return (
    <fieldset className="space-y-3" disabled={disabled}>
      <legend className="text-base font-medium">Databases</legend>
      <p className="text-base leading-relaxed text-muted-foreground">
        The default can&apos;t change once a release is live.{" "}
        <InfoTip about="databases" className="align-text-bottom">
          Choose the databases hypequery can read. Datasets in the default database use bare table
          names.
        </InfoTip>
      </p>
      {error ? (
        <ErrorNotice message={`Couldn't list databases: ${error} Add them by name below.`} />
      ) : null}
      {rows.length ? (
        <ul className="max-h-72 divide-y divide-border overflow-y-auto rounded-lg border border-border">
          {rows.map((row) => {
            const checked = selection.databases.includes(row.name);
            const isDefault = selection.database === row.name;
            const inputId = `${id}-${row.name}`;
            return (
              <li key={row.name} className="flex items-center gap-3 px-3 py-2.5 text-base">
                <Checkbox
                  id={inputId}
                  checked={checked}
                  onChange={() => onChange(toggleDatabase(selection, row.name))}
                />
                <label htmlFor={inputId} className="min-w-0 flex-1 cursor-pointer">
                  <span className="break-all font-mono text-foreground">{row.name}</span>
                  <span className="ml-2 text-base text-muted-foreground">
                    {row.listed
                      ? `${row.tables.toLocaleString("en-US")} ${row.tables === 1 ? "table" : "tables"}`
                      : "not listed for this user"}
                  </span>
                </label>
                {isDefault ? (
                  <span className="rounded-full bg-muted px-2 py-0.5 text-xs font-medium text-foreground">
                    Default
                  </span>
                ) : checked ? (
                  <Button
                    size="default"
                    type="button"
                    variant="ghost"
                    onClick={() => onChange(makeDefault(selection, row.name))}
                    className="h-6 px-1.5 text-xs text-text-dim hover:text-foreground"
                  >
                    Make default
                  </Button>
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : !error ? (
        <p className="text-base text-muted-foreground">
          This user can&apos;t see any databases. Add one by name below.
        </p>
      ) : null}
      {truncated ? (
        <p className="text-base text-muted-foreground">
          Only the first 200 databases are listed. Add others by name.
        </p>
      ) : null}
      <div className="flex gap-2">
        <Input
          aria-label="Add a database by name"
          placeholder="Add a database by name"
          value={typed}
          onChange={(event) => {
            setTyped(event.target.value);
            setTypedError(null);
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              add();
            }
          }}
          className="h-9 font-mono text-base"
        />
        <Button size="default" type="button" variant="outline" onClick={add} className="h-9 px-3">
          Add
        </Button>
      </div>
      {typedError ? <p className="text-base text-destructive">{typedError}</p> : null}
      <p role="status" className="text-base text-foreground">
        {selection.databases.length ? (
          <>
            {selectionSummary(selection, databases)}. Default:{" "}
            <code className="font-mono">{selection.database}</code>.
          </>
        ) : (
          "Choose at least one database."
        )}
      </p>
    </fieldset>
  );
}
