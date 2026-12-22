import {
  CLOSED_FEEDBACK,
  OPEN_FEEDBACK,
  closeFeedback,
  countOpenFeedback,
  listCorrections,
  trackFeedbackInDraft,
} from "@/lib/chat-record/feedback";
import {
  countOpenMetricRequests,
  listMetricRequests,
  resolveMetricRequest,
} from "@/lib/assistant/metric-requests";
import {
  feedbackItem,
  requestItem,
  sortInbox,
  type FieldLabel,
  type InboxItem,
} from "./inbox-items";

/** Items one view lists. */
const INBOX_LIMIT = 100;

/**
 * The Inbox (Developers and Admins): what members and customers sent the
 * team, answer feedback and metric requests in one list. Open items wait for
 * someone, or for their draft to publish; closed ones keep the history.
 */
export async function listInbox(
  projectId: string,
  state: "open" | "closed",
  /** The live data model's labels, so steps read "Bookings", not "bookings". */
  labelOf?: FieldLabel,
): Promise<InboxItem[]> {
  const [feedback, requests] = await Promise.all([
    listCorrections(projectId, INBOX_LIMIT, state === "open" ? OPEN_FEEDBACK : CLOSED_FEEDBACK),
    listMetricRequests(projectId, state, INBOX_LIMIT),
  ]);
  return sortInbox(
    [...feedback.map((row) => feedbackItem(row, labelOf)), ...requests.map(requestItem)],
    state,
  ).slice(0, INBOX_LIMIT);
}

/** The open items' count, for the Inbox link. */
export async function countOpenInbox(projectId: string): Promise<number> {
  const [feedback, requests] = await Promise.all([
    countOpenFeedback(projectId),
    countOpenMetricRequests(projectId),
  ]);
  return feedback + requests;
}

export type InboxClose =
  | { readonly source: "request"; readonly id: string; readonly action: "drafted" | "dismissed" }
  | { readonly source: "feedback"; readonly id: string; readonly action: "noChange" | "dismissed" }
  | {
      readonly source: "feedback";
      readonly id: string;
      readonly action: "drafted";
      readonly draftId: string;
    };

/**
 * Closes an open item, or (feedback with "drafted") puts it in the draft just
 * started from it, so that draft's publish releases it. False when the item
 * isn't open in the project.
 */
export async function closeInboxItem(
  input: InboxClose & { readonly projectId: string; readonly userId: string },
): Promise<boolean> {
  if (input.source === "request")
    return resolveMetricRequest({
      projectId: input.projectId,
      id: input.id,
      userId: input.userId,
      resolution: input.action,
    });
  if (input.action === "drafted")
    return trackFeedbackInDraft({
      projectId: input.projectId,
      id: input.id,
      draftId: input.draftId,
    });
  return closeFeedback({
    projectId: input.projectId,
    id: input.id,
    userId: input.userId,
    status: input.action,
  });
}
