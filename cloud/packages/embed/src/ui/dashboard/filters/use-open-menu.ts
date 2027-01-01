"use client";

import { useState } from "react";
import type { ChipMenu } from "./types";

/** A chip's menu, from the part that opened it, or a field menu that adds a filter. */
type Menu = ChipMenu | "add";

/**
 * The one menu open among a list of filters, by what it is on: a chip's key,
 * or for a field menu, its list's.
 */
export function useOpenMenu(adding: string | null = null) {
  const [open, setOpen] = useState<{ readonly on: string; readonly menu: Menu } | null>(
    adding === null ? null : { on: adding, menu: "add" },
  );
  return {
    /** Opens a menu in place of any other; null closes it, unless another opened meanwhile. */
    show: (on: string, menu: Menu | null) =>
      setOpen((current) => (menu ? { on, menu } : current?.on === on ? null : current)),
    close: () => setOpen(null),
    /** The part of a chip its menu is open from. */
    chip: (on: string): ChipMenu | null =>
      open?.on === on && open.menu !== "add" ? open.menu : null,
    /** Whether a list's field menu is open. */
    adding: (on: string) => open?.on === on && open.menu === "add",
  };
}
