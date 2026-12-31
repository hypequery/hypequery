"use client";
import { useCallback, useEffect, useState } from "react";
import { ErrorNotice } from "@/components/ui/error-notice";
import { errorMessage } from "@/lib/client/error-message";
import { requestJson } from "@/lib/client/fetch";
import type { DatasetCustomerScope } from "@/lib/customer-access/contract-customer-scope";

/** One dataset's scope in words. */
function scopeLabel({ scoped, scopedBy, candidate, via }: DatasetCustomerScope) {
  if (scoped) return `Each customer sees only their rows${scopedBy ? ` (by ${scopedBy})` : ""}`;
  if (candidate === null) return "Shared with every customer";
  return via
    ? `Every customer's rows are readable (belongs to ${via.dataset} by ${candidate})`
    : `Every customer's rows are readable (${candidate} isn't used)`;
}

/**
 * Each live dataset, and whether it shows a customer only their rows. It only
 * says so: the page's warning links to how to set a tenant key.
 */
export function CustomerScopeReview({
  release,
  onLoaded,
}: {
  /** The live release; a new one is read afresh. */
  release: string;
  /** How many datasets hold customers' rows without a tenant key; null when they can't be read. */
  onLoaded: (unscoped: number | null) => void;
}) {
  const [datasets, setDatasets] = useState<readonly DatasetCustomerScope[]>([]);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    setError(null);
    try {
      const loaded = await requestJson<{ datasets: DatasetCustomerScope[] }>(
        "/api/onboarding/customer-scope",
      );
      setDatasets(loaded.datasets);
      onLoaded(loaded.datasets.filter((dataset) => dataset.candidate !== null).length);
    } catch (failure) {
      setError(errorMessage(failure, "Could not load customer access."));
      onLoaded(null);
    }
  }, [onLoaded]);
  useEffect(() => {
    const timer = window.setTimeout(() => void load(), 0);
    return () => window.clearTimeout(timer);
  }, [release, load]);
  if (error) return <ErrorNotice message={error} onRetry={() => void load()} />;
  if (!datasets.length) return null;
  return (
    <ul
      aria-label="Which data is per customer"
      className="divide-y divide-border rounded-lg border border-border"
    >
      {datasets.map((scope) => (
        <li
          key={scope.dataset}
          className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 px-3 py-1.5 text-base"
        >
          <code className="font-mono">{scope.dataset}</code>
          <span className={scope.candidate === null ? "text-muted-foreground" : "text-draft"}>
            {scopeLabel(scope)}
          </span>
        </li>
      ))}
    </ul>
  );
}
