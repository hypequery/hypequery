"use client";

import { useEffect, useState } from "react";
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

type Listing = {
  readonly databases: ListedDatabase[];
  readonly currentDatabase: string | null;
  readonly truncated?: boolean;
};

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
  const [listing, setListing] = useState<Listing | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const [selection, setSelection] = useState<DatabaseSelection>(() =>
    normalizeSelection({ database: connection.database, databases: connection.databases }),
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    fetch("/api/clickhouse/connection/databases", { cache: "no-store" })
      .then(async (response) => {
        const body = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(body.error ?? "Could not list the databases.");
        if (active) setListing(body as Listing);
      })
      .catch((failure: unknown) => {
        if (!active) return;
        setListError(failure instanceof Error ? failure.message : "Could not list the databases.");
        setListing({ databases: [], currentDatabase: null });
      });
    return () => {
      active = false;
    };
  }, []);

  async function save() {
    setSaving(true);
    setError(null);
    try {
      const response = await fetch("/api/clickhouse/connection/databases", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(selection),
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok || !body.connection) throw new Error(body.error ?? "Could not save.");
      onSaved(body.connection as SavedConnection);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Could not save.");
    } finally {
      setSaving(false);
    }
  }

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
          disabled={saving}
        />
      ) : (
        <div role="status" aria-label="Listing databases" className="space-y-2">
          <Skeleton className="h-4 w-32" />
          <Skeleton className="h-9 w-full" />
          <Skeleton className="h-9 w-full" />
        </div>
      )}
      {error ? <ErrorNotice message={error} /> : null}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" size="sm" onClick={onCancel} disabled={saving}>
          Cancel
        </Button>
        <Button
          type="button"
          size="sm"
          loading={saving}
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
