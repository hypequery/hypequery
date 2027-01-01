"use client";

import { useState } from "react";
import { RiAddLine as Plus } from "@remixicon/react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { ErrorNotice } from "@/components/ui/error-notice";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { useAsyncAction } from "@/lib/client/use-async-action";
import { slugify } from "@/lib/onboarding/workspace-slug";
import { projectsApi } from "@/lib/projects/client";

/**
 * "New project", beside the page's title, and the dialog that names it. The
 * new project becomes the selected one and opens on its Data Model, ready to
 * connect.
 */
export function CreateProjectDialog() {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const create = useAsyncAction();
  // Creating leaves the page, so the button stays busy until then.
  const [leaving, setLeaving] = useState(false);
  const busy = create.running || leaving;
  const trimmed = name.trim();
  const slug = slugify(trimmed);

  const changeOpen = (next: boolean) => {
    if (busy) return;
    setOpen(next);
    setName("");
    create.reset();
  };
  const submit = () =>
    create.run(async () => {
      await projectsApi.create(trimmed);
      setLeaving(true);
      window.location.assign("/datasets");
    });

  return (
    <Dialog open={open} onOpenChange={changeOpen}>
      <DialogTrigger asChild>
        <Button type="button" size="sm">
          <Plus aria-hidden />
          New project
        </Button>
      </DialogTrigger>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle>New project</DialogTitle>
          <DialogDescription className="sr-only">
            It opens ready to connect a database.
          </DialogDescription>
        </DialogHeader>
        <form
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (slug && !busy) void submit();
          }}
        >
          <Field
            id="new-project-name"
            label="Project name"
            {...(slug
              ? {
                  hint: (
                    <>
                      Its address will use <span className="font-mono">{slug}</span>.
                    </>
                  ),
                }
              : {})}
          >
            <Input
              id="new-project-name"
              value={name}
              maxLength={80}
              placeholder="e.g. Analytics"
              onChange={(event) => setName(event.target.value)}
            />
          </Field>
          {create.error ? <ErrorNotice message={create.error} /> : null}
          <div className="flex justify-end gap-2">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={busy}
              onClick={() => changeOpen(false)}
            >
              Cancel
            </Button>
            <Button type="submit" size="sm" loading={busy} loadingText="Creating…" disabled={!slug}>
              Create project
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
