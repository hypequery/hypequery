"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { RiAddLine as Plus } from "@remixicon/react";
import { DashboardCollection } from "@hypequery/embed/internal/dashboard";
import { PageHeading } from "@/components/app/page-heading";
import { Button } from "@/components/ui/button";
import { SearchInput } from "@/components/ui/search-input";
import { DashboardThemeScope } from "@/components/dashboards/theme/dashboard-theme-scope";
import { DashboardThemePicker } from "@/components/dashboards/theme/theme-picker";
import {
  blankDashboard,
  createDashboard,
  type DashboardSummaryJson,
} from "@/lib/dashboards/client";
import { DEFAULT_DASHBOARD_THEME, type DashboardTheme } from "@/lib/dashboards/theme";
import { dashboardHref } from "@/lib/dashboards/routes";
import { DashboardCard } from "./dashboard-card";
import { DashboardCardMenu } from "./dashboard-card-menu";
import { DashboardTagsDialog } from "@/components/dashboards/tags/dashboard-tags-dialog";
import { MultiSelect } from "@/components/ui/multi-select";
import { useCardActions } from "./use-card-actions";
import { ErrorNotice } from "@/components/ui/error-notice";

/** Re-reads the clock each minute after hydration, so "edited …" stays current. */
function useNow() {
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => {
    const update = () => setNow(Date.now());
    update();
    const interval = window.setInterval(update, 60_000);
    return () => window.clearInterval(interval);
  }, []);
  return now;
}

/**
 * The Dashboards landing (decision 0022 §5): the member's own
 * dashboards under Mine, and those others shared with the project under
 * Shared with me, read-only, which they can duplicate. The list itself is
 * shared with the embed's dashboards panel.
 */
export function DashboardsLanding({
  dashboards: initial,
  canEdit,
  chat = true,
  canEditTheme = canEdit,
  canDeleteAll = false,
  theme: initialTheme = DEFAULT_DASHBOARD_THEME,
}: {
  dashboards: readonly DashboardSummaryJson[];
  /** Make, duplicate and change one's own dashboards (`chat:ask`). */
  canEdit: boolean;
  /** The project has a chat; one managed in code doesn't. */
  chat?: boolean;
  /** Set the project's dashboard theme, which every dashboard shares (editors only). */
  canEditTheme?: boolean;
  /** Admins also delete and tag dashboards others shared (moderation); others only their own. */
  canDeleteAll?: boolean;
  /** The project's dashboard theme, which colours the card previews. */
  theme?: DashboardTheme;
}) {
  const router = useRouter();
  const { dashboards, errors, update, rename, remove, share, duplicate } = useCardActions(initial);
  const [theme, setTheme] = useState(initialTheme);
  const now = useNow();
  const [query, setQuery] = useState("");
  const [tagNames, setTagNames] = useState<readonly string[]>([]);
  const [tagging, setTagging] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Only tags on dashboards this member can open, so the filter names nothing else.
  const offered = [
    ...new Set(dashboards.flatMap((dashboard) => dashboard.tags.map((tag) => tag.name))),
  ].sort((a, b) => a.localeCompare(b));
  // A tag taken off its last dashboard stops filtering.
  const chosen = tagNames.filter((name) => offered.includes(name));
  const shown = dashboards.filter((dashboard) =>
    chosen.every((name) => dashboard.tags.some((tag) => tag.name === name)),
  );
  const tagged = dashboards.find((dashboard) => dashboard.id === tagging);

  async function copy(id: string) {
    const copied = await duplicate(id);
    if (copied) router.push(dashboardHref(copied));
  }

  async function create() {
    setCreating(true);
    setError(null);
    const result = await createDashboard(blankDashboard());
    if (result.ok) {
      router.push(dashboardHref(result.value.id));
      return;
    }
    setError(result.message);
    setCreating(false);
  }

  return (
    <div className="w-full space-y-5 p-4 sm:px-8 sm:py-6">
      <PageHeading
        title="Dashboards"
        description={
          canEdit && chat
            ? "Built on Published. Ask chat to make one, or start blank."
            : "Built on Published."
        }
        aside={
          <div className="flex flex-wrap items-center gap-3">
            <div className="w-full sm:w-52">
              <SearchInput
                placeholder="Search dashboards"
                className="h-8"
                aria-label="Search dashboards"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
              />
            </div>
            {offered.length ? (
              <MultiSelect
                ariaLabel="Filter by tag"
                placeholder="All tags"
                className="h-8 min-h-8 w-36"
                options={offered.map((name) => ({ value: name, label: name }))}
                value={chosen}
                onChange={setTagNames}
              />
            ) : null}
            {canEditTheme ? <DashboardThemePicker theme={theme} onChange={setTheme} /> : null}
            {canEdit ? (
              <Button
                size="sm"
                onClick={create}
                disabled={creating}
                // Visible as "New": the page already says these are dashboards.
                aria-label={creating ? undefined : "New dashboard"}
              >
                <Plus aria-hidden="true" />
                {creating ? "Creating…" : "New"}
              </Button>
            ) : null}
          </div>
        }
      />
      {error ? <ErrorNotice message={error} /> : null}
      <DashboardCollection
        dashboards={shown}
        query={query}
        filtered={chosen.length > 0}
        canEdit={canEdit}
        creating={creating}
        onCreate={create}
        emptyAction={
          chat ? (
            <Link href="/chat" className="text-foreground underline">
              Open chat
            </Link>
          ) : null
        }
        newHint={chat ? "or ask chat: “dashboard of weekly revenue”" : null}
        wrapGrid={(grid) => <DashboardThemeScope theme={theme}>{grid}</DashboardThemeScope>}
        renderCard={(dashboard) => (
          <DashboardCard
            dashboard={dashboard}
            now={now}
            error={errors[dashboard.id]}
            actions={
              canEdit ? (
                <DashboardCardMenu
                  dashboard={dashboard}
                  canDelete={dashboard.mine || (canDeleteAll && dashboard.shared)}
                  onRename={(title) => void rename(dashboard.id, title)}
                  onShare={(shared) => void share(dashboard.id, shared)}
                  {...(dashboard.mine || canDeleteAll
                    ? { onTags: () => setTagging(dashboard.id) }
                    : {})}
                  onDuplicate={() => void copy(dashboard.id)}
                  onDelete={() => void remove(dashboard.id)}
                />
              ) : null
            }
          />
        )}
      />
      {tagged ? (
        <DashboardTagsDialog
          dashboard={tagged}
          canManage={canDeleteAll}
          onChange={(tags) => update(tagged.id, { tags })}
          onClose={() => setTagging(null)}
        />
      ) : null}
    </div>
  );
}
