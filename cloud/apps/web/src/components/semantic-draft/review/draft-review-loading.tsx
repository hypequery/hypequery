"use client";

import { DraftReviewPage, DraftConflictContent } from "./draft-review-page";
import { DraftReviewSkeleton } from "./draft-review-skeleton";
import { DraftUpdateSkeleton } from "./draft-update-skeleton";
import { WorkspaceHeaderContent } from "@/components/app/workspace-header";
import { Button } from "@/components/ui/button";

export function DraftReviewLoading({ conflicts = false }: { conflicts?: boolean }) {
  return (
    <DraftReviewPage page={conflicts ? "conflicts" : "review"}>
      <WorkspaceHeaderContent
        context={null}
        actions={
          <Button size="sm" disabled>
            {conflicts ? "Apply update" : "Publish"}
          </Button>
        }
      />
      {conflicts ? (
        <DraftConflictContent>
          <DraftUpdateSkeleton />
        </DraftConflictContent>
      ) : (
        <DraftReviewSkeleton />
      )}
    </DraftReviewPage>
  );
}
