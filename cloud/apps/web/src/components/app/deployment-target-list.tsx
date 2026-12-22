import Link from "next/link";
import { RiAddLine as Plus, RiCheckLine as Check } from "@remixicon/react";
import { Button } from "@/components/ui/button";
import type { ProvisionedDeploymentTarget } from "@/lib/projects/provisioning";
import { ErrorNotice } from "@/components/ui/error-notice";

/** A project's state as a dot and a word, as the Production/draft switcher shows versions. */
export function projectState(connected: boolean, published: boolean) {
  return published
    ? { dot: "bg-success", label: "Published" }
    : connected
      ? { dot: "bg-amber-600", label: "Not published" }
      : { dot: "bg-text-dim", label: "Needs a connection" };
}

/**
 * The project switcher's list, laid out like the Production/draft switcher:
 * a row per project with its state, the open one checked, and New project
 * and Settings › Projects at the foot.
 */
export function DeploymentTargetList({
  targets,
  currentProjectId,
  connectedProjects,
  switching,
  canCreate,
  error,
  onSelect,
  onCreate,
  onNavigate,
}: {
  targets: ProvisionedDeploymentTarget[];
  currentProjectId: string;
  connectedProjects: Set<string>;
  switching: boolean;
  canCreate: boolean;
  error: string | null;
  onSelect: (projectId: string) => void;
  onCreate: () => void;
  /** Closes the switcher when a link in it is followed. */
  onNavigate?: () => void;
}) {
  return (
    <>
      <div className="p-2">
        <p className="px-3 pb-1 pt-1 text-xs font-medium uppercase tracking-wide text-text-dim">
          Projects
        </p>
        <div className="max-h-64 overflow-y-auto">
          {targets.map((target) => {
            const active = target.project.id === currentProjectId;
            const state = projectState(
              connectedProjects.has(target.project.id),
              Boolean(target.project.currentRevision),
            );
            return (
              <Button
                key={target.project.id}
                type="button"
                aria-current={active ? "true" : undefined}
                variant="ghost"
                size="sm"
                disabled={switching}
                onClick={() => onSelect(target.project.id)}
                className={`h-auto w-full justify-start gap-2 rounded-lg px-3 py-2.5 text-xs ${active ? "bg-border/40" : ""}`}
              >
                <span aria-hidden className={`size-2 shrink-0 rounded-full ${state.dot}`} />
                <span className="truncate font-semibold">{target.project.name}</span>
                {active ? (
                  <Check aria-label="Open now" className="ml-auto size-3.5 shrink-0" />
                ) : (
                  <span className="ml-auto shrink-0 font-normal text-text-dim">{state.label}</span>
                )}
              </Button>
            );
          })}
        </div>
      </div>
      {error ? <ErrorNotice message={error} className="border-t border-border px-3 py-2" /> : null}
      <div className="flex items-center justify-between border-t border-border p-3">
        {canCreate ? (
          <Button type="button" variant="outline" size="sm" onClick={onCreate}>
            <Plus className="size-3.5" />
            New project
          </Button>
        ) : (
          <span />
        )}
        <Link
          href="/settings/projects"
          className="text-xs text-primary hover:underline"
          onClick={onNavigate}
        >
          Manage projects
        </Link>
      </div>
    </>
  );
}
