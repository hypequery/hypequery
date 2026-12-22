import type { DashboardPerson } from "./lib/record";

/**
 * "Shared by Sam Kim" on a dashboard someone else owns; where the host
 * doesn't say who owns it (the embed), "Shared with you".
 */
export function SharedBy({ owner }: { owner: DashboardPerson | undefined }) {
  return (
    <span className="truncate px-1 text-base text-muted-foreground">
      {owner === undefined ? "Shared with you" : `Shared by ${owner?.name || "a former member"}`}
    </span>
  );
}
