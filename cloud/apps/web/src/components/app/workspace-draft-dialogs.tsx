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
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const create = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setCreating(true);
    setError(null);
    try {
      const response = await fetch("/api/drafts", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: name.trim() }),
      });
      const result = await response.json();
      if (!response.ok) {
        setError(result.error ?? "Could not create a draft.");
        return;
      }
      const draft: WorkspaceDraftOption = {
        ...result.draft,
        source: "chat",
      };
      setOpen(false);
      setName("");
      onCreated(draft);
      window.dispatchEvent(new Event("hypequery:drafts-refresh"));
    } catch {
      setError("Could not create a draft.");
    } finally {
      setCreating(false);
    }
  };
  return (
    <Dialog
      open={open}
      onOpenChange={(value) => {
        if (!creating) {
          setOpen(value);
          setError(null);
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
        <form onSubmit={(event) => void create(event)} className="space-y-4">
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
              disabled={creating}
            />
          </label>
          {error ? <ErrorNotice message={error} /> : null}
          <Button
            size="sm"
            type="submit"
            className="w-full"
            disabled={!name.trim()}
            loading={creating}
            loadingText="Creating…"
          >
            Create draft
          </Button>
        </form>
      </DialogContent>
    </Dialog>
  );
}
