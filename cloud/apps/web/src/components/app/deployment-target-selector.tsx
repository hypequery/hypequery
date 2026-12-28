"use client";

import { useId, useMemo, useState } from "react";
import { RiArrowDownSLine as ChevronDown } from "@remixicon/react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import type { ProvisionedDeploymentTarget } from "@/lib/projects/provisioning";
import { DeploymentTargetCreateForm } from "./deployment-target-create-form";
import { DeploymentTargetList, projectState } from "./deployment-target-list";
import { targetSwitchHref } from "./workspace-selection";
import { useAsyncAction } from "@/lib/client/use-async-action";
import { projectsApi } from "@/lib/projects/client";

export function DeploymentTargetSelector({
  targets,
  selectedProjectId,
  connectedProjectIds,
  canCreate,
}: {
  targets: ProvisionedDeploymentTarget[];
  selectedProjectId: string;
  connectedProjectIds: string[];
  canCreate: boolean;
}) {
  const labelId = useId();
  const [open, setOpen] = useState(false);
  const [adding, setAdding] = useState(false);
  // Switching and creating each run once at a time and keep their own error; once
  // either succeeds the page is leaving, so both stay locked until it has gone.
  const switchTarget = useAsyncAction();
  const create = useAsyncAction();
  const [leaving, setLeaving] = useState(false);
  const switching = switchTarget.running || leaving;
  const creating = create.running || leaving;
  const [name, setName] = useState("");
  const connectedProjects = useMemo(() => new Set(connectedProjectIds), [connectedProjectIds]);
  // The open project stays named until the reload lands: the page is still its.
  const selectedTarget =
    targets.find((target) => target.project.id === selectedProjectId) ?? targets[0];

  function selectTarget(projectId: string) {
    if (projectId === selectedProjectId || leaving) return;
    return switchTarget.run(async () => {
      await projectsApi.open(projectId);
      setLeaving(true);
      setOpen(false);
      window.location.assign(targetSwitchHref(window.location.pathname));
    });
  }

  function createTarget(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (leaving) return;
    return create.run(async () => {
      await projectsApi.create(name.trim());
      setLeaving(true);
      window.location.assign("/datasets");
    });
  }

  if (!selectedTarget) return null;
  const state = projectState(
    connectedProjects.has(selectedTarget.project.id),
    Boolean(selectedTarget.project.currentRevision),
  );
  return (
    <Popover
      open={open}
      onOpenChange={(nextOpen) => {
        setOpen(nextOpen);
        if (!nextOpen) {
          setAdding(false);
          switchTarget.reset();
          create.reset();
        }
      }}
    >
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          loading={switching}
          aria-label="Select project"
          aria-describedby={labelId}
          className="h-7 min-w-0 gap-2 rounded-md px-1.5 text-xs hover:bg-border/40"
        >
          {/* Published is the normal state, so only the others get a dot. */}
          {state.label === "Published" || switching ? null : (
            <span aria-hidden className={`size-1.5 shrink-0 rounded-full ${state.dot}`} />
          )}
          <span id={labelId} className="max-w-36 truncate font-semibold sm:max-w-44">
            {selectedTarget.project.name}
          </span>
          {/* Busy from the click until the new project's page loads, still naming this one. */}
          {switching ? (
            <span className="text-text-dim">Switching…</span>
          ) : (
            <span className="sr-only">{state.label}</span>
          )}
          <ChevronDown className="size-3 text-text-dim" />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        sideOffset={10}
        className="w-[320px] max-w-[calc(100vw-2rem)] overflow-hidden rounded-xl p-0 text-xs"
      >
        {adding ? (
          <DeploymentTargetCreateForm
            value={name}
            creating={creating}
            error={create.error}
            onChange={setName}
            onBack={() => {
              setAdding(false);
              create.reset();
            }}
            onSubmit={(event) => void createTarget(event)}
          />
        ) : (
          <DeploymentTargetList
            targets={targets}
            currentProjectId={selectedProjectId}
            connectedProjects={connectedProjects}
            switching={switching}
            canCreate={canCreate}
            error={switchTarget.error}
            onSelect={(id) => void selectTarget(id)}
            onNavigate={() => setOpen(false)}
            onCreate={() => {
              setName("");
              create.reset();
              setAdding(true);
            }}
          />
        )}
      </PopoverContent>
    </Popover>
  );
}
