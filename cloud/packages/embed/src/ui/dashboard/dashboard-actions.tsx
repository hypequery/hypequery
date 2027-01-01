"use client";

import { useState } from "react";
import {
  RiFileCopyLine as Duplicate,
  RiFullscreenLine as Present,
  RiHistoryLine as History,
  RiLinkM as LinkIcon,
  RiMoreLine as More,
  RiPaletteLine as Defaults,
  RiPrinterLine as Print,
  RiShareLine as Share,
} from "@remixicon/react";
import { ActionMenu, ActionMenuItem, ActionMenuSeparator } from "../action-menu";
import { IconButton } from "../button";
import { Popover, PopoverContent, PopoverTrigger } from "../popover";

/** How the menu reads for a host: the app's dashboards, or the embed's analyses. */
export type DashboardActionLabels = {
  readonly menu: string;
  readonly share: string;
  readonly unshare: string;
  readonly duplicate: string;
};

const CLOUD_LABELS: DashboardActionLabels = {
  menu: "Dashboard actions",
  share: "Share with project",
  unshare: "Unshare with project",
  duplicate: "Duplicate as my own",
};

/**
 * A dashboard's less frequent actions in one menu: sharing it with the
 * project, copying its link, its versions, its chart defaults, presenting
 * it, printing it, or (on someone else's) duplicating it. Each shows only
 * where the viewer may use it.
 */
export function DashboardActions({
  shared,
  disabled,
  onShare,
  onCopyLink,
  onHistory,
  onDefaults,
  onPresent,
  onPrint,
  onDuplicate,
  labels = CLOUD_LABELS,
}: {
  /** Shared with the project; absent when the member doesn't own it. */
  shared?: boolean;
  disabled: boolean;
  onShare?: (shared: boolean) => Promise<void>;
  /** Copies a link to it in the host's product, once shared. */
  onCopyLink?: () => Promise<void>;
  /** Opens its version history. */
  onHistory?: () => void;
  onDefaults?: () => void;
  onPresent?: () => void;
  /** Prints the dashboard; the page runs every tile first. */
  onPrint?: () => void;
  onDuplicate?: () => void;
  labels?: DashboardActionLabels;
}) {
  const [open, setOpen] = useState(false);
  const [sharing, setSharing] = useState(false);
  const run = (action: () => void) => () => {
    setOpen(false);
    action();
  };
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <IconButton
          type="button"
          variant="ghost"
          tooltip={labels.menu}
          className="size-8 print:hidden [&_svg]:size-4"
        >
          <More aria-hidden />
        </IconButton>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-60 rounded-lg p-1">
        <ActionMenu label={labels.menu}>
          {onShare && shared !== undefined ? (
            <ActionMenuItem
              disabled={disabled || sharing}
              onSelect={() => {
                setSharing(true);
                void onShare(!shared).finally(() => setSharing(false));
              }}
            >
              <Share aria-hidden />
              <span className="flex-1">{shared ? labels.unshare : labels.share}</span>
              {shared ? null : <span className="text-xs text-muted-foreground">Read-only</span>}
            </ActionMenuItem>
          ) : null}
          {onDuplicate ? (
            <ActionMenuItem onSelect={run(onDuplicate)}>
              <Duplicate aria-hidden />
              {labels.duplicate}
            </ActionMenuItem>
          ) : null}
          {onCopyLink ? (
            <ActionMenuItem onSelect={run(() => void onCopyLink())}>
              <LinkIcon aria-hidden />
              Copy link
            </ActionMenuItem>
          ) : null}
          {onHistory ? (
            <ActionMenuItem onSelect={run(onHistory)}>
              <History aria-hidden />
              Version history
            </ActionMenuItem>
          ) : null}
          {onDefaults ? (
            <ActionMenuItem disabled={disabled} onSelect={run(onDefaults)}>
              <Defaults aria-hidden />
              Chart defaults
            </ActionMenuItem>
          ) : null}
          {(onShare || onCopyLink || onHistory || onDuplicate || onDefaults) &&
          (onPresent || onPrint) ? (
            <ActionMenuSeparator />
          ) : null}
          {onPresent ? (
            <ActionMenuItem onSelect={run(onPresent)}>
              <Present aria-hidden />
              Present (full screen, read-only)
            </ActionMenuItem>
          ) : null}
          {onPrint ? (
            <ActionMenuItem onSelect={run(onPrint)}>
              <Print aria-hidden />
              Print or save as PDF
            </ActionMenuItem>
          ) : null}
        </ActionMenu>
      </PopoverContent>
    </Popover>
  );
}
