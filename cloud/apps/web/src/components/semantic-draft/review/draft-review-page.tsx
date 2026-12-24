"use client";

import type { ReactNode } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { DATASET_PAGE_PADDING_X } from "@/components/datasets/data-model-layout";
import { cn } from "@/lib/utils";

/** The same page frame is used before and after route/snapshot loading. */
export function DraftReviewPage({
  page = "review",
  draftId,
  above,
  children,
}: {
  page?: "review" | "conflicts";
  draftId?: string;
  /** Above the breadcrumb, e.g. the first-deployment strip while still onboarding. */
  above?: ReactNode;
  children: ReactNode;
}) {
  const query = useSearchParams();
  const selected = draftId ?? query.get("draft");
  const suffix = selected ? `?draft=${encodeURIComponent(selected)}` : "";
  // Back to where review was opened: the chat, or the Data Model.
  const fromChat = query.get("from") === "chat";
  const headingId = page === "review" ? "publication-review-title" : "draft-update-title";
  return (
    <section className="flex min-h-0 w-full flex-1 flex-col" aria-labelledby={headingId}>
      {above}
      <nav
        aria-label="Breadcrumb"
        className={cn(
          "flex min-w-0 flex-wrap items-center gap-2 pt-4 pb-2 text-base",
          DATASET_PAGE_PADDING_X,
        )}
      >
        <Link
          href={fromChat ? `/chat${suffix}` : `/datasets${suffix}`}
          className="text-muted-foreground hover:text-foreground"
        >
          {fromChat ? "Chat" : "Datasets"}
        </Link>
        <span aria-hidden="true" className="text-muted-foreground">
          /
        </span>
        {page === "conflicts" ? (
          <>
            <Link
              href={`/datasets/review${suffix}${fromChat ? "&from=chat" : ""}`}
              className="text-muted-foreground hover:text-foreground"
            >
              Review &amp; publish
            </Link>
            <span aria-hidden="true" className="text-muted-foreground">
              /
            </span>
          </>
        ) : null}
        <h1 id={headingId} aria-current="page" className="text-base font-semibold">
          {page === "conflicts" ? "Review conflicts" : "Review & publish"}
        </h1>
      </nav>
      {children}
    </section>
  );
}

export function DraftConflictContent({ children }: { children: ReactNode }) {
  return (
    <div className={cn("mx-auto w-full max-w-5xl space-y-3 pt-2 pb-5", DATASET_PAGE_PADDING_X)}>
      {children}
    </div>
  );
}
