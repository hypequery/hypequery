"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/**
 * Where first-time setup is. Only "Add your data" links anywhere; the
 * later steps are progress, not navigation (the chat and the header's Review &
 * publish do that).
 */
export function FirstDeploymentProgress({
  tables,
  hasDatasets,
  actions,
  code = false,
  step,
  reviewHref,
}: {
  actions?: ReactNode;
  code?: boolean;
  /** Tables connected; null while loading, undefined where the page doesn't know. */
  tables?: number | null;
  hasDatasets: boolean;
  /** The current step (0-based) when the page knows better, e.g. 3 on Review & publish. */
  step?: number;
  /** Set once the draft is ready to review: "Review draft" then links to Review & publish. */
  reviewHref?: string;
}) {
  const steps = [
    {
      // Neutral: the project's data is a ClickHouse connection or uploaded CSVs.
      label: "Add your data",
      href: "/onboarding/clickhouse",
      note:
        // Just "Connected" until the table count arrives: a tooltip has no room for a skeleton.
        typeof tables === "number" ? `${tables} tables connected` : "Connected",
      done: true,
    },
    {
      label: "Describe your data",
      note: "Your business and key metrics",
      done: hasDatasets,
    },
    {
      label: "Review draft",
      href: reviewHref,
      note: "Datasets, measures, dimensions",
      done: false,
    },
    {
      label: code ? "Export and deploy" : "Publish",
      // Publishing happens on Review & publish, so once ready it links there too.
      href: code ? undefined : reviewHref,
      note: code ? "Continue in your repository" : "Your API goes live",
      done: false,
    },
  ];
  const current = step ?? (hasDatasets ? 2 : 1);
  return (
    <nav
      aria-label="First deployment"
      className="flex h-12 shrink-0 items-center gap-4 bg-bg-alt/50 px-4"
    >
      <span className="hidden shrink-0 text-xs font-semibold uppercase tracking-wide text-text-dim lg:inline">
        First deployment
      </span>
      <p className="min-w-0 flex-1 truncate text-base md:hidden">
        Step {current + 1} of 4 · {steps[current]!.label}
      </p>
      <ol className="hidden min-w-0 flex-1 grid-cols-4 items-center gap-2 md:grid">
        {steps.map((step, index) => {
          // Every step before the current one is done, e.g. Review draft once on Publish.
          const done = step.done || index < current;
          const label = (
            <>
              <span
                aria-hidden
                className={cn(
                  "flex size-[18px] shrink-0 items-center justify-center rounded-full border text-xs",
                  done && "border-success text-success",
                  index === current && "border-accent text-accent",
                )}
              >
                {done ? "✓" : index + 1}
              </span>
              <span className="truncate">{step.label}</span>
            </>
          );
          const tone = index !== current && "text-muted-foreground";
          return (
            <li
              key={step.label}
              aria-current={index === current ? "step" : undefined}
              className="min-w-0"
            >
              {step.href ? (
                <Button
                  asChild
                  variant="ghost"
                  size="sm"
                  tooltip={`${step.label}: ${step.note}`}
                  className={cn("h-8 w-full min-w-0 justify-start gap-1.5 px-1 text-base", tone)}
                >
                  <Link href={step.href} aria-label={step.label}>
                    {label}
                  </Link>
                </Button>
              ) : (
                <span
                  title={`${step.label}: ${step.note}`}
                  className={cn("flex h-8 min-w-0 items-center gap-1.5 px-1 text-base", tone)}
                >
                  {label}
                </span>
              )}
            </li>
          );
        })}
      </ol>
      <div className="flex h-8 shrink-0 items-center justify-center">{actions}</div>
    </nav>
  );
}
