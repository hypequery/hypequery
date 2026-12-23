// @vitest-environment jsdom
import { expect, it, vi } from "vitest";
import { announceDraftsChanged, onDraftsChanged } from "./drafts-refresh";

it("tells listeners about each change until they unsubscribe", () => {
  const listener = vi.fn();
  const stop = onDraftsChanged(listener);
  announceDraftsChanged();
  announceDraftsChanged();
  expect(listener).toHaveBeenCalledTimes(2);
  stop();
  announceDraftsChanged();
  expect(listener).toHaveBeenCalledTimes(2);
});
