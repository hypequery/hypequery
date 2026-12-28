"use client";
import { useCallback, useState } from "react";
import { usePathname, useSearchParams } from "next/navigation";
import { modelPageFromParams, modelPageSearch, type ModelPage } from "./model-navigation";

/** The Data model's route: its pages live in this route's search parameters. */
export const DATA_MODEL_PATH = "/datasets";

/**
 * Which Data model page is open. On the Data model's route the URL says, so
 * every page deep-links and survives a reload; moving between pages only
 * updates the URL (the model is already here), so drafts keep their edits.
 * Elsewhere, e.g. beside the chat, the page is local state.
 */
export function useModelNavigation(initial: ModelPage | null = null) {
  // Null outside the app router (tests, embeds): then the page is local state.
  const params = useSearchParams() as URLSearchParams | null;
  const pathname = usePathname() as string | null;
  const synced = params !== null && pathname === DATA_MODEL_PATH;
  const [local, setLocal] = useState<ModelPage | null>(initial);
  const requested = synced ? modelPageFromParams(params) : local;

  const navigate = useCallback(
    (page: ModelPage, { replace = false }: { replace?: boolean } = {}) => {
      if (!synced) {
        setLocal(page);
        return;
      }
      const search = modelPageSearch(new URLSearchParams(window.location.search), page);
      // The app router follows history updates, so useSearchParams re-renders with the page.
      window.history[replace ? "replaceState" : "pushState"](
        null,
        "",
        `${DATA_MODEL_PATH}?${search}`,
      );
    },
    [synced],
  );
  const hrefFor = useCallback(
    (page: ModelPage) =>
      `${DATA_MODEL_PATH}?${modelPageSearch(params ?? new URLSearchParams(), page)}`,
    [params],
  );
  return { requested, navigate, hrefFor: synced ? hrefFor : undefined };
}
