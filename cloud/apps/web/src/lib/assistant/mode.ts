import { readPublishedLedger } from "@/lib/semantic-draft/evidence/ledger-store";
import type { MemberContract } from "@/lib/control-plane/member-contract";
import type { ProvisionedDeploymentTarget } from "@/lib/projects/provisioning";
import { CONTEXT_WINDOW, AUTO_COMPACT_TOKENS, type ChatMode } from "@/lib/assistant/chat";
import { protocolContextToBusinessProfile } from "@/lib/semantic-draft/draft/business-context";
import type { AssistantThread } from "./threads";

/**
 * A Published chat's mode: what is live now, which it reads but never changes.
 * `active` is that release as the member may see it (`readMemberContract`), the
 * one the turn's queries read too. With datasets closed to them, what is written
 * in prose about the whole model (notes, caveats, verified answers) is left out.
 *
 * The business profile is the live release's context, whoever published it
 * (the app or `hypequery deploy`), never a draft's: an unpublished edit must not
 * change what Production says. A release without context has an empty one.
 */
export async function publishedMode(
  target: ProvisionedDeploymentTarget,
  active: Promise<MemberContract | undefined>,
): Promise<ChatMode> {
  const live = await active;
  // Active verified answers, as the resolver's one `verified` matcher reads them.
  // One that names a field this release dropped goes stale here. Never fails the chat.
  const fields = new Set(
    (live?.deployment.datasets ?? []).flatMap((dataset) =>
      [...dataset.measures, ...dataset.dimensions, ...(dataset.filters ?? [])].map(
        (field) => `field:${String(dataset.name)}.${String(field.name)}`,
      ),
    ),
  );
  // Never on a narrowed release: every member's answer over a closed dataset would go stale.
  const settled =
    live && !live.limitedForMember
      ? await import("@/lib/chat-record/feedback")
          .then((feedback) =>
            feedback.settledReadings(target.project.id, (field) => fields.has(field)),
          )
          .catch((error: unknown) => {
            console.error("Verified answers could not be read.", { name: (error as Error)?.name });
            return [];
          })
      : [];
  return {
    kind: "published",
    contract: live?.deployment ?? null,
    businessProfile: protocolContextToBusinessProfile(live?.businessContext),
    ledger:
      live && !live.limitedForMember
        ? await readPublishedLedger(target.project.id, live.releaseIdentity)
        : [],
    ...(live ? { releaseIdentity: live.releaseIdentity } : {}),
    ...(settled.length ? { settled } : {}),
  };
}

/** A thread as the browser renders it; the model's transcript stays on the server. */
export function threadView(thread: AssistantThread) {
  return {
    id: thread.id,
    kind: thread.kind,
    title: thread.title,
    lastActivityAt: thread.lastActivityAt.toISOString(),
    handoffDraft: thread.handoffDraft,
    entries: thread.entries,
    /** A turn is running on the server; the last entry is it, in progress. */
    running: thread.running,
    context: {
      tokens: thread.contextTokens,
      window: CONTEXT_WINDOW,
      autoCompactAt: AUTO_COMPACT_TOKENS,
      compactions: thread.compactions,
      // Compaction needs something to summarize.
      canCompact: thread.messages.length > 1,
    },
  };
}
export type ThreadView = ReturnType<typeof threadView>;
