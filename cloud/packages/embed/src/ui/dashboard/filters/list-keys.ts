import type { KeyboardEvent } from "react";

const ITEMS = '[role="option"]:not([disabled]), [role="menuitemradio"]:not([disabled])';

/**
 * ↑ and ↓ through a menu's items, with focus on the item itself so Space and
 * ↵ press it. ↑ from the first item returns to the menu's search field, and
 * typing on an item goes back to the search.
 */
export function moveThroughList(event: KeyboardEvent<HTMLElement>) {
  const container = event.currentTarget;
  const items = [...container.querySelectorAll<HTMLElement>(ITEMS)];
  const search = container.querySelector<HTMLInputElement>('input[type="search"]');
  const at = items.indexOf(document.activeElement as HTMLElement);
  if (event.key === "ArrowDown" || event.key === "ArrowUp") {
    event.preventDefault();
    const step = event.key === "ArrowDown" ? 1 : -1;
    const next = at === -1 ? (step === 1 ? 0 : items.length - 1) : at + step;
    if (next < 0 || next >= items.length) search?.focus();
    else items[next]?.focus();
    return;
  }
  if (
    at !== -1 &&
    search &&
    event.key.length === 1 &&
    event.key !== " " &&
    !event.metaKey &&
    !event.ctrlKey &&
    !event.altKey
  )
    search.focus();
}
