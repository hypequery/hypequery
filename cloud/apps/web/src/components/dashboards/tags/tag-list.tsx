import { RiLockLine as Lock } from "@remixicon/react";
import type { DashboardTag } from "@/lib/dashboards/tags";

/** A dashboard's tags, a lock on those that limit who can see it. */
export function DashboardTagList({ tags }: { tags: readonly DashboardTag[] }) {
  return (
    <span className="flex flex-wrap gap-1.5">
      {tags.map((tag) => (
        <span
          key={tag.id}
          className="inline-flex max-w-full items-center gap-1 rounded-md bg-border/40 px-2 py-0.5 text-sm text-text-dim"
        >
          {tag.restricted ? (
            <Lock className="size-3 shrink-0" aria-label="Limited to groups:" />
          ) : null}
          <span className="truncate">{tag.name}</span>
        </span>
      ))}
    </span>
  );
}
