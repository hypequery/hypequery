"use client";

import { useState } from "react";
import {
  RiDeleteBinLine as Delete,
  RiFileCopyLine as Copy,
  RiPencilLine as Rename,
  RiPriceTag3Line as Tag,
  RiShareLine as Share,
} from "@remixicon/react";
import { ActionMenuItem as MenuItem, MoreActionsMenu } from "../../action-menu";
import { Button } from "../../button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "../../dialog";
import { Input } from "../../input";
import type { DashboardCardData } from "./dashboard-card";

const MAX_TITLE = 120;

/**
 * A dashboards list card's "…" menu (decision 0022 §5). Its owner
 * renames, shares or stops sharing, and deletes it; anyone duplicates it; a
 * the app's Admin may also delete one someone else shared. The list applies
 * rename, share and delete optimistically.
 */
export function DashboardCardMenu({
  dashboard,
  canDelete,
  onRename,
  onShare,
  onTags,
  onDuplicate,
  onDelete,
}: {
  dashboard: Pick<DashboardCardData, "title" | "mine" | "shared">;
  canDelete: boolean;
  onRename: (title: string) => void;
  onShare: (shared: boolean) => void;
  /** Opens its tags; absent where the viewer can't change them, or the host has none. */
  onTags?: () => void;
  onDuplicate: () => void;
  onDelete: () => void;
}) {
  const [dialog, setDialog] = useState<"rename" | "delete" | null>(null);
  const [title, setTitle] = useState(dashboard.title);
  const trimmed = title.trim();

  function open(next: "rename" | "delete") {
    setTitle(dashboard.title);
    setDialog(next);
  }

  return (
    <>
      <MoreActionsMenu
        label={`Options for ${dashboard.title}`}
        tooltip={`Options for ${dashboard.title}`}
        width="w-40"
        triggerClassName="size-7 bg-card/80 text-muted-foreground hover:bg-card [&_svg]:size-4"
      >
        {dashboard.mine ? (
          <>
            <MenuItem onSelect={() => open("rename")}>
              <Rename aria-hidden />
              Rename
            </MenuItem>
            <MenuItem onSelect={() => onShare(!dashboard.shared)}>
              <Share aria-hidden />
              {dashboard.shared ? "Stop sharing" : "Share"}
            </MenuItem>
          </>
        ) : null}
        {onTags ? (
          <MenuItem onSelect={onTags}>
            <Tag aria-hidden />
            Tags
          </MenuItem>
        ) : null}
        <MenuItem onSelect={onDuplicate}>
          <Copy aria-hidden />
          Duplicate
        </MenuItem>
        {canDelete ? (
          <MenuItem destructive onSelect={() => open("delete")}>
            <Delete aria-hidden />
            Delete
          </MenuItem>
        ) : null}
      </MoreActionsMenu>
      <Dialog open={dialog !== null} onOpenChange={(next) => !next && setDialog(null)}>
        <DialogContent className="max-w-sm">
          {dialog === "rename" ? (
            <form
              className="space-y-4"
              onSubmit={(event) => {
                event.preventDefault();
                if (!trimmed) return;
                setDialog(null);
                if (trimmed !== dashboard.title) onRename(trimmed);
              }}
            >
              <DialogHeader>
                <DialogTitle className="text-lg">Rename dashboard</DialogTitle>
                <DialogDescription>
                  {dashboard.shared
                    ? "Everyone it’s shared with sees the new name."
                    : "Only you can see this dashboard."}
                </DialogDescription>
              </DialogHeader>
              <Input
                aria-label="Dashboard name"
                value={title}
                maxLength={MAX_TITLE}
                autoFocus
                onChange={(event) => setTitle(event.target.value)}
              />
              <div className="flex justify-end gap-2">
                <Button type="button" variant="ghost" size="sm" onClick={() => setDialog(null)}>
                  Cancel
                </Button>
                <Button type="submit" size="sm" disabled={!trimmed}>
                  Rename
                </Button>
              </div>
            </form>
          ) : (
            <div className="space-y-4">
              <DialogHeader>
                <DialogTitle className="text-lg">Delete “{dashboard.title}”?</DialogTitle>
                <DialogDescription>
                  {dashboard.shared
                    ? "It is removed for everyone it’s shared with, with its history."
                    : "It is removed with its history."}{" "}
                  This can’t be undone.
                </DialogDescription>
              </DialogHeader>
              <div className="flex justify-end gap-2">
                <Button type="button" variant="ghost" size="sm" onClick={() => setDialog(null)}>
                  Cancel
                </Button>
                <Button
                  type="button"
                  variant="destructive"
                  size="sm"
                  onClick={() => {
                    setDialog(null);
                    onDelete();
                  }}
                >
                  Delete
                </Button>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}
