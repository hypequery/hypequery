"use client";
import { useOptimistic, useState, useTransition } from "react";
import { usePathname, useRouter } from "next/navigation";
import Link from "next/link";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  RiArrowDownSLine as ChevronDown,
  RiCheckLine as Check,
  RiAddLine as Plus,
} from "@remixicon/react";
import { Button } from "@/components/ui/button";
import {
  draftReviewHref,
  draftWorkspaceHref,
  workspaceNavigationHref,
  type WorkspaceDraftOption,
} from "./workspace-selection";
import { useWorkspaceDrafts } from "./use-workspace-drafts";
import { mayLeave } from "./leave-request";
import { CreateDraftDialog } from "./workspace-draft-dialogs";
import { ErrorNotice } from "@/components/ui/error-notice";

/** The switcher is a shortcut to recent work; Deployments lists every draft. */
export const SWITCHER_DRAFT_LIMIT = 5;
export function recentDrafts<T extends Pick<WorkspaceDraftOption, "id" | "updatedAt">>(
  drafts: readonly T[],
  selectedId: string | null,
  limit = SWITCHER_DRAFT_LIMIT,
) {
  const ordered = [...drafts].sort(
    (a, b) => Date.parse(b.updatedAt ?? "") - Date.parse(a.updatedAt ?? "") || 0,
  );
  const recent = ordered.slice(0, limit);
  const selected = ordered.find((draft) => draft.id === selectedId);
  if (selected && !recent.includes(selected)) recent.splice(limit - 1, 1, selected);
  return { recent, hidden: Math.max(0, drafts.length - recent.length) };
}

