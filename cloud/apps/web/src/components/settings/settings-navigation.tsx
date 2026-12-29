"use client";
import type { ReactNode } from "react";
import { SidebarNavigation } from "@/components/ui/content-sidebar";
import { usePathname, useSearchParams } from "next/navigation";
import { workspaceNavigationHref } from "@/components/app/workspace-selection";
import { LinkPendingHint } from "@/components/app/sidebar-navigation-links";

type NavItem = {
  readonly href: string;
  readonly label: string;
  readonly group?: string;
  /** Sub-pages: the sidebar lists them under the section, which expands and collapses. */
  readonly children?: readonly { readonly href: string; readonly label: string }[];
};

/**
 * Customer access pages: what you set up to put hypequery in front of your customers,
 * Setup first as it's the first thing you do. A customer's own page
 * (`/settings/customers/[id]`) is under Customers. MCP sign-in is in Setup;
 * each customer's MCP users are on its page.
 */
export const CUSTOMER_PAGES = [
  { href: "/settings/customers/setup", label: "Setup" },
  { href: "/settings/customers", label: "Customers" },
  { href: "/settings/customers/permission-sets", label: "Permission sets" },
  { href: "/settings/customers/limits", label: "Limits" },
  { href: "/settings/customers/context", label: "Context" },
] as const;

const within = (pathname: string, href: string) =>
  pathname === href || pathname.startsWith(`${href}/`);

/** The sub-page a path is in: the longest one containing it, so a customer's page keeps Customers. */
export function activeChild(
  pathname: string,
  children: readonly { readonly href: string }[],
): string | null {
  let best: string | null = null;
  for (const { href } of children) {
    if (within(pathname, href) && (best === null || href.length > best.length)) best = href;
  }
  return best;
}

export function SettingsNavigation({
  canViewWorkspace,
  canManageOrganization,
  canManageKeys,
  canReadAudit = false,
  canViewAccess = false,
  canViewLicense = false,
  children,
}: {
  canViewWorkspace: boolean;
  canManageOrganization: boolean;
  canManageKeys: boolean;
  canReadAudit?: boolean;
  /** Customer access: who sees which customer's rows. */
  canViewAccess?: boolean;
  /** The instance's licence: Admins of a self-hosted instance. */
  canViewLicense?: boolean;
  children?: ReactNode;
}) {
  const pathname = usePathname();
  const draftId = useSearchParams().get("draft");
  // This project's pages, Keys before Customer access as it's the one opened most; then the organisation's.
  const project = "This project";
  const organisation = "Organisation";
  const items: NavItem[] = [
    ...(canViewWorkspace
      ? [{ href: "/settings/clickhouse", label: "Connection", group: project }]
      : []),
    ...(canManageOrganization
      ? [{ href: "/settings/dataset-access", label: "Dataset access", group: project }]
      : []),
    ...(canManageKeys ? [{ href: "/settings/keys", label: "Keys", group: project }] : []),
    { href: "/settings/dashboards", label: "Dashboards", group: project },
    ...(canViewAccess
      ? [
          {
            href: "/settings/customers",
            label: "Customer access",
            group: project,
            children: CUSTOMER_PAGES,
          },
        ]
      : []),
    ...(canViewWorkspace
      ? [
          { href: "/settings/projects", label: "Projects", group: organisation },
          { href: "/settings/usage", label: "Usage", group: organisation },
        ]
      : []),
    ...(canManageOrganization
      ? [
          { href: "/settings/members", label: "Organisation & members", group: organisation },
          { href: "/settings/groups", label: "Groups", group: organisation },
          { href: "/settings/dashboard-tags", label: "Dashboard tags", group: organisation },
        ]
      : []),
    ...(canReadAudit ? [{ href: "/settings/audit", label: "Audit log", group: organisation }] : []),
    ...(canViewLicense
      ? [{ href: "/settings/licence", label: "Licence", group: "This instance" }]
      : []),
  ];

  const link = (href: string) => workspaceNavigationHref(href, draftId);
  return (
    <div className="flex h-full min-h-0 flex-1 flex-col overflow-hidden md:flex-row">
      <aside
        aria-label="Settings sidebar"
        className="flex w-full shrink-0 flex-col border-b border-border bg-bg-alt/20 md:w-60 md:border-b-0 md:border-r"
      >
        <SidebarNavigation
          label="Settings sections"
          items={items.map((item) => {
            const children = item.children;
            return {
              // A section and its first page share a path, so the section's id says which it is.
              id: children ? `section:${item.href}` : item.href,
              label: item.label,
              group: item.group,
              ...(children
                ? {
                    // A section expands in place to its pages; the open page's opens by itself.
                    children: children.map((child) => ({
                      id: child.href,
                      label: child.label,
                      active: child.href === activeChild(pathname, children),
                      href: link(child.href),
                      trailing: <LinkPendingHint />,
                    })),
                  }
                : {
                    active: pathname === item.href,
                    href: link(item.href),
                    // Rendered inside the link, so it shows that link's navigation.
                    trailing: <LinkPendingHint />,
                  }),
            };
          })}
        />
      </aside>
      <div className="min-h-0 min-w-0 flex-1 overflow-y-auto">{children}</div>
    </div>
  );
}
