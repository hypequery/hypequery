"use client";

import { usePathname, useSearchParams } from "next/navigation";
import { useState } from "react";
import type { DashboardLocation } from "@hypequery/embed/internal/dashboard";

/**
 * The dashboard's view in the page's URL, so a copied link opens the
 * same view. Writes go through `history.replaceState`, which Next keeps in
 * step with `useSearchParams` without a server round trip or a history entry
 * per filter; a navigation to another query is adopted as it arrives.
 */
export function useUrlLocation(): DashboardLocation {
  const params = useSearchParams();
  const pathname = usePathname();
  const external = params.toString();
  const [search, setSearch] = useState(external);
  const [seen, setSeen] = useState(external);
  if (external !== seen) {
    setSeen(external);
    setSearch(external);
  }
  return {
    search,
    replace: (query) => {
      setSearch(query);
      window.history.replaceState(null, "", query ? `${pathname}?${query}` : pathname);
    },
    href: (query) => `${window.location.origin}${pathname}${query ? `?${query}` : ""}`,
  };
}
