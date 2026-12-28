"use client";
import Link from "next/link";
import { AddToDashboardMenu, type CardActionResult } from "@hypequery/embed/internal/dashboard";
import { Button } from "@/components/ui/button";
import { listDashboards, type DashboardResult } from "@/lib/dashboards/client";
import { dashboardHref } from "@/lib/dashboards/routes";
import { pinToDashboard, pinToNewDashboard, type PinnedAnswer } from "./pin-answer";

/** The dashboard an answer landed on, from a save's result. */
function pinned(
  result: DashboardResult<{ id: string; title: string; revision: number }>,
): CardActionResult<{ id: string; title: string; revision: number }> {
  if (!result.ok) return result;
  const { id, title, revision } = result.value;
  return { ok: true, value: { id, title, revision } };
}

/**
 * "Add to dashboard" in a Production answer card's menu, shared with
 * the embed's answer cards: pick one of the member's own dashboards
 * (decision 0022 §5: shared ones are read-only), or start one titled after
 * the answer, and the answer lands on it as a tile with the same query and
 * chart. With `onOpen` (Production chat, which has a dashboard pane)
 * the dashboard then opens beside the chat and the member stays in it;
 * elsewhere "Open dashboard" goes to its own page.
 */
export function AddToDashboard({
  answer,
  onOpen,
}: {
  answer: PinnedAnswer;
  /** Opens the dashboard beside the chat at this revision. */
  onOpen?: (dashboardId: string, revision: number) => void;
}) {
  return (
    <AddToDashboardMenu
      listDashboards={async () => {
        const listed = await listDashboards();
        return listed.ok
          ? { ok: true, value: listed.value.filter((dashboard) => dashboard.mine) }
          : listed;
      }}
      pin={async (id) => pinned(await pinToDashboard(id, answer))}
      pinNew={async () => pinned(await pinToNewDashboard(answer))}
      {...(onOpen ? { onOpen } : {})}
      openLink={(dashboard) => (
        <Button asChild variant="outline" size="sm" className="self-start">
          <Link href={dashboardHref(dashboard.id)}>Open dashboard</Link>
        </Button>
      )}
    />
  );
}
