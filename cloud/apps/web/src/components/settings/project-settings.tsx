"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { ActionMenuItem, MoreActionsMenu } from "@/components/ui/action-menu";
import { DataTable } from "@/components/ui/data-table";
import type { DataTableColumnDef as ColumnDef } from "@/components/ui/data-table-features";
import { ErrorNotice } from "@/components/ui/error-notice";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useAsyncAction } from "@/lib/client/use-async-action";
import { slugify } from "@/lib/onboarding/workspace-slug";
import { projectsApi } from "@/lib/projects/client";
import { useRouter } from "next/navigation";

export type ProjectRow = {
  readonly id: string;
  readonly name: string;
  readonly slug: string;
  readonly connected: boolean;
  readonly live: boolean;
  readonly current: boolean;
};

const status = (project: ProjectRow) =>
  project.live
    ? "Published"
    : project.connected
      ? "Connected, not published"
      : "Needs a connection";

/** A project with its open action; the callback rides in the row so the columns stay stable. */
type ProjectListRow = {
  project: ProjectRow;
  /** Another project is opening or one is being created. */
  busy: boolean;
  opening: boolean;
  canRename: boolean;
  open: () => void;
  rename: () => void;
};

const projectColumns: ColumnDef<ProjectListRow>[] = [
  {
    id: "project",
    header: "Project",
    cell: ({ row: { original } }) => (
      <span className="font-medium text-foreground">
        {original.project.name}
        {original.project.current ? (
          <span className="ml-1.5 font-normal text-muted-foreground">(open now)</span>
        ) : null}
      </span>
    ),
  },
  {
    id: "slug",
    header: "Slug",
    cell: ({ row }) => (
      <span className="font-mono text-muted-foreground">{row.original.project.slug}</span>
    ),
    meta: { className: "hidden sm:table-cell" },
  },
  {
    id: "status",
    header: "Status",
    cell: ({ row }) => (
      <span className="text-muted-foreground">
        {row.original.opening ? "Opening…" : status(row.original.project)}
      </span>
    ),
  },
  {
    id: "actions",
    header: () => <span className="sr-only">Actions</span>,
    cell: ({ row: { original } }) =>
      !original.canRename && original.project.current ? null : (
        <MoreActionsMenu
          label={`Options for ${original.project.name}`}
          tooltip="Options"
          width="w-40"
        >
          {original.project.current ? null : (
            <ActionMenuItem
              aria-label={`Open ${original.project.name}`}
              disabled={original.busy}
              onSelect={original.open}
            >
              Open project
            </ActionMenuItem>
          )}
          {original.canRename ? (
            <ActionMenuItem
              aria-label={`Rename ${original.project.name}`}
              disabled={original.busy}
              onSelect={original.rename}
            >
              Rename project
            </ActionMenuItem>
          ) : null}
        </MoreActionsMenu>
      ),
    meta: { className: "w-12 text-right" },
  },
];

/**
 * The organisation's projects (decision 0014 §8): each with whether it is
 * connected and published, a way to switch to it, and, for Owners and
 * Admins, a new one. A new project becomes the selected one and opens on its
 * Data Model, ready to connect.
 */
export function ProjectSettings({
  projects,
  canCreate,
}: {
  projects: readonly ProjectRow[];
  canCreate: boolean;
}) {
  const router = useRouter();
  const [projectRows, setProjectRows] = useState([...projects]);
  const [name, setName] = useState("");
  // Opening and creating leave the page, so the row or button that did it stays busy until then.
  const change = useAsyncAction();
  const [leavingFor, setLeavingFor] = useState<string | null>(null);
  const rename = useAsyncAction();
  const isChanging = (key: string) => change.isRunning(key) || leavingFor === key;
  const busy = change.running || leavingFor !== null || rename.running;
  const [renaming, setRenaming] = useState<ProjectRow | null>(null);
  const [renameName, setRenameName] = useState("");
  const closeRename = () => {
    setRenaming(null);
    rename.reset();
  };

  /** Changes the open project, then opens its data model. */
  const openAfter = (key: string, task: () => Promise<unknown>) =>
    void change.run(
      async () => {
        await task();
        setLeavingFor(key);
        window.location.assign("/datasets");
      },
      { key },
    );

  const saveName = () =>
    rename.run(async () => {
      if (!renaming || !renameName.trim()) return;
      const saved = await projectsApi.rename(renaming.slug, renameName.trim());
      setProjectRows((current) =>
        current.map((project) =>
          project.id === renaming.id ? { ...project, name: saved.name } : project,
        ),
      );
      setRenaming(null);
      router.refresh();
    });

  const trimmed = name.trim();
  const slug = slugify(trimmed);
  return (
    <div className="space-y-4">
      <DataTable
        columns={projectColumns}
        data={projectRows.map((project) => ({
          project,
          busy,
          opening: isChanging(project.id),
          canRename: canCreate,
          open: () => openAfter(project.id, () => projectsApi.open(project.id)),
          rename: () => {
            change.reset();
            setRenaming(project);
            setRenameName(project.name);
          },
        }))}
        pageSize={25}
        getRowId={(row) => row.project.id}
        ariaLabel="Projects"
        emptyMessage="No projects yet."
      />
      {canCreate ? (
        <form
          className="flex flex-wrap items-end gap-2 border-t border-border pt-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (slug) openAfter("new", () => projectsApi.create(trimmed));
          }}
        >
          <Field id="new-project-name" label="New project" className="min-w-48 flex-1">
            <Input
              id="new-project-name"
              value={name}
              maxLength={80}
              placeholder="e.g. Analytics"
              onChange={(event) => setName(event.target.value)}
            />
          </Field>
          <Button
            type="submit"
            size="sm"
            loading={isChanging("new")}
            loadingText="Creating…"
            disabled={!slug || busy}
          >
            Create project
          </Button>
          {slug ? (
            <p className="w-full text-xs text-muted-foreground">
              Its address will use <span className="font-mono">{slug}</span>. It opens ready to
              connect a database.
            </p>
          ) : null}
        </form>
      ) : (
        <p className="text-base text-muted-foreground">
          An organisation owner or admin can create projects.
        </p>
      )}
      {change.error ? <ErrorNotice message={change.error} /> : null}
      <Dialog
        open={renaming !== null}
        onOpenChange={(open) => {
          if (!open && !rename.running) closeRename();
        }}
      >
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>Rename project</DialogTitle>
            <DialogDescription className="sr-only">
              The display name changes. The slug and every project URL stay the same.
            </DialogDescription>
          </DialogHeader>
          <form
            className="space-y-4"
            onSubmit={(event) => {
              event.preventDefault();
              void saveName();
            }}
          >
            <Field id="rename-project-name" label="Project name">
              <Input
                id="rename-project-name"
                value={renameName}
                maxLength={80}
                onChange={(event) => setRenameName(event.target.value)}
              />
            </Field>
            {rename.error ? <ErrorNotice message={rename.error} /> : null}
            <div className="flex justify-end gap-2">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={rename.running}
                onClick={closeRename}
              >
                Cancel
              </Button>
              <Button
                type="submit"
                size="sm"
                loading={rename.running}
                loadingText="Renaming…"
                disabled={!renameName.trim()}
              >
                Rename
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
