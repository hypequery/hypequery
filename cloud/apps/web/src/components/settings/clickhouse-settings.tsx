"use client";

import { QueryHistoryPanel } from "./query-history-panel";
import { AssistantSampleSettings } from "./assistant-sample-settings";
import { QueryTimeSettings } from "./query-time-settings";
import { useState } from "react";
import { toast } from "sonner";
import { DatabaseEditor } from "./database-editor";
import { ClickHouseConnectionSummary } from "@/components/clickhouse/clickhouse-connection-summary";
import { ClickHouseConnectionForm } from "@/components/clickhouse/clickhouse-connection-form";
import { OnboardingFormSkeleton } from "@/components/onboarding/onboarding-form-skeleton";
import { useClickHouseConnection } from "@/components/clickhouse/use-clickhouse-connection";
import { UploadedFilesSettings } from "@/components/uploads/uploaded-files-settings";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import type { UploadAvailability } from "@/lib/uploads/availability";

/** The organisation's ClickHouse connection, through the same test-then-save flow as onboarding. */
export function ClickHouseSettings({
  uploads = null,
}: {
  /** The upload store's region and limits, when uploads are on for this user. */
  uploads?: UploadAvailability | null;
} = {}) {
  const clickhouse = useClickHouseConnection({
    onSaved: () => toast.success("Connection saved"),
  });
  const [editingDatabases, setEditingDatabases] = useState(false);
  // Decision 0023: switching between uploaded files and one's own ClickHouse, confirmed first.
  const [confirming, setConfirming] = useState<"to-clickhouse" | "to-upload" | null>(null);
  const [switchingToUpload, setSwitchingToUpload] = useState(false);
  const [switchError, setSwitchError] = useState<string | null>(null);
  const [uploadMode, setUploadMode] = useState(false);
  async function confirmSwitch() {
    setSwitchError(null);
    if (confirming === "to-clickhouse") {
      // The connect form opens; saving it replaces the upload connection.
      clickhouse.setReplacing(true);
      setConfirming(null);
      return;
    }
    setSwitchingToUpload(true);
    try {
      const response = await fetch("/api/clickhouse/connection/switch-to-uploads", {
        method: "POST",
      });
      const body = (await response.json().catch(() => ({}))) as { error?: string };
      if (!response.ok) throw new Error(body.error ?? "Could not switch to uploaded files.");
      clickhouse.setSavedConnection(null);
      setUploadMode(true);
      setConfirming(null);
    } catch (error) {
      setSwitchError(error instanceof Error ? error.message : "Could not switch.");
    } finally {
      setSwitchingToUpload(false);
    }
  }
  const switchDialog = (
    <ConfirmDialog
      open={confirming !== null}
      title={
        confirming === "to-upload"
          ? "Upload files instead?"
          : "Connect your own ClickHouse instead?"
      }
      description={
        confirming === "to-upload"
          ? "This project stops reading your ClickHouse. Your first file sets up the hosted store; drafts rescan their tables."
          : "Uploaded tables stop being used once your ClickHouse is saved. They're kept until you delete the files; drafts rescan their tables."
      }
      error={switchError}
      confirmLabel="Switch"
      pendingLabel="Switching…"
      pending={switchingToUpload}
      onConfirm={() => void confirmSwitch()}
      onCancel={() => {
        setConfirming(null);
        setSwitchError(null);
      }}
    />
  );
  const switchAction = (to: "to-clickhouse" | "to-upload") => (
    <Button
      type="button"
      variant="link"
      size="sm"
      className="h-auto p-0 text-muted-foreground"
      onClick={() => setConfirming(to)}
    >
      {to === "to-upload" ? "Upload files instead" : "Connect your own ClickHouse instead"}
    </Button>
  );
  if (clickhouse.loadingExisting) return <OnboardingFormSkeleton fields={4} />;
  // What the assistant may see sits under the connection it reads from.
  const assistant = (
    <section aria-labelledby="assistant-data-heading" className="mt-8 border-t border-border pt-5">
      <h3 id="assistant-data-heading" className="text-lg font-medium">
        What the assistant can see
      </h3>
      <div className="mt-4 divide-y divide-border [&>*]:py-5 [&>*:first-child]:pt-0 [&>*:last-child]:pb-0">
        <AssistantSampleSettings connected={Boolean(clickhouse.savedConnection)} />
        {clickhouse.savedConnection ? <QueryHistoryPanel /> : null}
      </div>
    </section>
  );
  // Decision 0023: an upload project has files, not a host and password.
  if (
    (clickhouse.savedConnection?.origin === "upload" && !clickhouse.replacing) ||
    (uploadMode && !clickhouse.savedConnection)
  )
    return (
      <>
        <UploadedFilesSettings availability={uploads} />
        {clickhouse.savedConnection ? (
          <div className="mt-5">{switchAction("to-clickhouse")}</div>
        ) : null}
        {switchDialog}
        {assistant}
      </>
    );
  if (clickhouse.savedConnection && editingDatabases)
    return (
      <DatabaseEditor
        connection={clickhouse.savedConnection}
        onCancel={() => setEditingDatabases(false)}
        onSaved={(connection) => {
          clickhouse.setSavedConnection(connection);
          setEditingDatabases(false);
          toast.success("Databases saved");
        }}
      />
    );
  if (clickhouse.savedConnection && !clickhouse.replacing)
    return (
      <>
        <ClickHouseConnectionSummary
          connection={clickhouse.savedConnection}
          access={clickhouse.savedAccess}
          onReplace={() => clickhouse.setReplacing(true)}
          onChangeDatabases={() => setEditingDatabases(true)}
          className="mt-0"
        />
        {uploads ? <div className="mt-5">{switchAction("to-upload")}</div> : null}
        {switchDialog}
        <QueryTimeSettings
          seconds={clickhouse.savedConnection.maxQuerySeconds ?? null}
          onSaved={(maxQuerySeconds) =>
            clickhouse.setSavedConnection(
              clickhouse.savedConnection && { ...clickhouse.savedConnection, maxQuerySeconds },
            )
          }
        />
        {assistant}
      </>
    );
  return (
    <>
      <ClickHouseConnectionForm
        form={clickhouse.form}
        connection={clickhouse.connection}
        connectionIsCurrent={clickhouse.connectionIsCurrent}
        connected={clickhouse.connected}
        selection={clickhouse.selection}
        onSelectionChange={clickhouse.setSelection}
        grantsCurrent={clickhouse.grantsCurrent}
        advancing={clickhouse.saving}
        savedConnection={Boolean(clickhouse.savedConnection)}
        onSubmit={clickhouse.saveConnection}
        onTest={clickhouse.testConnection}
        onBack={clickhouse.savedConnection ? () => clickhouse.setReplacing(false) : undefined}
        submitLabel="Save connection"
        className="mt-0 max-w-2xl"
        framed={false}
      />
      {clickhouse.replacing ? null : assistant}
    </>
  );
}
