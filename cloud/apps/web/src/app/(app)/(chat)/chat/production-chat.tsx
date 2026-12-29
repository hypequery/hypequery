import Link from "next/link";
import { redirect } from "next/navigation";
import { connectionTarget } from "@/components/app/connection-target";
import { LimitedDataNotice } from "@/components/app/limited-data-notice";
import { ChatUnavailable } from "@/components/assistant/chat-unavailable";
import { PublishedChat } from "@/components/assistant/published/published-chat";
import { publishedChatProps } from "@/lib/assistant/published-chat-props";
import { publishedStarters } from "@/lib/assistant/published-starters";
import { hasClickHouseConnection } from "@/lib/clickhouse/connection-store";
import type { ActiveDeploymentContract } from "@/lib/control-plane/active-contract";
import { readMemberContract } from "@/lib/control-plane/member-contract";
import { seesEveryDataset } from "@/lib/dataset-access/member";
import { scopedByColumn } from "@/lib/customer-access/contract-customer-scope";
import { listProjectDrafts } from "@/lib/deployments/drafts";
import { getCurrentPublishedVersion } from "@/lib/deployments/versions";
import { customerEndpointOrigin } from "@/lib/endpoints/customer-host";
import { PLACEHOLDER_APP_ORIGIN } from "@/lib/endpoints/placeholder-origin";
import { oauthIssuer } from "@/lib/mcp-oauth/metadata";
import { can } from "@/lib/organizations/capabilities";
import { openWorkingDraft } from "@/lib/semantic-draft/draft-view";
import type { ChatBeside, ChatPageInput } from "./chat-page-input";

type Drafts = Awaited<ReturnType<typeof listProjectDrafts>>;

/** Chat on Production for the model's editors; before the first publish, their draft's chat. */
export async function productionChat({
  target,
  role,
  userId,
  beside,
  justPublished,
  heldDraftId,
}: ChatPageInput & {
  readonly beside: ChatBeside;
  /** The address the first publish leads to: the chat says what went live. */
  readonly justPublished: boolean;
  /** A draft whose measures were held back from what was published. */
  readonly heldDraftId: string | null;
}) {
  const [version, drafts, active] = await Promise.all([
    getCurrentPublishedVersion(target.project.id),
    listProjectDrafts(target.project.id),
    readMemberContract({ projectId: target.project.id, userId }, target.target),
  ]);
  if (!version.currentVersion) return firstDraftChat({ target, role, userId }, drafts);
  // A draft holds the whole model, so there is none to continue in for a member who can't see it.
  const open = active?.limitedForMember ? [] : drafts;
  const held = open.find((draft) => draft.id === heldDraftId && draft.source === "chat");
  return (
    <>
      {held ? (
        <p className="shrink-0 border-b border-border px-4 py-3 text-base">
          Passing measures are published. Held measures remain in{" "}
          <Link className="underline" href={`/chat?draft=${encodeURIComponent(held.id)}`}>
            {held.name}
          </Link>
          , ready to edit and verify.
        </p>
      ) : null}
      <PublishedChat
        {...publishedChatProps(active?.deployment, open, role)}
        {...beside}
        welcome={active && justPublished ? welcomeOf(target, role, active) : null}
      />
    </>
  );
}

/** Nothing is published yet: the chat opens on the draft being set up, starting it if needed. */
async function firstDraftChat({ target, role, userId }: ChatPageInput, drafts: Drafts) {
  if (!(await hasClickHouseConnection(target.project.id))) redirect("/onboarding/clickhouse");
  if (!(await seesEveryDataset(target.project.id, userId))) return <LimitedDataNotice />;
  const chats = drafts.filter((draft) => draft.source === "chat");
  const draft = chats.find((item) => item.createdByUserId === userId) ?? chats[0];
  // The chat always opens on its draft's address, so the page is drawn once, not
  // again (remounted) when the draft's id arrives. A member's first visit starts it.
  const opened = draft ?? (await openWorkingDraft(target, userId));
  if ("id" in opened) redirect(`/chat?draft=${encodeURIComponent(opened.id)}`);
  return (
    <ChatUnavailable
      message={opened.error}
      connection={opened.connection}
      canManageConnection={can(role, "connection:manage")}
    />
  );
}

/** What went live, and how to connect to it, for the chat's first message after publishing. */
function welcomeOf(
  target: ChatPageInput["target"],
  role: string,
  { deployment, activationRevision }: ActiveDeploymentContract,
) {
  const { endpoint, mcp, teamMcp } = connectionTarget({
    target,
    // Required at start-up, so the placeholder is only ever seen in a test.
    origin: oauthIssuer() ?? PLACEHOLDER_APP_ORIGIN,
    customerOrigin: customerEndpointOrigin(target.project.endpointSlug),
  });
  return {
    host: new URL(endpoint).host,
    datasets: deployment.datasets.map((dataset) => ({
      name: dataset.name,
      description: dataset.description ?? null,
      measures: dataset.measures.length,
      dimensions: dataset.dimensions.length,
      scopedBy: scopedByColumn(dataset),
      path: dataset.endpoint?.path ?? null,
    })),
    // The MCP URL isn't secret; approving a client is Admin-only.
    connection: can(role, "workspace:view")
      ? {
          mcp,
          teamMcp,
          queryScope: `${target.project.id}:${activationRevision}`,
          canManageKeys: can(role, "credentials:manage"),
          answers: publishedStarters(deployment, role),
        }
      : undefined,
  };
}
