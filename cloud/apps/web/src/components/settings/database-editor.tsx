"use client";

import { useState } from "react";
import { ClickHouseDatabasePicker } from "@/components/clickhouse/clickhouse-database-picker";
import type { SavedConnection } from "@/components/clickhouse/clickhouse-connection-summary";
import {
  normalizeSelection,
  type DatabaseSelection,
  type ListedDatabase,
} from "@/components/clickhouse/database-selection";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { ErrorNotice } from "@/components/ui/error-notice";
import { requestJson, withJson } from "@/lib/client/fetch";
import { useAsyncAction } from "@/lib/client/use-async-action";
import { useLoaded } from "@/lib/client/use-loaded";

type Listing = {
  readonly databases: ListedDatabase[];
  readonly currentDatabase: string | null;
  readonly truncated?: boolean;
};

const PATH = "/api/clickhouse/connection/databases";
const NOTHING_LISTED: Listing = { databases: [], currentDatabase: null };
const readListing = () => requestJson<Listing>(PATH);

/**
 * Changes which databases the saved connection reads, with its stored
 * credential: no password to type again. Lists what its user can see, and
 * saves the new selection once the connection has answered with it.
 */
export function DatabaseEditor({
  connection,
  onSaved,
  onCancel,
}: {
  connection: SavedConnection;
  onSaved: (connection: SavedConnection) => void;
  onCancel: () => void;
}) {
  const { data, error: listError } = useLoaded(readListing, {
    fallback: "Could not list the databases.",
  });
  // The picker still takes a typed name when the list can't be read.
  const listing = data ?? (listError ? NOTHING_LISTED : null);
  const [selection, setSelection] = useState<DatabaseSelection>(() =>
    normalizeSelection({ database: connection.database, databases: connection.databases }),
  );
  const saving = useAsyncAction({ fallback: "Could not save." });

  const save = () =>
    saving.run(async () => {
      const { connection: saved } = await requestJson<{ connection: SavedConnection }>(
        PATH,
        withJson("PUT", selection),
      );
      onSaved(saved);
    });

  const unchanged =
    JSON.stringify(normalizeSelection(selection)) ===
    JSON.stringify(
      normalizeSelection({ database: connection.database, databases: connection.databases }),
    );
  return (
    <div className="space-y-4">
      {listing ? (
        <ClickHouseDatabasePicker
          databases={listing.databases}
          selection={selection}
          onChange={setSelection}
          {...(listError ? { error: listError } : {})}
          truncated={Boolean(listing.truncated)}
          disabled={saving.running}
        />
      ) : (
        <div role="status" aria-label="Listing databases" className="space-y-2">
          <Skeleton className="h-4 w-32" />
          <Skeleton className="h-9 w-full" />
          <Skeleton className="h-9 w-full" />
        </div>
      )}
      {saving.error ? <ErrorNotice message={saving.error} /> : null}
      <div className="flex justify-end gap-2">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={onCancel}
          disabled={saving.running}
        >
          Cancel
        </Button>
        <Button
          type="button"
          size="sm"
          loading={saving.running}
          loadingText="Checking and saving…"
          disabled={!selection.databases.length || unchanged}
          onClick={() => void save()}
        >
          Save databases
        </Button>
      </div>
    </div>
  );
}
