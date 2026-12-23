const DRAFTS_CHANGED = "hypequery:drafts-refresh";

/** Tells the shell a draft was created, saved or removed, so its list reloads. */
export const announceDraftsChanged = () => {
  window.dispatchEvent(new Event(DRAFTS_CHANGED));
};

/** Calls `listener` after each announced change; returns the unsubscribe. */
export function onDraftsChanged(listener: () => void) {
  window.addEventListener(DRAFTS_CHANGED, listener);
  return () => window.removeEventListener(DRAFTS_CHANGED, listener);
}
