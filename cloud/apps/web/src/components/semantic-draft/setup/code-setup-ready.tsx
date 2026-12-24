"use client";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { ErrorNotice } from "@/components/ui/error-notice";
import type { DraftWorkingCopy } from "@/components/semantic-draft/use-draft-working-copy";
import { draftFetch } from "@/lib/semantic-draft/client/fetch";
import { CodeExportSetup, type ExportedPublication } from "./code-export-setup";

export function CodeSetupReady({ model }: { model: DraftWorkingCopy }) {
  const state = model.state!;
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [publication, setPublication] = useState<ExportedPublication | null>(null);
  async function exportModel() {
    setExporting(true);
    setError(null);
    try {
      const response = await draftFetch(state.deploymentDraftId, "/api/onboarding/export", {
        method: "POST",
        json: { expectedRevision: state.revision, expectedIdentity: state.draftIdentity },
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error ?? "Could not export the model.");
      setPublication(result as ExportedPublication);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Could not export the model.");
    } finally {
      setExporting(false);
    }
  }
  return (
    <section
      aria-label="Export your code model"
      className="space-y-3 rounded-xl border border-border p-4 text-base"
    >
      <p>
        Review your model, then export it for your repository. Nothing is live until you deploy from
        code.
      </p>
      <Button
        size="default"
        loading={exporting}
        disabled={model.busy || model.checking || model.readOnly || !state.draftIdentity}
        onClick={() => void exportModel()}
      >
        Validate and export cloud.ts
      </Button>
      {error ? <ErrorNotice message={error} /> : null}
      {publication?.revision === state.revision ? (
        <CodeExportSetup publication={publication} />
      ) : null}
    </section>
  );
}
