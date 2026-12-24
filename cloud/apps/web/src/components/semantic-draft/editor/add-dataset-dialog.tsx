"use client";
import { useMemo, useState } from "react";
import { RiAddLine as Plus } from "@remixicon/react";
import type { DiscoveredSchema } from "@hypequery/onboard-engine/introspection";
import { tableNameOf } from "@hypequery/onboard-engine/table-ref";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { setupTables, storedSize } from "@/lib/semantic-draft/setup/setup";
import { suggestDatasetName } from "@/lib/semantic-draft/edits/dataset-lifecycle";
import { cn } from "@/lib/utils";

/** "+ Add dataset": choose a table, name the dataset, and it starts with suggested fields. */
export function AddDatasetDialog({
  schema,
  datasetNames,
  disabled,
  error,
  onAdd,
}: {
  schema: DiscoveredSchema;
  datasetNames: readonly string[];
  disabled: boolean;
  /** Why the last attempt failed, e.g. the name is taken. */
  error?: string | null;
  /** Resolves once the dataset is saved; the dialog closes then. */
  onAdd: (table: string, name: string) => Promise<boolean>;
}) {
  const [open, setOpen] = useState(false);
  const [table, setTable] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [query, setQuery] = useState("");
  const [working, setWorking] = useState(false);
  const tables = useMemo(() => setupTables(schema), [schema]);
  const visible = tables.filter((item) =>
    item.name.toLowerCase().includes(query.trim().toLowerCase()),
  );
  const choose = (next: string) => {
    setTable(next);
    setName(suggestDatasetName(next, datasetNames));
  };
  const submit = async () => {
    if (!table || !name || working) return;
    setWorking(true);
    try {
      if (await onAdd(table, name)) {
        setOpen(false);
        setTable(null);
        setQuery("");
      }
    } finally {
      setWorking(false);
    }
  };
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="w-full justify-start gap-1.5 text-muted-foreground"
          disabled={disabled}
        >
          <Plus aria-hidden className="size-3.5" />
          Add dataset
        </Button>
      </DialogTrigger>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle className="pr-6 text-lg">Add a dataset</DialogTitle>
          <DialogDescription>
            Pick a table. It starts with a row count and the measures and dimensions its columns
            suggest; change anything afterwards.
          </DialogDescription>
        </DialogHeader>
        <Input
          aria-label="Search tables"
          placeholder="Search tables…"
          className="h-8 px-2 text-base"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
        <ul
          aria-label="Tables"
          className="max-h-64 divide-y divide-border overflow-auto rounded-lg border border-border"
        >
          {visible.map((item) => (
            <li key={item.name}>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                aria-pressed={table === item.name}
                disabled={Boolean(item.blocked)}
                onClick={() => choose(item.name)}
                className={cn(
                  "h-auto w-full justify-start gap-3 px-3 py-2 text-left text-base font-normal disabled:cursor-not-allowed disabled:text-muted-foreground",
                  table === item.name && "bg-accent-soft/40",
                )}
              >
                <code className="min-w-0 flex-1 truncate font-mono">{item.name}</code>
                <span className="shrink-0 text-text-dim">
                  {item.blocked
                    ? `Can't model yet: ${item.blocked}`
                    : [
                        item.rows === undefined ? null : `${item.rows.toLocaleString()} rows`,
                        item.bytes === undefined ? null : storedSize(item.bytes),
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                </span>
              </Button>
            </li>
          ))}
          {!visible.length ? (
            <li className="px-3 py-3 text-base text-muted-foreground">No matching tables.</li>
          ) : null}
        </ul>
        {table ? (
          <label className="block space-y-1 text-base">
            <span className="font-medium">Dataset name</span>
            <Input
              value={name}
              className="h-8 px-2 font-mono text-base"
              onChange={(event) => setName(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") void submit();
              }}
            />
            <span className="block text-muted-foreground">
              Reads <code className="font-mono">{tableNameOf(table)}</code>.
            </span>
          </label>
        ) : null}
        {error ? (
          <p role="alert" className="text-base text-destructive">
            {error}
          </p>
        ) : null}
        <div className="flex justify-end gap-2">
          <Button type="button" size="sm" variant="outline" onClick={() => setOpen(false)}>
            Cancel
          </Button>
          <Button type="button" size="sm" disabled={!table || !name || working} onClick={submit}>
            {working ? "Adding…" : "Add dataset"}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
