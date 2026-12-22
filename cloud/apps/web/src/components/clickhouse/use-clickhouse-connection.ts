"use client";

import { useEffect, useState } from "react";
import { useForm, useWatch } from "react-hook-form";
import type { SavedConnection } from "./clickhouse-connection-summary";
import type { ClickHouseFormValues, ConnectionResult } from "./clickhouse-connection-form";
import {
  normalizeSelection,
  selectionKey,
  suggestedSelection,
  type DatabaseSelection,
  type ListedDatabase,
} from "./database-selection";
import type { ConnectionFix } from "@/lib/clickhouse/connection-fixes";
import type { ReadonlyAccessReport } from "@hypequery/onboard-engine/access-profile";

/** Loads, tests and saves the organisation's ClickHouse connection; shared by onboarding and Settings. */
export function useClickHouseConnection({
  onSaved,
  connectionEndpoint = "/api/clickhouse/connection",
  accessEndpoint = "/api/clickhouse/connection/access",
  linkToken,
}: {
  onSaved: (connection: SavedConnection) => void;
  /** A one-time link's token: tests are authorised by the link, not the selected organisation. */
  linkToken?: string;
  /** Loads (GET) and saves (POST) the connection; a one-time link uses its own. */
  connectionEndpoint?: string;
  /** The saved connection's access report, or null where there is none to read. */
  accessEndpoint?: string | null;
}) {
  const [saving, setSaving] = useState(false);
  const [loadingExisting, setLoadingExisting] = useState(true);
  const [savedConnection, setSavedConnection] = useState<SavedConnection | null>(null);
  const [savedAccess, setSavedAccess] = useState<ReadonlyAccessReport | null>(null);
  const [replacing, setReplacing] = useState(false);
  /** The last test. A failed save never replaces it: the databases it listed stay. */
  const [tested, setTested] = useState<ConnectionResult>({ status: "idle" });
  /** The last save of the tested connection failed; cleared by the next save or test. */
  const [saveError, setSaveError] = useState<{ signature: string; message: string } | null>(null);
  const form = useForm<ClickHouseFormValues>({
    mode: "onChange",
    // No database is pre-filled: the user picks from what the test lists (re-test R3).
    defaultValues: { host: "", database: "", databases: [], username: "default", password: "" },
  });
  const { reset, setValue } = form;
  const values = useWatch({ control: form.control });
  // Choosing databases doesn't invalidate the test of the host and credentials.
  const signature = credentialSignature(values);
  const connection: ConnectionResult =
    tested.status === "success" && saveError?.signature === tested.signature
      ? { ...tested, saveError: saveError.message }
      : tested;
  const selection = normalizeSelection({
    database: values.database ?? "",
    databases: (values.databases ?? []).filter((name): name is string => Boolean(name)),
  });
  const connectionIsCurrent = connection.status !== "idle" && connection.signature === signature;
  const connected =
    connectionIsCurrent && connection.status === "success" && selection.databases.length > 0;
  const grantsCurrent =
    connection.status === "success" && connection.testedSelection === selectionKey(selection);

  function setSelection(next: DatabaseSelection) {
    const normalized = normalizeSelection(next);
    setValue("database", normalized.database, { shouldDirty: true });
    setValue("databases", normalized.databases, { shouldDirty: true });
  }

  useEffect(() => {
    let active = true;
    void fetch(connectionEndpoint, { cache: "no-store" })
      .then(async (response) => {
        if (response.status === 404) return null;
        const result = (await response.json()) as { connection?: SavedConnection; error?: string };
        if (!response.ok || !result.connection)
          throw new Error(result.error ?? "Could not load the connection.");
        return result.connection;
      })
      .then((existing) => {
        if (!active || !existing) return;
        setSavedConnection(existing);
        // A readonly = 1 user saved before setup warned about it is warned
        // about here. Best effort: the summary shows without it.
        // The link form has no access endpoint; it still prefills below.
        if (accessEndpoint) {
          void fetch(accessEndpoint, { cache: "no-store" })
            .then(async (response) =>
              response.ok ? ((await response.json()) as { access?: ReadonlyAccessReport }) : {},
            )
            .then((result) => {
              if (active && result.access) setSavedAccess(result.access);
            })
            .catch(() => undefined);
        }
        reset({
          host: existing.host,
          database: existing.database,
          databases: existing.databases?.length ? existing.databases : [existing.database],
          username: existing.username,
          password: "",
        });
      })
      .catch(() => {
        /* The form stays usable if metadata cannot load. */
      })
      .finally(() => {
        if (active) setLoadingExisting(false);
      });
    return () => {
      active = false;
    };
  }, [reset, connectionEndpoint, accessEndpoint]);

  async function saveConnection(formValues: ClickHouseFormValues) {
    if (!connected) return;
    setSaving(true);
    setSaveError(null);
    try {
      const response = await fetch(connectionEndpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        // Replacing uploaded files is only reachable after the switch is confirmed (Settings).
        body: JSON.stringify({
          ...formValues,
          ...selection,
          ...(savedConnection?.origin === "upload" ? { switchFromUpload: true } : {}),
        }),
      });
      const result = (await response.json().catch(() => ({}))) as {
        connection?: SavedConnection;
        error?: string;
      };
      if (!response.ok || !result.connection)
        throw new Error(result.error ?? "Could not save the connection.");
      setSavedConnection(result.connection);
      setSavedAccess(connection.status === "success" ? (connection.access ?? null) : null);
      setReplacing(false);
      reset({ ...formValues, ...selection, password: "" });
      onSaved(result.connection);
    } catch (error) {
      setSaveError({
        signature,
        message: error instanceof Error ? error.message : "Could not save the connection.",
      });
    } finally {
      setSaving(false);
    }
  }

  async function testConnection(formValues: ClickHouseFormValues) {
    const testedSignature = credentialSignature(formValues);
    const tested = normalizeSelection({
      database: formValues.database,
      databases: formValues.databases,
    });
    setSaveError(null);
    setTested({ status: "testing", signature: testedSignature });
    try {
      const response = await fetch("/api/clickhouse/test", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(linkToken ? { "x-hypequery-connect-link": linkToken } : {}),
        },
        body: JSON.stringify({ ...formValues, ...tested }),
      });
      const result = (await response.json().catch(() => ({}))) as {
        ok?: boolean;
        error?: string;
        access?: ReadonlyAccessReport;
        fixes?: readonly ConnectionFix[];
        databases?: ListedDatabase[];
        currentDatabase?: string | null;
        databasesError?: string;
        databasesTruncated?: boolean;
        missingDatabase?: string;
      };
      if (!response.ok || !result.ok) {
        setTested({
          status: "error",
          signature: testedSignature,
          message: result.error ?? "Could not connect to ClickHouse.",
          fixes: result.fixes,
        });
        return;
      }
      const databases = result.databases ?? [];
      // A first test suggests a default, shown checked in the list; a chosen selection stays.
      // A default the server doesn't have leaves the choice to make again.
      const checked = tested.databases.length > 0 && !result.missingDatabase;
      if (!checked) setSelection(suggestedSelection(databases, result.currentDatabase));
      setTested({
        status: "success",
        signature: testedSignature,
        // Only a test sent with databases checked their grants.
        testedSelection: checked ? selectionKey(tested) : "",
        databases,
        currentDatabase: result.currentDatabase ?? null,
        ...(result.databasesError ? { databasesError: result.databasesError } : {}),
        ...(result.databasesTruncated ? { databasesTruncated: true } : {}),
        ...(result.missingDatabase ? { missingDatabase: result.missingDatabase } : {}),
        ...(result.access ? { access: result.access } : {}),
      });
    } catch (error) {
      setTested({
        status: "error",
        signature: testedSignature,
        message: error instanceof Error ? error.message : "Could not connect to ClickHouse.",
      });
    }
  }

  return {
    form,
    connection,
    connectionIsCurrent,
    connected,
    selection,
    setSelection,
    grantsCurrent,
    saving,
    loadingExisting,
    savedConnection,
    setSavedConnection,
    savedAccess,
    replacing,
    setReplacing,
    saveConnection,
    testConnection,
  };
}

function credentialSignature(values: Partial<ClickHouseFormValues>) {
  return JSON.stringify([
    values.host,
    values.username,
    values.password,
    values.checkQueryLog ?? false,
  ]);
}
