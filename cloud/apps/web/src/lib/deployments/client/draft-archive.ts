import type { readArchivedDraft } from "@/lib/deployments/draft-archive";
import { announceDraftsChanged } from "@/lib/client/drafts-refresh";
import { draftJson } from "@/lib/semantic-draft/client/fetch";

export type ArchivedDraftSnapshot = Awaited<ReturnType<typeof readArchivedDraft>>;

export async function loadArchivedDraft(id: string) {
  const { archive } = await draftJson<{ archive: ArchivedDraftSnapshot }>(
    `/api/drafts/${encodeURIComponent(id)}/archive`,
    { fallback: "Could not load the archived draft." },
  );
  return archive;
}

/** Reopens exactly the archive given (or the current one), and returns where to open it. */
export async function reopenDraft(id: string, snapshot?: ArchivedDraftSnapshot) {
  const archive = snapshot ?? (await loadArchivedDraft(id));
  await draftJson(`/api/drafts/${encodeURIComponent(id)}/reopen`, {
    json: {
      expectedBaseRevision: archive.baseRevision,
      expectedReleaseIdentity: archive.releaseIdentity,
    },
    fallback: "Could not reopen the draft.",
  });
  announceDraftsChanged();
  return `/datasets?draft=${encodeURIComponent(id)}`;
}
