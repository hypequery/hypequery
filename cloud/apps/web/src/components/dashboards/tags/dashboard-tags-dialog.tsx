"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { ErrorNotice } from "@/components/ui/error-notice";
import { Input } from "@/components/ui/input";
import { requestJson, withJson } from "@/lib/client/fetch";
import { useAsyncAction } from "@/lib/client/use-async-action";
import { setDashboardTag, type DashboardSummaryJson } from "@/lib/dashboards/client";
import { MAX_TAG_NAME, type DashboardTag } from "@/lib/dashboards/tags";

/**
 * A dashboard's tags: tick to add, untick to remove, or make a new one. Changing
 * a limited tag changes who sees the dashboard, so it says how and asks first.
 */
export function DashboardTagsDialog({
  dashboard,
  canManage,
  onChange,
  onClose,
}: {
  dashboard: DashboardSummaryJson;
  /** An Owner or Admin, who may take a limited tag off. */
  canManage: boolean;
  onChange: (tags: readonly DashboardTag[]) => void;
  onClose: () => void;
}) {
  const [tags, setTags] = useState<readonly DashboardTag[] | null>(null);
  const [name, setName] = useState("");
  const [asking, setAsking] = useState<{ tag: DashboardTag; on: boolean } | null>(null);
  const loading = useAsyncAction({ fallback: "Could not load the tags." });
  const saving = useAsyncAction({ fallback: "Could not change the tags." });
  const { run: load } = loading;
  useEffect(() => {
    void load(async () =>
      setTags((await requestJson<{ tags: DashboardTag[] }>("/api/dashboard-tags")).tags),
    );
  }, [load]);

  const on = new Set(dashboard.tags.map((tag) => tag.id));
  const save = (tag: DashboardTag, add: boolean) =>
    saving.run(async () => {
      const result = await setDashboardTag(dashboard.id, tag.id, add);
      if (!result.ok) throw new Error(result.message);
      onChange(result.value.tags);
      setAsking(null);
    });
  const create = () =>
    saving.run(async () => {
      const { tag } = await requestJson<{ tag: DashboardTag }>(
        "/api/dashboard-tags",
        withJson("POST", { name }),
      );
      setTags((current) => [...(current ?? []), tag].sort((a, b) => a.name.localeCompare(b.name)));
      setName("");
      const result = await setDashboardTag(dashboard.id, tag.id, true);
      if (!result.ok) throw new Error(result.message);
      onChange(result.value.tags);
    });

  if (asking)
    return (
      <ConfirmDialog
        open
        title={asking.on ? `Add “${asking.tag.name}”?` : `Remove “${asking.tag.name}”?`}
        description={
          asking.on
            ? `This tag is limited to groups. While the dashboard is shared, only whoever made it, organisation Owners and Admins, and members of those groups can open it. With several limited tags, a person needs access to each one.${
                canManage ? "" : " Only an Owner or Admin can take the tag off again."
              }`
            : "This tag limits who can open the dashboard. Without it, more people may see it."
        }
        confirmLabel={asking.on ? "Add tag" : "Remove tag"}
        pendingLabel="Saving…"
        pending={saving.running}
        error={saving.error}
        onConfirm={() => void save(asking.tag, asking.on)}
        onCancel={() => {
          saving.reset();
          setAsking(null);
        }}
      />
    );

  const error = loading.error ?? saving.error;
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle className="text-lg">Tags</DialogTitle>
          <DialogDescription>On “{dashboard.title}”.</DialogDescription>
        </DialogHeader>
        {tags?.length ? (
          <ul className="max-h-60 space-y-1 overflow-y-auto">
            {tags.map((tag) => {
              const checked = on.has(tag.id);
              const locked = checked && tag.restricted && !canManage;
              return (
                <li key={tag.id}>
                  <label className="flex items-start gap-2.5 py-1 text-base">
                    <Checkbox
                      className="mt-0.5"
                      checked={checked}
                      disabled={saving.running || locked}
                      onChange={() =>
                        tag.restricted ? setAsking({ tag, on: !checked }) : void save(tag, !checked)
                      }
                    />
                    <span className="min-w-0">
                      <span className="block truncate text-foreground">{tag.name}</span>
                      {tag.restricted ? (
                        <span className="block text-muted-foreground">
                          Limited to groups
                          {locked ? ". Only an Owner or Admin can take it off" : ""}
                        </span>
                      ) : null}
                    </span>
                  </label>
                </li>
              );
            })}
          </ul>
        ) : tags ? (
          <p className="text-base text-muted-foreground">No tags yet.</p>
        ) : null}
        <form
          className="flex gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            if (name.trim()) void create();
          }}
        >
          <Input
            aria-label="New tag"
            placeholder="New tag"
            value={name}
            maxLength={MAX_TAG_NAME}
            onChange={(event) => setName(event.target.value)}
          />
          <Button
            type="submit"
            size="sm"
            variant="outline"
            disabled={!name.trim() || saving.running}
          >
            Add
          </Button>
        </form>
        {error ? <ErrorNotice message={error} /> : null}
      </DialogContent>
    </Dialog>
  );
}
