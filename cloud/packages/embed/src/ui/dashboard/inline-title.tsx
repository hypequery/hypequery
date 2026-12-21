"use client";

import { useState } from "react";
import { Input } from "../input";
import { cn } from "../utils";

/**
 * A title edited in place, selected on open so typing replaces it: Enter
 * or leaving the field keeps it, Escape cancels. `onDone` gets the trimmed title, or null when cancelled.
 */
export function InlineTitle({
  label,
  value,
  className,
  onDone,
}: {
  label: string;
  value: string;
  className?: string;
  onDone: (title: string | null) => void;
}) {
  const [draft, setDraft] = useState(value);
  const [finished, setFinished] = useState(false);
  const finish = (title: string | null) => {
    if (finished) return;
    setFinished(true);
    onDone(title);
  };
  return (
    <Input
      aria-label={label}
      autoFocus
      onFocus={(event) => event.currentTarget.select()}
      maxLength={120}
      value={draft}
      className={cn("px-2 py-0", className)}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={() => finish(draft.trim() || null)}
      onKeyDown={(event) => {
        if (event.key === "Enter") finish(draft.trim() || null);
        if (event.key === "Escape") finish(null);
      }}
    />
  );
}
