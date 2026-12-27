"use client";
import type { ReactNode } from "react";
import { usePathname, useSearchParams } from "next/navigation";
import { workspaceNavigationHref } from "@/components/app/workspace-selection";
import { SidebarNavigation } from "@/components/ui/content-sidebar";
import { LinkPendingHint } from "@/components/app/sidebar-navigation-links";

export const DEPLOYMENTS_PAGES = [
  { href: "/deployments", label: "Releases" },
  { href: "/deployments/drafts", label: "Drafts" },
] as const;

/** One table per page: Releases and Drafts share the sidebar, like Settings. */
export function DeploymentsNavigation({ children }: { children?: ReactNode }) {
  const pathname = usePathname();
  const draftId = useSearchParams().get("draft");
  return (
    <div className="flex h-full min-h-0 flex-1 flex-col overflow-hidden md:flex-row">
      <aside
        aria-label="Deployments sidebar"
        className="w-full shrink-0 border-b border-border bg-bg-alt/20 md:w-56 md:border-b-0 md:border-r"
      >
        <SidebarNavigation
          label="Deployments sections"
          items={DEPLOYMENTS_PAGES.map((item) => ({
            ...item,
            // The open draft stays open while looking at Releases and Drafts.
            href: workspaceNavigationHref(item.href, draftId),
            id: item.href,
            // Version pages are opened from Releases and stay under it.
            active:
              pathname === item.href ||
              (item.href === "/deployments" && pathname.startsWith("/deployments/versions")),
            // Rendered inside the section's link, so it shows that link's navigation.
            trailing: <LinkPendingHint />,
          }))}
        />
      </aside>
      <div className="min-h-0 min-w-0 flex-1 overflow-y-auto">{children}</div>
    </div>
  );
}
