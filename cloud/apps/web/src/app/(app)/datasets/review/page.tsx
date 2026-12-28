import { DraftPublishReview } from "@/components/semantic-draft/review/draft-publish-review";
import { loadDraftReviewPage } from "@/lib/deployments/draft-page-data";
import { loadDraftPage, type DraftPageProps } from "../draft-page";

export const dynamic = "force-dynamic";
export default async function DraftReviewPage(props: DraftPageProps) {
  const page = await loadDraftPage(props, "review");
  if ("denied" in page) return page.denied;
  const { draft, member } = page;
  // Loaded here, so the route's loading.tsx is the page's only loading state.
  const initial = await loadDraftReviewPage(member, draft.id);
  return <DraftPublishReview key={draft.id} draftId={draft.id} initial={initial} />;
}
