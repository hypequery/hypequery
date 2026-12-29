"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { RiCloseLine as Remove } from "@remixicon/react";
import { IconButton } from "@/components/ui/button";
import { requestJson } from "@/lib/client/fetch";
import { useAsyncAction } from "@/lib/client/use-async-action";

/** What the pages that say who sees what share: Groups, Dashboard tags and Dataset access. */

/** Saves a change, then reads the page again; a failure shows above the tables. */
export type SaveAccess = (url: string, init: RequestInit) => Promise<boolean>;

export const groupUrl = (groupId: string) => `/api/member-groups/${encodeURIComponent(groupId)}`;

export const ACTIONS_COLUMN = { className: "w-12 text-right" };
export const actionsHeader = () => <span className="sr-only">Actions</span>;

/** Saving changes to access, and the one being asked about in a dialog. */
export function useAccessChanges<Asking>() {
  const router = useRouter();
  const [asking, setAsking] = useState<Asking | null>(null);
  const action = useAsyncAction({ fallback: "Could not save. Try again." });
  const save: SaveAccess = async (url, init) =>
    (await action.run(async () => {
      await requestJson(url, init);
      setAsking(null);
      router.refresh();
      return true;
    })) ?? false;
  return {
    asking,
    ask: (next: Asking) => {
      action.reset();
      setAsking(() => next);
    },
    stopAsking: () => {
      action.reset();
      setAsking(null);
    },
    save,
    remove: (url: string) => void save(url, { method: "DELETE" }),
    busy: action.running,
    error: action.error,
  };
}

/** A name with a button that takes it away. */
export function Removable({
  name,
  label,
  disabled,
  onRemove,
}: {
  name: string;
  label: string;
  disabled: boolean;
  onRemove: () => void;
}) {
  return (
    <span className="inline-flex max-w-full items-center gap-0.5 rounded-md bg-border/40 pl-2 text-foreground">
      <span className="truncate">{name}</span>
      <IconButton
        type="button"
        variant="ghost"
        tooltip={label}
        aria-label={label}
        disabled={disabled}
        className="size-6 [&_svg]:size-3.5"
        onClick={onRemove}
      >
        <Remove aria-hidden />
      </IconButton>
    </span>
  );
}
