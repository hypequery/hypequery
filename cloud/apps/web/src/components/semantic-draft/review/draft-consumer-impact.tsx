"use client";

import { useEffect, useEffectEvent, useState } from "react";
import { Button } from "@/components/ui/button";
import { ConsumerImpactReport } from "@/components/logs/consumer-impact-report";
import { errorMessage } from "@/lib/client/error-message";
import { draftJson } from "@/lib/semantic-draft/client/fetch";
import { DashboardBreakageReport } from "@/components/deployments/dashboard-breakage-report";
import type { DraftReview } from "@/lib/deployments/draft-review";
import type { DraftConsumerImpact as Impact } from "@/lib/deployments/impact/draft-impact";
import type { DashboardBreakage } from "@/lib/deployments/impact/dashboard-impact";

const HISTORY_FAILED = "Could not load usage history.";
const FRAME = "border-b border-border px-4 py-4 sm:px-6";

/** Separate from review loading: unavailable history never prevents publication. */
export function DraftConsumerImpact({
  review,
  onDashboardBreakage,
}: {
  review: DraftReview;
  /** The dashboards this publish breaks, for the Publish confirmation. */
  onDashboardBreakage?: (breakage: DashboardBreakage | null) => void;
}) {
  const [result, setResult] = useState<{ impact?: Impact; error?: string } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const reportBreakage = useEffectEvent((breakage: DashboardBreakage | null) =>
    onDashboardBreakage?.(breakage),
  );
  useEffect(() => {
    if (!review.expectedRevision) return;
    const controller = new AbortController();
    const params = new URLSearchParams({
      publishedRevision: review.expectedRevision,
      releaseIdentity: review.releaseIdentity,
    });
    draftJson<{ impact: Impact }>(
      `/api/drafts/${encodeURIComponent(review.draftId)}/impact?${params}`,
      { signal: controller.signal, fallback: HISTORY_FAILED },
    ).then(
      ({ impact }) => {
        if (controller.signal.aborted) return;
        setResult({ impact });
        reportBreakage(impact?.dashboardBreakage ?? null);
      },
      (failure: unknown) => {
        if (!controller.signal.aborted) setResult({ error: errorMessage(failure, HISTORY_FAILED) });
      },
    );
    return () => controller.abort();
  }, [review.draftId, review.expectedRevision, review.releaseIdentity, attempt]);
  // A first publication has nobody using it yet.
  if (!review.expectedRevision) return null;
  // Nothing recorded against the changed items: no section, rather than "0 requests from
  // 0 callers". The same while it loads, so the page doesn't gain and lose a block.
  const impact = result?.impact;
  const breakage = impact?.dashboardBreakage;
  const breaksDashboards = Boolean(breakage && breakage.tileCount > 0);
  const usage = Boolean(
    impact && (impact.requests || impact.callers.length || impact.unknownRequests),
  );
  if (!result || (impact && !usage && !breaksDashboards)) return null;
  if (impact)
    return (
      <div className={`${FRAME} space-y-5`}>
        {breaksDashboards && breakage ? <DashboardBreakageReport breakage={breakage} /> : null}
        {usage ? <ConsumerImpactReport impact={impact} /> : null}
      </div>
    );
  return (
    <div className={`${FRAME} space-y-1 text-base text-muted-foreground`}>
      <h2 className="text-lg font-medium text-foreground">Who&apos;s affected</h2>
      {result?.error ? (
        <>
          <p role="status">{result.error} You can still review and publish.</p>
          <Button
            variant="link"
            size="sm"
            type="button"
            className="underline"
            onClick={() => {
              setResult(null);
              setAttempt((value) => value + 1);
            }}
          >
            Retry usage history
          </Button>
        </>
      ) : null}
    </div>
  );
}
