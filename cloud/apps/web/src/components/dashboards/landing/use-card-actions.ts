"use client";

import {
  useDashboardCardActions,
  type DashboardCardApi,
} from "@hypequery/embed/internal/dashboard";
import {
  deleteDashboard,
  duplicateDashboard,
  readDashboard,
  saveDashboard,
  type DashboardSummaryJson,
} from "@/lib/dashboards/client";
import { shareDashboard } from "../share-dashboard";

/** The app's session routes behind the shared list's optimistic actions. */
const cloudCardApi: DashboardCardApi<DashboardSummaryJson> = {
  async rename(id, title) {
    const read = await readDashboard(id);
    const result = read.ok
      ? await saveDashboard(id, { ...read.value.document, title }, read.value.revision)
      : read;
    if (!result.ok) return result;
    const { revision, updatedBy, updatedAt } = result.value;
    return { ok: true, value: { title: result.value.title, revision, updatedBy, updatedAt } };
  },
  remove: (id) => deleteDashboard(id),
  async share(id, shared) {
    const result = await shareDashboard(id, shared);
    if (!result.ok) return result;
    return { ok: true, value: { shared: result.value.shared, sharedAt: result.value.sharedAt } };
  },
  duplicate: (id) => duplicateDashboard(id),
};

/**
 * The landing's list with optimistic rename, share and delete
 * (decision 0022 §5), and Duplicate. A failure puts the card back as it was
 * and records why, by dashboard id.
 */
export function useCardActions(initial: readonly DashboardSummaryJson[]) {
  return useDashboardCardActions(initial, cloudCardApi);
}
