"use client";

import { useState } from "react";

/** What a dashboards list action came back with: the changed fields, or why it failed. */
export type CardActionResult<T> =
  { readonly ok: true; readonly value: T } | { readonly ok: false; readonly message: string };

/** How a surface (the app, the embed) saves a list card's changes. */
export interface DashboardCardApi<T> {
  /** Retitles it; resolves the fields that changed with it (title, revision, editor). */
  rename(id: string, title: string): Promise<CardActionResult<Partial<T>>>;
  remove(id: string): Promise<CardActionResult<unknown>>;
  /** Shares it in the project or tenant, or stops; resolves the fields that changed. */
  share(id: string, shared: boolean): Promise<CardActionResult<Partial<T>>>;
  /** Resolves the copy's id. */
  duplicate(id: string): Promise<CardActionResult<{ readonly id: string }>>;
}

/** Runs a call that throws as a result (the embed's client throws on failure). */
export async function asCardResult<T>(run: () => Promise<T>): Promise<CardActionResult<T>> {
  try {
    return { ok: true, value: await run() };
  } catch (cause) {
    return {
      ok: false,
      message: cause instanceof Error && cause.message ? cause.message : "Something went wrong.",
    };
  }
}

/**
 * The dashboards list with optimistic rename, share and delete
 * (decision 0022 §5), and Duplicate. A failure puts the card back as it was
 * and records why, by dashboard id.
 */
export function useDashboardCardActions<
  T extends { readonly id: string; readonly title: string; readonly shared: boolean },
>(initial: readonly T[], api: DashboardCardApi<T>) {
  const [source, setSource] = useState(initial);
  const [dashboards, setDashboards] = useState(initial);
  const [errors, setErrors] = useState<Record<string, string>>({});
  // A fresh list (after a refresh) replaces local state.
  if (source !== initial) {
    setSource(initial);
    setDashboards(initial);
  }

  const fail = (id: string, message: string) =>
    setErrors((current) => ({ ...current, [id]: message }));
  const clear = (id: string) =>
    setErrors((current) =>
      Object.fromEntries(Object.entries(current).filter(([key]) => key !== id)),
    );
  const update = (id: string, change: Partial<T>) =>
    setDashboards((current) =>
      current.map((dashboard) => (dashboard.id === id ? { ...dashboard, ...change } : dashboard)),
    );

  /** Shows one field changed at once, then the saved fields, or what it was with why it failed. */
  async function change<K extends "title" | "shared">(
    id: string,
    field: K,
    value: T[K],
    save: () => Promise<CardActionResult<Partial<T>>>,
    failed: string,
  ) {
    const before = dashboards.find((dashboard) => dashboard.id === id);
    if (!before) return;
    clear(id);
    const as = (shown: T[K]) => ({ [field]: shown }) as unknown as Partial<T>;
    update(id, as(value));
    const result = await save();
    if (result.ok) return update(id, result.value);
    update(id, as(before[field]));
    fail(id, `Couldn’t ${failed}: ${result.message}`);
  }

  const rename = (id: string, title: string) =>
    change(id, "title", title, () => api.rename(id, title), "rename");

  const share = (id: string, shared: boolean) =>
    change(id, "shared", shared, () => api.share(id, shared), shared ? "share" : "stop sharing");

  async function remove(id: string) {
    const index = dashboards.findIndex((dashboard) => dashboard.id === id);
    if (index < 0) return;
    const removed = dashboards[index]!;
    clear(id);
    setDashboards((current) => current.filter((dashboard) => dashboard.id !== id));
    const result = await api.remove(id);
    if (result.ok) return;
    setDashboards((current) => [...current.slice(0, index), removed, ...current.slice(index)]);
    fail(id, `Couldn’t delete: ${result.message}`);
  }

  /** Resolves the copy's id, or null with the reason on the original's card. */
  async function duplicate(id: string) {
    clear(id);
    const result = await api.duplicate(id);
    if (result.ok) return result.value.id;
    fail(id, `Couldn’t duplicate: ${result.message}`);
    return null;
  }

  return { dashboards, errors, rename, remove, share, duplicate };
}