export function PublishedDraftSwitcher({
  selectedDraftId,
  drafts: initialDrafts,
  published,
  canCreate,
  canManage = false,
}: {
  selectedDraftId: string | null;
  drafts: WorkspaceDraftOption[];
  /** Something is published: Production is live. */
  published: boolean;
  canCreate: boolean;
  canManage?: boolean;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const {
    drafts,
    setDrafts,
    published: live,
    refresh,
  } = useWorkspaceDrafts(initialDrafts, published);
  const [open, setOpen] = useState(false);
  const [selectorOpen, setSelectorOpen] = useState(false);
  // A switch that only changes ?draft= keeps the old page until the new one
  // arrives, so the trigger names the choice and stays busy until then.
  const [switching, startSwitch] = useTransition();
  const [shownDraftId, setShownDraftId] = useOptimistic(selectedDraftId);
  function switchTo(draftId: string | null, href: string) {
    setSelectorOpen(false);
    if (!mayLeave(href)) return;
    startSwitch(() => {
      setShownDraftId(draftId);
      router.push(href);
    });
  }
  // Every draft listed belongs to the selected project.
  const selected = drafts.find((draft) => draft.id === selectedDraftId);
  const shown = drafts.find((draft) => draft.id === shownDraftId);
  // Until the first publish there is one working copy (0014 §3): no
  // drafts list, New draft or "more drafts" link, only the copy in use.
  // Code drafts are named by each deploy, so a code project keeps its list.
  const firstPublish = !live && !drafts.some((draft) => draft.source === "code");
  const listed = recentDrafts(drafts, selectedDraftId);
  const { recent, hidden } = firstPublish
    ? { recent: selected ? [selected] : listed.recent.slice(0, 1), hidden: 0 }
    : listed;
  const offerCreate = canCreate && !firstPublish;
  // Its chat and Data Model are where a draft is edited: there, the button would lead nowhere.
  const offerEdit = selected?.source === "chat" && pathname !== "/chat" && pathname !== "/datasets";
  // Before the first publish the one working copy keeps its generated name
  // (keen-otter-70) in storage only: nobody chose it, so the UI doesn't show it.
  const draftLabel = (draft: WorkspaceDraftOption | undefined) =>
    firstPublish ? "Working copy" : (draft?.name ?? "Draft not found");
  return (
    <div className="flex min-w-0 items-center gap-2">
      <Popover
        open={selectorOpen}
        onOpenChange={(value) => {
          setSelectorOpen(value);
          if (value) void refresh();
        }}
      >
        <PopoverTrigger asChild>
          <Button
            variant="ghost"
            size="sm"
            aria-label="Select Production or draft"
            loading={switching}
            className="h-7 min-w-0 gap-2 rounded-md px-1.5 text-xs hover:bg-border/40"
          >
            {switching ? null : (
              <span
                aria-hidden
                className={`size-1.5 shrink-0 rounded-full ${shownDraftId !== null ? "bg-amber-600" : live ? "bg-success" : "bg-text-dim"}`}
              />
            )}
            {/* On phones the dot says which (green Production, amber draft); the
                project name beside it needs the width more. */}
            <span className="hidden max-w-44 truncate font-semibold sm:inline">
              {shownDraftId === null
                ? live
                  ? "Production"
                  : "Select draft"
                : firstPublish
                  ? "Draft"
                  : (shown?.name ?? "Draft not found")}
            </span>
            {shownDraftId !== null && !firstPublish ? (
              <span className="hidden text-text-dim sm:inline">Draft</span>
            ) : null}
            <ChevronDown className="size-3 text-text-dim" />
          </Button>
        </PopoverTrigger>
        <PopoverContent
          align="start"
          sideOffset={10}
          className="w-[380px] max-w-[calc(100vw-2rem)] overflow-hidden rounded-xl p-0 text-xs [&_button]:text-xs [&_a]:text-xs"
        >
          {selected ? (
            <div className="space-y-3 border-b border-border bg-amber-500/5 p-4">
              <div className="flex min-w-0 items-center gap-2">
                <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-xs font-semibold uppercase text-amber-700 dark:text-amber-400">
                  Draft
                </span>
                <span className="truncate font-mono text-xs font-semibold">
                  {firstPublish ? null : selected.name}
                </span>
              </div>
              <p className="text-xs text-muted-foreground">
                {selected.stale
                  ? "Production has changed. Update this draft before publishing."
                  : selected.latestReleaseIdentity
                    ? "Saved revision available"
                    : "Nothing to publish yet. Changes are saved as you make them."}
              </p>
              {canManage && (offerEdit || selected.stale || selected.latestReleaseIdentity) ? (
                <div className="flex items-center gap-2">
                  {offerEdit ? (
                    <Button
                      asChild
                      size="sm"
                      variant="outline"
                      onClick={() => setSelectorOpen(false)}
                    >
                      <Link href={draftWorkspaceHref(selected)}>Edit draft</Link>
                    </Button>
                  ) : null}
                  {selected.stale ? (
                    <Button asChild size="sm" onClick={() => setSelectorOpen(false)}>
                      <Link href={`/datasets/update?draft=${encodeURIComponent(selected.id)}`}>
                        Update draft
                      </Link>
                    </Button>
                  ) : selected.latestReleaseIdentity ? (
                    <Button asChild size="sm" onClick={() => setSelectorOpen(false)}>
                      <Link href={draftReviewHref(selected.id)}>Review & publish</Link>
                    </Button>
                  ) : null}
                </div>
              ) : null}
            </div>
          ) : selectedDraftId !== null ? (
            <ErrorNotice
              message="Draft not found in this project."
              className="border-b border-border p-4"
            />
          ) : null}
          <div className="p-2">
            <Button
              variant="ghost"
              size="sm"
              className="h-auto w-full justify-start gap-2 rounded-lg px-3 py-2.5 text-xs"
              disabled={!live}
              onClick={() =>
                // Chat stays on chat: on Published it offers to start a draft.
                switchTo(null, pathname === "/chat" ? "/chat" : "/datasets")
              }
            >
              <span
                aria-hidden
                className={`size-2 rounded-full ${live ? "bg-success" : "bg-text-dim"}`}
              />
              <span className="font-semibold">{live ? "Production" : "Not published"}</span>
              {live && selectedDraftId === null ? (
                <Check className="ml-auto size-3.5" />
              ) : (
                <span className="ml-auto text-xs text-text-dim">{live ? "Locked · live" : ""}</span>
              )}
            </Button>
            <p className="px-3 pb-1 pt-3 text-xs font-medium uppercase tracking-wide text-text-dim">
              {firstPublish ? "Working copy" : "Drafts"}
            </p>
            <div className="max-h-64 overflow-y-auto">
              {recent.map((draft) => (
                <Button
                  key={draft.id}
                  variant="ghost"
                  size="sm"
                  aria-current={draft.id === selectedDraftId ? "true" : undefined}
                  className={`h-auto w-full justify-start gap-2 rounded-lg px-3 py-2.5 text-xs ${draft.id === selectedDraftId ? "bg-border/40" : ""}`}
                  onClick={() => switchTo(draft.id, draftWorkspaceHref(draft, pathname))}
                >
                  <span aria-hidden className="size-2 shrink-0 rounded-full bg-amber-600" />
                  <span className={`truncate font-medium ${firstPublish ? "" : "font-mono"}`}>
                    {draftLabel(draft)}
                  </span>
                  <span className="ml-auto shrink-0 text-xs font-normal text-text-dim">
                    {draft.stale
                      ? "Update needed"
                      : draft.id === selectedDraftId
                        ? "Open now"
                        : draft.source === "code"
                          ? "Code"
                          : ""}
                  </span>
                </Button>
              ))}
              {!drafts.length ? (
                <p className="px-3 py-2 text-xs text-text-dim">No drafts yet.</p>
              ) : null}
              {hidden ? (
                <Link
                  href={workspaceNavigationHref("/deployments/drafts", selectedDraftId)}
                  className="block px-3 py-2 text-xs text-text-dim hover:text-foreground hover:underline"
                  onClick={() => setSelectorOpen(false)}
                >
                  {hidden} more {hidden === 1 ? "draft" : "drafts"} in Deployments
                </Link>
              ) : null}
            </div>
          </div>
          <div className="flex items-center justify-between border-t border-border p-3">
            {offerCreate ? (
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  setSelectorOpen(false);
                  setOpen(true);
                }}
              >
                <Plus className="size-3.5" />
                New draft
              </Button>
            ) : (
              <span />
            )}
            <Link
              href={workspaceNavigationHref("/deployments", selectedDraftId)}
              className="text-xs text-primary hover:underline"
              onClick={() => setSelectorOpen(false)}
            >
              Deployments
            </Link>
          </div>
        </PopoverContent>
      </Popover>
      {offerCreate ? (
        <CreateDraftDialog
          open={open}
          setOpen={setOpen}
          published={live}
          onCreated={(draft) => {
            setDrafts((current) => [...current, draft]);
            switchTo(draft.id, draftWorkspaceHref(draft));
          }}
        />
      ) : null}
    </div>
  );
}
