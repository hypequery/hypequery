"use client";
import type { ConnectAccessMode } from "@/lib/connect/react-setup";
import { APIS_SIDEBAR_KEY, CHAT_SIDEBAR_KEY } from "@/lib/client/workspace-sidebars";
import { useState, type ReactNode } from "react";
import { WorkspaceHeaderTargets, WorkspaceHeaderLoadingTarget } from "./workspace-header";
import Link from "next/link";
import { HypequeryMark } from "@/components/ui/hypequery-mark";
import { SidebarToggleSlot } from "@/components/ui/resizable-sidebar";
import { TooltipProvider } from "@/components/ui/tooltip";
import { usePathname, useSearchParams } from "next/navigation";
import { ConnectDialog } from "@/components/app/connect-dialog";
import type { ProvisionedDeploymentTarget } from "@/lib/projects/provisioning";
import type { LicenseWarning } from "@/lib/entitlements/license";
import { LicenseBanner } from "./license-banner";
import type { AvailableUpdate } from "@/lib/self-hosted/update-check";
import { LOWERCASE_UUID } from "@/lib/id-patterns";
import { can } from "@/lib/organizations/capabilities";
import { WorkspaceNavigation, workspaceNavigation } from "./workspace-navigation";
import { WorkspaceAccountMenu } from "./workspace-account-menu";
import { isActivePath } from "./sidebar-navigation-links";
import { DASHBOARDS_HREF } from "@/lib/dashboards/routes";
import { DeploymentTargetSelector } from "./deployment-target-selector";
import { PublishedDraftSwitcher } from "./published-draft-switcher";
import { isDraftReviewPath, type WorkspaceDraftOption } from "./workspace-selection";
import { FeedbackButton } from "./feedback-button";
import { ClickHouseStatusBanner } from "./clickhouse-status-banner";

