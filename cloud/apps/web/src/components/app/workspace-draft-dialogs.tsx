"use client";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import type { WorkspaceDraftOption } from "./workspace-selection";
import { ErrorNotice } from "@/components/ui/error-notice";
import { announceDraftsChanged } from "@/lib/client/drafts-refresh";
import { requestJson, withJson } from "@/lib/client/fetch";
import { useAsyncAction } from "@/lib/client/use-async-action";

export function CreateDraftDialog({
  open,
  setOpen,
  published,
  onCreated,
}: {
  open: boolean;
  setOpen: (open: boolean) => void;
  published: boolean;
  onCreated: (draft: WorkspaceDraftOption) => void;
}) {
  const [name, setName] = useState("");
  const creating = useAsyncAction({ fallback: "Could not create a draft." });
  const create = () =>
    creating.run(async () => {
      const { draft } = await requestJson<{ draft: Omit<WorkspaceDraftOption, "source"> }>(
        "/api/drafts",
        withJson("POST", { name: name.trim() }),
      );
      setOpen(false);
      setName("");
      onCreated({ ...draft, source: "chat" });
      announceDraftsChanged();
    });
  return (
    <Dialog
      open={open}
      onOpenChange={(value) => {
        if (!creating.running) {
          setOpen(value);
          creating.reset();
        }
      }}
    >
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle>New draft</DialogTitle>
          <DialogDescription>
            {published ? "Start from Production." : "Start your first model."} Existing drafts and
            their unsaved changes are kept.
          </DialogDescription>
        </DialogHeader>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void create();
          }}
          className="space-y-4"
        >
          <label className="block space-y-2 text-base" htmlFor="draft-name">
            <span>Draft name</span>
            <Input
              id="draft-name"
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder="revenue-update"
              maxLength={64}
              autoFocus
              required
              disabled={creating.running}
            />
          </label>
          {creating.error ? <ErrorNotice message={creating.error} /> : null}
          <Button
            size="sm"
            type="submit"
            className="w-full"
            disabled={!name.trim()}
            loading={creating.running}
            loadingText="Creating…"
          >
            Create draft
          </Button>
        </form>
      </DialogContent>
    </Dialog>
  );
}
