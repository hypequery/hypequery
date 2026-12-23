"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { ErrorNotice } from "@/components/ui/error-notice";
import { WorkspaceHeaderContent } from "@/components/app/workspace-header";
import { DraftReviewPage, DraftConflictContent } from "./draft-review-page";
import { DraftUpdateSkeleton } from "./draft-update-skeleton";
import { DraftConflictComparison } from "./draft-conflict-comparison";
export { DraftUpdateConflict } from "./draft-conflict-comparison";
import type { DraftUpdate } from "@/lib/deployments/draft-update";
import type { DraftMergeChoice } from "@/lib/semantic-draft/review/merge";
import { draftErrorMessage, errorOf } from "../../../lib/semantic-draft/client/fetch";
import { describeIssuePath } from "@/lib/semantic-draft/checks/issue-path";
import { submitDraftUpdate } from "../../../lib/deployments/client/draft-update";
import { useServerSeeded } from "@/lib/client/use-server-seeded";

export function DraftUpdateReview({
  draftId,
  initial,
}: {
  draftId: string;
  /** The update as the page loaded it; "Refresh update" fetches it again. */
  initial?: { update: DraftUpdate } | { error: string };
}) {
  const router = useRouter();
  // The page's own update needs no fetch; every refresh does.
  const { key, current, refresh } = useServerSeeded<DraftUpdate>(
    draftId,
    initial ? ("update" in initial ? { value: initial.update } : initial) : undefined,
    async (signal) => {
      const response = await fetch(`/api/drafts/${encodeURIComponent(draftId)}/update`, {
        cache: "no-store",
        signal,
      });
      if (!response.ok)
        throw new Error(await errorOf(response, "Could not load the draft update."));
      return ((await response.json()) as { update: DraftUpdate }).update;
    },
    (error) => draftErrorMessage(error, "Could not load the draft update."),
  );
  const [choices, setChoices] = useState<{
    key: string;
    values: Record<string, DraftMergeChoice>;
  } | null>(null);
  const [checked, setChecked] = useState<{ key: string; update: DraftUpdate } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const update = current?.value;
  const resolutions = choices?.key === key ? choices.values : {};
  const choiceKey = JSON.stringify([key, resolutions]);
  const candidate =
    checked?.key === choiceKey
      ? checked.update
      : Object.keys(resolutions).length === 0
        ? update
        : undefined;
  const allChosen =
    update?.conflicts.every((conflict) => Object.hasOwn(resolutions, conflict.id)) ?? false;
  const canApply = Boolean(candidate?.canApply && !error && !busy);

  const submit = async (action: "preview" | "apply") => {
    if (!update || busy || error || (action === "apply" && !canApply)) return;
    setBusy(true);
    try {
      const result = await submitDraftUpdate(update, action, resolutions);
      if (action === "preview") {
        if (!result.update) throw new Error("Could not validate these choices.");
        setChecked({ key: choiceKey, update: result.update });
      } else {
        toast.success("Draft updated.");
        // The shell's drafts changed too, and layouts don't re-render on navigation:
        // the refresh queued behind the push renders the whole tree, shell included.
        router.push(`/datasets/review?draft=${encodeURIComponent(draftId)}`);
        router.refresh();
      }
    } catch (error) {
      setError(draftErrorMessage(error, "Could not update the draft."));
    } finally {
      setBusy(false);
    }
  };
  return (
    <DraftReviewPage page="conflicts" draftId={draftId}>
      <WorkspaceHeaderContent
        context={null}
        actions={
          <div className="flex flex-wrap gap-2">
            {update?.conflicts.length ? (
              <Button
                variant="outline"
                size="sm"
                disabled={!allChosen || busy || Boolean(error)}
                onClick={() => void submit("preview")}
              >
                Validate choices
              </Button>
            ) : null}
            <Button
              size="sm"
              disabled={!canApply}
              loading={busy}
              loadingText="Checking…"
              onClick={() => void submit("apply")}
            >
              Apply update
            </Button>
          </div>
        }
      />
      <DraftConflictContent>
        {!current ? <DraftUpdateSkeleton /> : null}
        {current?.error || error ? (
          <ErrorNotice
            message={(error ?? current?.error)!}
            onRetry={
              busy
                ? undefined
                : () => {
                    setError(null);
                    refresh();
                  }
            }
          />
        ) : null}
        {update ? (
          <>
            {update.conflicts.length ? (
              <DraftConflictComparison
                key={key}
                conflicts={update.conflicts}
                choices={resolutions}
                disabled={busy || Boolean(error)}
                onChoice={(id, choice) =>
                  setChoices({ key, values: { ...resolutions, [id]: choice } })
                }
              />
            ) : (
              <p role="status" className="text-base text-muted-foreground">
                No conflicts. Your draft and production changes merge automatically.
              </p>
            )}
            {candidate?.gates.some((gate) => !gate.ok) ? (
              <div className="space-y-1 text-base" aria-label="Merged model validation">
                {candidate.gates.flatMap((gate) =>
                  gate.issues.map((issue, i) => (
                    <p key={`${gate.gate}:${i}`} className="text-destructive">
                      {issue.path === "$"
                        ? null
                        : `${describeIssuePath(candidate.contract, issue.path)}: `}
                      {issue.message}
                    </p>
                  )),
                )}
              </div>
            ) : null}
          </>
        ) : null}
      </DraftConflictContent>
    </DraftReviewPage>
  );
}
