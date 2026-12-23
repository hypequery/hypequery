"use client";

import { useEffect, useState } from "react";
import type { DashboardBreakage } from "@/lib/deployments/impact/dashboard-impact";

/** The dashboard tiles a publish, activation or rollback breaks, by dashboard. */
export function DashboardBreakageReport({ breakage }: { breakage: DashboardBreakage }) {
  const dashboards = breakage.dashboards.length + breakage.privateCount;
  return (
    <section aria-labelledby="dashboard-breakage-heading" className="space-y-2 text-base">
      <h2 id="dashboard-breakage-heading" className="text-lg font-medium text-foreground">
        Dashboards this breaks
      </h2>
      <p className="text-muted-foreground">
        {breakage.tileCount} {breakage.tileCount === 1 ? "tile" : "tiles"} on {dashboards}{" "}
        {dashboards === 1 ? "dashboard" : "dashboards"} use fields this change removes. They&apos;ll
        show as broken until someone changes them.
      </p>
      <ul className="space-y-2">
        {breakage.dashboards.map((dashboard) => (
          <li key={dashboard.id}>
            <a
              href={`/dashboards/${encodeURIComponent(dashboard.id)}`}
              className="font-medium text-foreground underline underline-offset-2"
            >
              {dashboard.title}
            </a>
            {dashboard.mine ? <span className="text-muted-foreground"> (yours)</span> : null}
            <ul className="mt-1 list-disc pl-5 text-muted-foreground">
              {dashboard.tiles.map((tile) => (
                <li key={tile.tileId}>
                  {tile.title}:{" "}
                  {tile.missing.length > 0 ? (
                    <>
                      uses{" "}
                      {tile.missing.map((field, index) => (
                        <span key={field}>
                          {index > 0 ? ", " : ""}
                          <code className="font-mono">{field}</code>
                        </span>
                      ))}
                    </>
                  ) : (
                    "its dataset is no longer published"
                  )}
                </li>
              ))}
            </ul>
          </li>
        ))}
      </ul>
      {breakage.privateCount > 0 ? (
        <p className="text-muted-foreground">
          And {breakage.privateCount} other {breakage.privateCount === 1 ? "member's" : "members'"}{" "}
          private {breakage.privateCount === 1 ? "dashboard" : "dashboards"}.
        </p>
      ) : null}
    </section>
  );
}

/**
 * Fetches and shows what making a release live would break on dashboards,
 *for "Make live" and "Roll back". Nothing while it loads, when
 * nothing breaks, or when it can't be read: activation never waits on it.
 */
export function ReleaseDashboardBreakage({
  release,
  version,
}: {
  /** The release's identity, for "Make live". */
  release?: string;
  /** A Production version label, for a rollback. */
  version?: string;
}) {
  const [breakage, setBreakage] = useState<DashboardBreakage | null>(null);
  const query = release
    ? `release=${encodeURIComponent(release)}`
    : `version=${encodeURIComponent(version ?? "")}`;
  useEffect(() => {
    const controller = new AbortController();
    void fetch(`/api/deployments/dashboard-impact?${query}`, {
      cache: "no-store",
      signal: controller.signal,
    })
      .then(async (response) =>
        response.ok ? ((await response.json()) as { breakage?: DashboardBreakage }) : null,
      )
      .then((body) => {
        if (!controller.signal.aborted) setBreakage(body?.breakage ?? null);
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, [query]);
  if (!breakage || breakage.tileCount === 0) return null;
  return (
    <div className="rounded-md border border-destructive/40 bg-background px-3.5 py-3">
      <DashboardBreakageReport breakage={breakage} />
    </div>
  );
}
