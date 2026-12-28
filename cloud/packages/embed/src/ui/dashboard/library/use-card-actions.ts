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
  /** Shows a change the host has already saved (its tags). */
  const update = (id: string, change: Partial<T>) =>
    setDashboards((current) =>
      current.map((dashboard) => (dashboard.id === id ? { ...dashboard, ...change } : dashboard)),
    );

  async function rename(id: string, title: string) {
    const before = dashboards.find((dashboard) => dashboard.id === id);
    if (!before) return;
    clear(id);
    update(id, { title } as Partial<T>);
    const result = await api.rename(id, title);
    if (result.ok) {
      update(id, result.value);
      return;
    }
    update(id, { title: before.title } as Partial<T>);
    fail(id, `Couldn’t rename: ${result.message}`);
  }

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

  async function share(id: string, shared: boolean) {
    const before = dashboards.find((dashboard) => dashboard.id === id);
    if (!before) return;
    clear(id);
    update(id, { shared } as Partial<T>);
    const result = await api.share(id, shared);
    if (result.ok) {
      update(id, result.value);
      return;
    }
    update(id, before);
    fail(id, `Couldn’t ${shared ? "share" : "stop sharing"}: ${result.message}`);
  }

  /** Resolves the copy's id, or null with the reason on the original's card. */
  async function duplicate(id: string) {
    clear(id);
    const result = await api.duplicate(id);
    if (result.ok) return result.value.id;
    fail(id, `Couldn’t duplicate: ${result.message}`);
    return null;
  }

  return { dashboards, errors, update, rename, remove, share, duplicate };
}
