"use client";

import { useState, type ReactNode } from "react";
import { RiAddLine as Plus, RiCheckLine as Check, RiPushpinLine as Pin } from "@remixicon/react";
import { AnswerMenuItem, AnswerMenuPopover } from "../../answer-menu";
import { Button } from "../../button";
import { ErrorNotice } from "../../error-notice";
import { SearchInput } from "../../search-input";
import type { CardActionResult } from "./use-card-actions";

/** Above this many dashboards, the menu offers a search. */
const SEARCH_FROM = 8;

/** The dashboard an answer landed on. */
export type PinnedDashboard = {
  readonly id: string;
  readonly title: string;
  readonly revision: number;
};

/** Where the menu is: picking a dashboard (perhaps again, after a failure), saving to one, or done. */
type Step =
  | { readonly at: "picking"; readonly error: string | null }
  | { readonly at: "saving"; readonly key: string }
  | { readonly at: "added"; readonly dashboard: PinnedDashboard };

const PICKING: Step = { at: "picking", error: null };

/**
 * "Add to dashboard" in an answer card's menu: pick one of the
 * person's own dashboards (decision 0022 §5: shared ones are read-only), or
 * start one titled after the answer, and the answer lands on it as a tile
 * with the same query and chart. With `onOpen` (a chat with a dashboard
 * pane) the dashboard then opens beside the chat and the person stays
 * in it; otherwise `openLink` goes to it.
 */
export function AddToDashboardMenu({
  listDashboards,
  pin,
  pinNew,
  onOpen,
  openLink,
}: {
  /** The person's own dashboards. */
  listDashboards: () => Promise<
    CardActionResult<readonly { readonly id: string; readonly title: string }[]>
  >;
  /** Adds the answer to this dashboard. */
  pin: (dashboardId: string) => Promise<CardActionResult<PinnedDashboard>>;
  /** Starts a dashboard titled after the answer, holding it. */
  pinNew: () => Promise<CardActionResult<PinnedDashboard>>;
  /** Opens the dashboard beside the chat at this revision. */
  onOpen?: (dashboardId: string, revision: number) => void;
  /** Without `onOpen`: a link to the dashboard's own page. */
  openLink?: (pinned: PinnedDashboard) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [dashboards, setDashboards] = useState<
    readonly { readonly id: string; readonly title: string }[] | null
  >(null);
  const [search, setSearch] = useState("");
  const [step, setStep] = useState<Step>(PICKING);
  const saving = step.at === "saving" ? step.key : null;
  const error = step.at === "picking" ? step.error : null;

  const load = async () => {
    const listed = await listDashboards();
    if (listed.ok) setDashboards(listed.value);
    else setStep((now) => (now.at === "picking" ? { at: "picking", error: listed.message } : now));
  };
  const onOpenChange = (next: boolean) => {
    setOpen(next);
    if (!next) return;
    // Each opening starts from the list, fresh.
    setStep((now) => (now.at === "saving" ? now : PICKING));
    setSearch("");
    void load();
  };
  const run = async (key: string, add: () => Promise<CardActionResult<PinnedDashboard>>) => {
    setStep({ at: "saving", key });
    const result = await add();
    if (!result.ok) return setStep({ at: "picking", error: result.message });
    setStep({ at: "added", dashboard: result.value });
    onOpen?.(result.value.id, result.value.revision);
  };

  const term = search.trim().toLowerCase();
  const shown = (dashboards ?? []).filter(
    (dashboard) => !term || dashboard.title.toLowerCase().includes(term),
  );
  return (
    <>
      <AnswerMenuItem icon={<Pin aria-hidden />} onSelect={() => onOpenChange(true)}>
        Add to dashboard
      </AnswerMenuItem>
      {/* The dashboards open by the card's "More actions" button, once its menu has closed. */}
      <AnswerMenuPopover open={open} onOpenChange={onOpenChange} className="w-64 p-1.5">
        {step.at === "added" ? (
          <div role="status" className="flex flex-col gap-2 px-2 py-1.5 text-base">
            <p className="flex items-start gap-2">
              <Check aria-hidden className="mt-0.5 size-3.5 shrink-0 text-success" />
              <span>
                Added to <span className="font-semibold">{step.dashboard.title}</span>.
              </span>
            </p>
            {onOpen ? (
              // It is open beside the chat already; this brings it back if closed.
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="self-start"
                onClick={() => {
                  onOpen(step.dashboard.id, step.dashboard.revision);
                  setOpen(false);
                }}
              >
                Open dashboard
              </Button>
            ) : (
              openLink?.(step.dashboard)
            )}
          </div>
        ) : (
          <div className="flex flex-col gap-1">
            <p className="px-2 py-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
              Add to dashboard
            </p>
            {dashboards && dashboards.length > SEARCH_FROM ? (
              <SearchInput
                aria-label="Search dashboards"
                placeholder="Search dashboards"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                className="h-8"
              />
            ) : null}
            {dashboards === null && !error ? (
              <p role="status" className="px-2 py-1.5 text-base text-muted-foreground">
                Loading dashboards…
              </p>
            ) : null}
            <ul aria-label="Dashboards" className="max-h-60 overflow-y-auto">
              {shown.map((dashboard) => (
                <li key={dashboard.id}>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="w-full justify-start truncate"
                    disabled={saving !== null}
                    loading={saving === dashboard.id}
                    onClick={() => void run(dashboard.id, () => pin(dashboard.id))}
                  >
                    {dashboard.title}
                  </Button>
                </li>
              ))}
            </ul>
            {dashboards && term && !shown.length ? (
              <p className="px-2 py-1.5 text-base text-muted-foreground">No dashboards match.</p>
            ) : null}
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="w-full justify-start gap-2 border-t border-border/60"
              disabled={saving !== null}
              loading={saving === "new"}
              onClick={() => void run("new", pinNew)}
            >
              <Plus aria-hidden />
              New dashboard…
            </Button>
            {error ? <ErrorNotice message={error} className="px-2 py-1.5" /> : null}
          </div>
        )}
      </AnswerMenuPopover>
    </>
  );
}
