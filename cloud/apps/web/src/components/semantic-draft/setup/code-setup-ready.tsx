"use client";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { ErrorNotice } from "@/components/ui/error-notice";
import type { DraftWorkingCopy } from "@/components/semantic-draft/use-draft-working-copy";
import { useAsyncAction } from "@/lib/client/use-async-action";
import { draftJson } from "@/lib/semantic-draft/client/fetch";
import { CodeExportSetup, type ExportedPublication } from "./code-export-setup";

/** Where setup ends for a project kept in code: the reviewed model, exported to deploy from there. */
export function CodeSetupReady({ model }: { model: DraftWorkingCopy }) {
  const state = model.state!;
  const [publication, setPublication] = useState<ExportedPublication | null>(null);
  const { run, running, error } = useAsyncAction();
  const exportModel = async () =>
    setPublication(
      await draftJson<ExportedPublication>("/api/onboarding/export", {
        draftId: state.deploymentDraftId,
        json: { expectedRevision: state.revision, expectedIdentity: state.draftIdentity },
        fallback: "Could not export the model.",
      }),
    );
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
        loading={running}
        disabled={model.busy || model.checking || model.readOnly || !state.draftIdentity}
        onClick={() => void run(exportModel)}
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
