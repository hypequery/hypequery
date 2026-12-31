import { useState } from "react";

const storageKey = (release: string) => `hq:unscoped-data-dismissed:${release}`;

function wasDismissed(release: string) {
  try {
    return window.localStorage.getItem(storageKey(release)) === "1";
  } catch {
    return false;
  }
}

/**
 * Whether this browser dismissed the warning about data any API key can read,
 * and a way to. It's kept per release, so a new one warns again.
 */
export function useDismissedWarning(release: string | null) {
  // Also held here, so it's dismissed for this visit when nothing can be stored.
  const [dismissed, setDismissed] = useState<string | null>(null);
  const dismiss = () => {
    if (release === null) return;
    setDismissed(release);
    try {
      window.localStorage.setItem(storageKey(release), "1");
    } catch {
      /* Dismissed for this visit only. */
    }
  };
  return {
    dismissed: release !== null && (dismissed === release || wasDismissed(release)),
    dismiss,
  };
}
