"use client";

import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Callout } from "@/components/ui/callout";
import { ErrorNotice } from "@/components/ui/error-notice";
import { draftErrorMessage, errorOf } from "@/lib/semantic-draft/client/fetch";
import type { CodeDraftCheckItem, CodeDraftCheckReport } from "@/lib/deployments/code-draft-checks";

const nameOf = (item: CodeDraftCheckItem) =>
  `${item.dataset}.${item.measure}${item.check === "uses" ? "" : ` (${item.check}${item.relationship ? ` ${item.relationship}` : ""})`}`;

/**
 * The app's number checks on a code draft's saved release: runs them when
 * the review has none, lists failures and checks that couldn't run at all
 * (both hold publishing until a run checks the release).
 */
export function CodeDraftChecks({
  draftId,
  releaseIdentity,
  report,
  pending,
  onChecked,
}: {
  draftId: string;
  releaseIdentity: string;
  report: CodeDraftCheckReport | null;
  pending: boolean;
  onChecked: () => void;
}) {
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const started = useRef<string | null>(null);

  const run = async (rerun: boolean) => {
    setRunning(true);
    setError(null);
    try {
      const response = await fetch(`/api/drafts/${encodeURIComponent(draftId)}/checks`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ releaseIdentity, ...(rerun ? { rerun: true } : {}) }),
      });
      if (!response.ok)
        throw new Error(await errorOf(response, "Could not check this draft's numbers."));
      onChecked();
    } catch (failure) {
      setError(draftErrorMessage(failure, "Could not check this draft's numbers."));
    } finally {
      setRunning(false);
    }
  };

  useEffect(() => {
    if (!pending || started.current === releaseIdentity) return;
    started.current = releaseIdentity;
    void run(false);
    // Runs once per saved release; `run` closes over the same draft and release.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pending, releaseIdentity]);

  const again = (
    <Button
      type="button"
      size="sm"
      variant="link"
      className="h-auto p-0 text-base"
      disabled={running}
      onClick={() => void run(true)}
    >
      Check again
    </Button>
  );

  if (running || (pending && !error))
    return (
      <Callout role="status" className="mx-4 mb-2">
        Checking this draft&apos;s numbers against ClickHouse (totals, joins and repeated rows)…
      </Callout>
    );
  if (error)
    return <ErrorNotice message={error} onRetry={() => void run(true)} className="mx-4 mb-2" />;
  if (!report) return null;
  if (report.status === "unavailable")
    return (
      <Callout role="status" variant="warning" className="mx-4 mb-2">
        <p>
          {report.reason} This draft isn&apos;t checked yet, so publishing waits for a run that
          checks it. {again}
        </p>
      </Callout>
    );
  return (
    <div className="mx-4 mb-2 space-y-2">
      {report.failures.length ? (
        <Callout role="alert" variant="destructive">
          <div className="space-y-1">
            <p className="font-medium">Number checks failed</p>
            <ul className="list-disc space-y-1 pl-4">
              {report.failures.map((item) => (
                <li key={`${nameOf(item)}:${item.reason}`}>
                  <code>{nameOf(item)}</code>: {item.reason}
                </li>
              ))}
            </ul>
            <p>{again}</p>
          </div>
        </Callout>
      ) : report.passed ? (
        <Callout role="status" variant="success">
          <p>
            {report.passed} measure{report.passed === 1 ? "" : "s"} passed hypequery&apos;s number
            checks. {again}
          </p>
        </Callout>
      ) : null}
      {report.unverified.length ? (
        <details className="rounded-md border border-border px-3 py-2 text-base">
          <summary className="cursor-pointer">
            {report.unverified.length} check{report.unverified.length === 1 ? "" : "s"}{" "}
            couldn&apos;t run; they don&apos;t hold publishing
          </summary>
          <ul className="mt-2 list-disc space-y-1 pl-4 text-muted-foreground">
            {report.unverified.map((item) => (
              <li key={`${nameOf(item)}:${item.reason}`}>
                <code>{nameOf(item)}</code>: {item.reason}
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </div>
  );
}
