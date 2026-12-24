import { draftWorkspaceHref } from "@/components/app/workspace-selection";
import type { InboxItem } from "@/lib/assistant/inbox-items";

const KIND_LABEL: Record<InboxItem["kind"], string> = {
  flag: "Flag",
  correction: "Correction",
  request: "Request",
};

/** "Flag #12", or "Request" for an item without a number. */
export const itemName = (item: InboxItem) =>
  `${KIND_LABEL[item.kind]}${item.number !== null ? ` #${item.number}` : ""}`;

export const itemKey = (item: Pick<InboxItem, "source" | "id">) => `${item.source}:${item.id}`;

/** The address of the draft an item waits in, or null. */
export const itemDraftHref = (item: InboxItem) =>
  item.status === "inDraft" && item.draft?.id
    ? draftWorkspaceHref({ id: item.draft.id, source: "chat" })
    : null;

/** Where the item stands, in a few words. */
export function statusLine(item: InboxItem) {
  const by = item.closedBy ? ` by ${item.closedBy}` : "";
  switch (item.status) {
    case "inDraft":
      return `In draft${item.draft?.name ? ` ${item.draft.name}` : ""}`;
    case "released":
      // No numbered versions.
      return "Fixed and published";
    // The team's reply, which its sender is shown.
    case "noChange":
      return `The answer is right${by}`;
    case "dismissed":
      return `${item.source === "request" ? "Won't do" : "Won't change"}${by}`;
    case "drafted":
      return `Done${by}`;
    default:
      return null;
  }
}

export type InboxReply = {
  readonly action: "noChange" | "dismissed" | "drafted";
  readonly label: string;
};

/** How an item can be closed: a reply its sender is shown ("Reviewed by your team: …"). */
export const REPLIES: Record<InboxItem["source"], readonly InboxReply[]> = {
  feedback: [
    { action: "noChange", label: "The answer is right" },
    { action: "dismissed", label: "Won't change" },
  ],
  request: [
    { action: "drafted", label: "Done" },
    { action: "dismissed", label: "Won't do" },
  ],
};

/**
 * An item as plain text, for an issue in the repository a code-managed
 * project ships from: what it is, the answer, the words, the proposed change.
 */
export function itemText(item: InboxItem) {
  return [
    `${itemName(item)}${item.title ? `: ${item.title}` : ""}${item.step ? ` (${item.step})` : ""}`,
    item.question ? `They asked: “${item.question}”` : null,
    item.words
      ? item.source === "feedback"
        ? `“${item.words}”`
        : item.words
      : item.fix || item.kind === "request"
        ? null
        : "No comment",
    item.fix ? `Proposed: ${item.fix}` : null,
    item.cause ? `Cause: ${item.cause}` : null,
    item.change ? `In the draft: ${item.change}` : null,
    `From ${item.from}${item.thumbsDown ? " (thumbs down)" : ""}, ${item.createdAt.slice(0, 10)}, in the hypequery Inbox.`,
  ]
    .filter(Boolean)
    .join("\n");
}
