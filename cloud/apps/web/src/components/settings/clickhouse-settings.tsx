"use client";

import { QueryHistoryPanel } from "./query-history-panel";
import { AssistantSampleSettings } from "./assistant-sample-settings";
import { QueryTimeSettings } from "./query-time-settings";
import { useState } from "react";
import { toast } from "sonner";
import { DatabaseEditor } from "./database-editor";
import {
  ClickHouseConnectionSummary,
  type SavedConnection,
} from "@/components/clickhouse/clickhouse-connection-summary";
import { ClickHouseConnectionForm } from "@/components/clickhouse/clickhouse-connection-form";
import { OnboardingFormSkeleton } from "@/components/onboarding/onboarding-form-skeleton";
import { useClickHouseConnection } from "@/components/clickhouse/use-clickhouse-connection";
import { UploadedFilesSettings } from "@/components/uploads/uploaded-files-settings";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { ErrorNotice } from "@/components/ui/error-notice";
import { requestJson } from "@/lib/client/fetch";
import { useAsyncAction } from "@/lib/client/use-async-action";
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
  const switching = useAsyncAction({ fallback: "Could not switch to uploaded files." });
  const [uploadMode, setUploadMode] = useState(false);
  // The first uploaded file creates the connection on the server, so read it back.
  const uploadConnection = useAsyncAction({ fallback: "Could not load the connection." });
  const loadUploadConnection = () =>
    void uploadConnection.run(async () => {
      const { connection } = await requestJson<{ connection: SavedConnection }>(
        "/api/clickhouse/connection",
      );
      clickhouse.setSavedConnection(connection);
    });
  function confirmSwitch() {
    if (confirming === "to-clickhouse") {
      // The connect form opens; saving it replaces the upload connection.
      clickhouse.setReplacing(true);
      setConfirming(null);
      return;
    }
    void switching.run(async () => {
      await requestJson("/api/clickhouse/connection/switch-to-uploads", { method: "POST" });
      clickhouse.setSavedConnection(null);
      setUploadMode(true);
      setConfirming(null);
    });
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
      error={switching.error}
      confirmLabel="Switch"
      pendingLabel="Switching…"
      pending={switching.running}
      onConfirm={confirmSwitch}
      onCancel={() => {
        setConfirming(null);
        switching.reset();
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
  const connectionForm = {
    form: clickhouse.form,
    connection: clickhouse.connection,
    connectionIsCurrent: clickhouse.connectionIsCurrent,
    connected: clickhouse.connected,
    selection: clickhouse.selection,
    onSelectionChange: clickhouse.setSelection,
    grantsCurrent: clickhouse.grantsCurrent,
    advancing: clickhouse.saving,
    savedConnection: Boolean(clickhouse.savedConnection),
    onSubmit: clickhouse.saveConnection,
    onTest: clickhouse.testConnection,
    submitLabel: "Save connection",
    framed: false,
  };
  // Over the page, so the settings under it stay where they are.
  const connectionDialog = (
    <Dialog
      open={clickhouse.replacing}
      onOpenChange={(open) => {
        if (!open && !clickhouse.saving) clickhouse.setReplacing(false);
      }}
    >
      <DialogContent className="max-h-[90vh] max-w-xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Change connection</DialogTitle>
          <DialogDescription className="sr-only">
            Test the new connection, then save it in place of the current one.
          </DialogDescription>
        </DialogHeader>
        <ClickHouseConnectionForm {...connectionForm} className="mt-0" />
      </DialogContent>
    </Dialog>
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
    clickhouse.savedConnection?.origin === "upload" ||
    (uploadMode && !clickhouse.savedConnection)
  )
    return (
      <>
        <UploadedFilesSettings
          availability={uploads}
          onConnected={clickhouse.savedConnection ? undefined : loadUploadConnection}
        />
        {uploadConnection.error ? (
          <ErrorNotice
            message={uploadConnection.error}
            onRetry={loadUploadConnection}
            className="mt-5"
          />
        ) : null}
        {clickhouse.savedConnection ? (
          <div className="mt-5">{switchAction("to-clickhouse")}</div>
        ) : null}
        {switchDialog}
        {connectionDialog}
        {assistant}
      </>
    );
  if (clickhouse.savedConnection)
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
        {connectionDialog}
        <Dialog open={editingDatabases} onOpenChange={setEditingDatabases}>
          <DialogContent className="max-h-[90vh] max-w-xl overflow-y-auto">
            <DialogHeader>
              <DialogTitle>Change databases</DialogTitle>
              <DialogDescription className="sr-only">
                Choose which databases hypequery reads, and the default.
              </DialogDescription>
            </DialogHeader>
            <DatabaseEditor
              connection={clickhouse.savedConnection}
              onCancel={() => setEditingDatabases(false)}
              onSaved={(connection) => {
                clickhouse.setSavedConnection(connection);
                setEditingDatabases(false);
                toast.success("Databases saved");
              }}
            />
          </DialogContent>
        </Dialog>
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
      <ClickHouseConnectionForm {...connectionForm} className="mt-0 max-w-2xl" />
      {assistant}
    </>
  );
}