export function AppShell({
  children,
  deploymentTargets,
  selectedProjectId,
  connectedProjectIds = [],
  userEmail,
  role,
  managedBy,
  drafts,
  published,
  customerAccessDone = null,
  customerAccessMode = null,
  customerOrigin,
  memberMcp,
  inboxCount = null,
  feedbackEnabled = true,
  hostedOffer,
  update,
  license,
}: {
  children: ReactNode;
  deploymentTargets: ProvisionedDeploymentTarget[];
  selectedProjectId: string;
  /** Projects with a database connection, for the switcher's status. */
  connectedProjectIds?: string[];
  userEmail: string;
  role: string;
  managedBy: "chat" | "code" | null;
  drafts: WorkspaceDraftOption[];
  /** Something is published: Production is live. */
  published: boolean;
  /** Whether Customer access is done, so Connect can offer it; null when unknown. */
  customerAccessDone?: boolean | null;
  /** How the app identifies signed-in users, so Connect shows matching steps. */
  customerAccessMode?: ConnectAccessMode;
  /** The open project's customer origin from configuration, for Connect. */
  customerOrigin: string;
  /** The member connector's URL from configuration, for Connect's MCP prompt. */
  memberMcp?: string;
  /** The Inbox's open items as the layout counted them (Developers and Admins). */
  inboxCount?: number | null;
  /** Server-controlled kill switch for the beta feedback control. */
  feedbackEnabled?: boolean;
  /** On a self-hosted instance: where to ask us to host it. */
  hostedOffer?: string;
  /** On a self-hosted instance, for Admins: a newer release. */
  update?: AvailableUpdate;
  /** On a self-hosted instance, for Admins: a licence that needs renewing. */
  license?: LicenseWarning;
}) {
  const pathname = usePathname();
  const isReview = isDraftReviewPath(pathname);
  const [headerLoading, setHeaderLoading] = useState<HTMLDivElement | null>(null);
  const [headerActions, setHeaderActions] = useState<HTMLDivElement | null>(null);
  const [headerContext, setHeaderContext] = useState<HTMLDivElement | null>(null);
  // Pages whose own controls (Save, unsaved count, the Chat crumb) sit in this header.
  const pageHeader = pathname === "/datasets" || pathname === "/chat";
  // Dashboards sit beside the chat sidebar on the chat route.
  const chatDashboards = isActivePath(pathname, DASHBOARDS_HREF);
  const query = useSearchParams();
  const target =
    deploymentTargets.find((item) => item.project.id === selectedProjectId) ?? deploymentTargets[0];
  const draftId = query.get("draft");
  const validDraftId = draftId !== null && LOWERCASE_UUID.test(draftId) ? draftId : null;
  // Every draft passed in belongs to the selected project.
  const selected = drafts.find((draft) => draft.id === draftId);
  const canView = can(role, "workspace:view");
  const canEdit = can(role, "deployment:publish") && managedBy !== "code";
  const items = workspaceNavigation(
    canView,
    canEdit,
    Boolean(target?.project.currentRevision),
    can(role, "deployment:publish"),
  );
  return (
    <WorkspaceHeaderTargets.Provider
      value={
        pageHeader || isReview
          ? {
              // The Data Model keeps its own context row; only Chat adds a crumb here.
              context: pathname === "/chat" ? headerContext : null,
              actions: headerActions,
            }
          : null
      }
    >
      <WorkspaceHeaderLoadingTarget.Provider value={headerLoading}>
        <TooltipProvider delayDuration={150}>
          <div className="fixed inset-0 flex flex-col overflow-hidden overscroll-none bg-bg">
            <a
              href="#workspace-content"
              className="sr-only z-50 focus:not-sr-only focus:absolute focus:left-16 focus:top-2 focus:rounded focus:bg-bg focus:p-3"
            >
              Skip to content
            </a>
            <header
              className={`flex min-h-11 shrink-0 items-center gap-2 border-b border-border bg-bg/90 px-3 py-2 font-semibold backdrop-blur sm:gap-4 sm:px-5 [&_button]:font-semibold [&_a]:font-semibold ${isReview ? "flex-wrap" : "h-11"}`}
            >
              <Link
                href="/"
                aria-label="hypequery home"
                className="-ml-3 flex w-12 shrink-0 justify-center sm:-ml-5"
              >
                <HypequeryMark className="h-6" />
              </Link>
              <SidebarToggleSlot
                className="-ml-2 sm:-ml-4"
                // The Data model's sidebar (/datasets) is its navigation: always open, no toggle.
                storageKey={
                  (pathname === "/chat" && draftId === null) || (chatDashboards && canEdit)
                    ? CHAT_SIDEBAR_KEY
                    : pathname === "/apis"
                      ? APIS_SIDEBAR_KEY
                      : null
                }
              />
              {canView && target ? (
                <div className="flex min-w-0 items-center gap-2 text-xs">
                  {/* Switch projects, or create one (Admins); Settings › Projects lists them. */}
                  <DeploymentTargetSelector
                    targets={deploymentTargets}
                    selectedProjectId={target.project.id}
                    connectedProjectIds={connectedProjectIds}
                    canCreate={can(role, "project:create")}
                  />
                  <PublishedDraftSwitcher
                    key={selectedProjectId}
                    selectedDraftId={draftId}
                    drafts={drafts}
                    published={published}
                    canCreate={canEdit}
                    canManage={can(role, "deployment:publish")}
                  />
                  {pageHeader ? <div ref={setHeaderContext} className="min-w-0" /> : null}
                </div>
              ) : null}
              <div
                ref={setHeaderLoading}
                className={`${isReview ? "hidden" : "ml-auto flex"} [&>*:not(:first-child)]:hidden`}
              />
              <div
                className={`flex shrink-0 items-center gap-2 ${isReview ? "ml-auto max-w-full flex-wrap" : ""}`}
              >
                {pageHeader || isReview ? <div ref={setHeaderActions} /> : null}
                {feedbackEnabled ? <FeedbackButton /> : null}
                {canView && (draftId === null || validDraftId !== null) ? (
                  <ConnectDialog
                    disabled={!target?.project.currentRevision}
                    accessMode={customerAccessMode}
                    accessDone={customerAccessDone}
                    canApproveMcp={can(role, "mcp:connect")}
                    canManageKeys={can(role, "credentials:manage")}
                    memberMcp={memberMcp}
                    target={target}
                    customerOrigin={customerOrigin}
                    draft={
                      validDraftId
                        ? {
                            id: validDraftId,
                            name: selected?.name,
                            source: selected?.source ?? (pathname === "/chat" ? "chat" : "code"),
                          }
                        : undefined
                    }
                  />
                ) : null}
                {/* The account (CLIs, theme, sign out) is the menu's; Settings is in the rail. */}
                <WorkspaceAccountMenu
                  userEmail={userEmail}
                  cli={can(role, "cli:authorize") && canView}
                  hostedOffer={hostedOffer}
                  update={update}
                />
              </div>
            </header>
            {/* Outside the header, whose backdrop blur would anchor a fixed child to itself. */}
            {feedbackEnabled ? <FeedbackButton placement="floating" /> : null}
            {license ? <LicenseBanner license={license} /> : null}
            {/* Wakes the project's ClickHouse on open; says up front when it can't be reached. */}
            <ClickHouseStatusBanner
              enabled={connectedProjectIds.includes(selectedProjectId)}
              canConfigure={can(role, "connection:manage")}
            />
            <div className="flex min-h-0 flex-1">
              {items.length > 0 ? (
                <aside
                  aria-label="Workspace navigation"
                  className="flex w-12 shrink-0 flex-col border-r border-border bg-card/45"
                >
                  <WorkspaceNavigation
                    pathname={
                      // Review opened from the chat stays under Chat in the navigation.
                      isReview && query.get("from") === "chat" ? "/chat" : pathname
                    }
                    items={items}
                    selectedDraftId={draftId}
                    inboxCount={inboxCount}
                  />
                </aside>
              ) : null}
              <main className="flex min-w-0 flex-1 flex-col overflow-hidden">
                <div
                  id="workspace-content"
                  tabIndex={-1}
                  className={
                    pageHeader ||
                    chatDashboards ||
                    pathname.startsWith("/settings") ||
                    pathname.startsWith("/deployments")
                      ? "flex min-h-0 flex-1 flex-col overflow-hidden outline-none"
                      : "min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-none outline-none"
                  }
                  key={selectedProjectId}
                >
                  {children}
                </div>
              </main>
            </div>
          </div>
        </TooltipProvider>
      </WorkspaceHeaderLoadingTarget.Provider>
    </WorkspaceHeaderTargets.Provider>
  );
}
