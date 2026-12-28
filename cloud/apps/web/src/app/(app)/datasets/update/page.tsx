import { CodeDraftUpdate } from "@/components/deployments/code-draft-update";
import { DraftUpdateReview } from "@/components/semantic-draft/review/draft-update-review";
import { loadDraftUpdatePage } from "@/lib/deployments/draft-page-data";
import { loadDraftPage, type DraftPageProps } from "../draft-page";

export const dynamic = "force-dynamic";
export default async function DraftUpdatePage(props: DraftPageProps) {
  const page = await loadDraftPage(props, "update");
  if ("denied" in page) return page.denied;
  const { draft, member } = page;
  if (draft.source === "code") return <CodeDraftUpdate key={draft.id} draftId={draft.id} />;
  // Loaded here, so the route's loading.tsx is the page's only loading state.
  const initial = await loadDraftUpdatePage(member, draft.id);
  return <DraftUpdateReview key={draft.id} draftId={draft.id} initial={initial} />;
}
