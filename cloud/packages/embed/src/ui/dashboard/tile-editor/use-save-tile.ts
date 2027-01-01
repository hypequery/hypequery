"use client";

import { useRef, useState } from "react";

/** A tile editor's save: one at a time, and a failed one leaves the editor open to try again. */
export function useSaveTile() {
  const [status, setStatus] = useState<"idle" | "saving" | "failed">("idle");
  // Set at once, unlike `status`: a second submit before the re-render starts nothing.
  const running = useRef(false);
  return {
    saving: status === "saving",
    error: status === "failed" ? "The tile didn't save. Try again." : null,
    /** `onSave` resolves false, or throws, when it didn't save. */
    save: async (onSave: () => unknown) => {
      if (running.current) return;
      running.current = true;
      setStatus("saving");
      try {
        setStatus((await onSave()) === false ? "failed" : "idle");
      } catch {
        setStatus("failed");
      } finally {
        running.current = false;
      }
    },
  };
}
