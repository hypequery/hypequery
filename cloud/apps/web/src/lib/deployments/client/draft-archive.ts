import type { readArchivedDraft } from "@/lib/deployments/draft-archive";
import { errorOf } from "@/lib/semantic-draft/client/fetch";
export type ArchivedDraftSnapshot = Awaited<ReturnType<typeof readArchivedDraft>>;
export async function loadArchivedDraft(id: string): Promise<ArchivedDraftSnapshot> {
  const response = await fetch(`/api/drafts/${encodeURIComponent(id)}/archive`, {
    cache: "no-store",
  });
  if (!response.ok) throw new Error(await errorOf(response, "Could not load the archived draft."));
  return ((await response.json()) as { archive: ArchivedDraftSnapshot }).archive;
}
export async function reopenDraft(id: string, snapshot?: ArchivedDraftSnapshot) {
  const archive = snapshot ?? (await loadArchivedDraft(id));
  const response = await fetch(`/api/drafts/${encodeURIComponent(id)}/reopen`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      expectedBaseRevision: archive.baseRevision,
      expectedReleaseIdentity: archive.releaseIdentity,
    }),
  });
  if (!response.ok) throw new Error(await errorOf(response, "Could not reopen the draft."));
  window.dispatchEvent(new Event("hypequery:drafts-refresh"));
  return `/datasets?draft=${encodeURIComponent(id)}`;
}
