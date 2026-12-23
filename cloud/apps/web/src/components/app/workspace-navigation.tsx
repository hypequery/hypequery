"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  RiStackLine as Boxes,
  RiCodeSSlashLine as Code2,
  RiChat1Line as MessageSquare,
  RiDashboardLine as Dashboards,
  RiFileList3Line as Logs,
  RiInboxLine as Inbox,
  RiRocketLine as Deployments,
  RiSettings3Line as SettingsIcon,
  type RemixiconComponentType,
} from "@remixicon/react";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { INBOX_HREF } from "@/components/assistant/inbox/inbox-events";
import { DASHBOARDS_HREF } from "@/lib/dashboards/routes";
import { cn } from "@/lib/utils";
import { isActivePath, LinkPendingHint } from "./sidebar-navigation-links";
import { useInboxCount } from "./use-inbox-count";
import { workspaceNavigationHref } from "./workspace-selection";

export type WorkspaceNavigationItem = {
  href: string;
  label: string;
  icon: RemixiconComponentType;
  /** Bottom items sit together at the foot of the rail; Deployments leads that group. */
  bottom?: boolean;
  disabled?: boolean;
  /** The section the item stays lit on, when it opens on one of its pages. */
  section?: string;
};
export function workspaceNavigation(
  canView: boolean,
  canEdit: boolean,
  published = true,
  /** What members and customers sent the team: for those who maintain the model. */
  inbox = false,
): WorkspaceNavigationItem[] {
  return [
    ...(canView
      ? [
          // Dashboards sit in the chat route's sidebar; without chat they keep this slot.
          canEdit
            ? { href: "/chat", label: "Chat", icon: MessageSquare }
            : {
                href: DASHBOARDS_HREF,
                label: "Dashboards",
                icon: Dashboards,
                disabled: !published,
              },
          { href: "/datasets", label: "Data Model", icon: Boxes },
          { href: "/apis", label: "APIs", icon: Code2, disabled: !published },
          { href: "/logs", label: "Logs", icon: Logs, disabled: !published },
        ]
      : []),
    ...(canView
      ? [
          {
            href: "/deployments",
            label: "Deployments",
            icon: Deployments,
            bottom: true,
            disabled: !published,
          },
          ...(inbox ? [{ href: INBOX_HREF, label: "Inbox", icon: Inbox, bottom: true }] : []),
          // Settings opens on its first page: linking there directly skips /settings' redirect.
          {
            href: "/settings/projects",
            section: "/settings",
            label: "Settings",
            icon: SettingsIcon,
            bottom: true,
          },
        ]
      : []),
  ];
}
export function WorkspaceNavigation({
  pathname,
  items,
  selectedDraftId,
  inboxCount = null,
}: {
  pathname: string;
  items: WorkspaceNavigationItem[];
  selectedDraftId?: string | null;
  /** The Inbox's open items as the layout counted them. */
  inboxCount?: number | null;
}) {
  const open = useInboxCount(usePathname(), inboxCount);
  return (
    <nav
      aria-label="Primary navigation"
      className="flex min-h-0 flex-1 flex-col items-center gap-1 overflow-y-auto py-3"
    >
      {items.map(({ href, label, icon: Icon, bottom, disabled, section }, index) => {
        // A disabled item can lead the bottom group, so it takes the spacer too.
        const startsBottomGroup = bottom && !items[index - 1]?.bottom;
        const active =
          href === "/datasets"
            ? pathname === href ||
              pathname === "/datasets/review" ||
              pathname === "/datasets/update"
            : // Dashboards live inside Chat, so Chat stays lit on them.
              isActivePath(pathname, section ?? href) ||
              (href === "/chat" && isActivePath(pathname, DASHBOARDS_HREF));
        return (
          <Tooltip key={href}>
            <TooltipTrigger asChild>
              {disabled ? (
                <span
                  tabIndex={0}
                  aria-label={label}
                  aria-disabled="true"
                  className={cn(
                    "flex size-9 shrink-0 cursor-default items-center justify-center rounded-lg text-muted-foreground/40 outline-none focus-visible:ring-2 focus-visible:ring-ring",
                    startsBottomGroup && "mt-auto",
                  )}
                >
                  <Icon className="size-[18px]" aria-hidden="true" />
                </span>
              ) : (
                <Link
                  href={workspaceNavigationHref(href, selectedDraftId)}
                  aria-label={href === INBOX_HREF && open ? `${label}, ${open} open` : label}
                  aria-current={active ? "page" : undefined}
                  className={cn(
                    "relative flex size-9 shrink-0 items-center justify-center rounded-lg outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-bg",
                    startsBottomGroup && "mt-auto",
                    active
                      ? "bg-accent/10 text-accent"
                      : "text-muted-foreground hover:bg-bg-alt hover:text-foreground",
                  )}
                >
                  <Icon className="size-[18px]" aria-hidden="true" />
                  {href === INBOX_HREF && open ? (
                    <span
                      aria-hidden="true"
                      data-slot="inbox-count"
                      className="absolute -right-0.5 -top-0.5 min-w-4 rounded-full bg-primary px-1 text-center text-[10px] font-semibold leading-4 tabular-nums text-primary-foreground"
                    >
                      {open > 99 ? "99+" : open}
                    </span>
                  ) : null}
                  <LinkPendingHint className="absolute bottom-0.5 right-0.5 size-2.5" />
                </Link>
              )}
            </TooltipTrigger>
            <TooltipContent side="right" sideOffset={10}>
              {disabled ? `${label} — publish your first version to enable this` : label}
            </TooltipContent>
          </Tooltip>
        );
      })}
    </nav>
  );
}
