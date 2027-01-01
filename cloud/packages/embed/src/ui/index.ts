/**
 * @internal The app's own integration surface. Not a customer API.
 *
 * The chat components the app and the embedded chat share (decision 0015 §10):
 * conversation, composer and queue, answer cards and charts,
 * skeletons, the thread list and their primitives (buttons, inputs,
 * selects, popovers, dialogs, tooltips). The headless `useChatThread` drives them
 * through `ChatView`, with a transport for each host.
 */
export * from "./action-menu";
export * from "./answer-card";
export * from "./answer-menu";
export * from "./answer-reading";
export { SHARED_WITH_PRODUCT_TEAM } from "./shared-notice";
export * from "./answer-controls";
export * from "./event-answer-card";
export * from "./charts";
export * from "./assistant-chat";
export * from "./button";
export * from "./chart-rules";
export * from "./chart-type-menu";
export * from "./query-edit";
export * from "./chat";
export * from "./checkbox";
export * from "./code-block";
export * from "./code-tokens";
export * from "./collapsible";
export * from "./composer";
export * from "./conversation";
export * from "./describe-query";
export * from "./dialog";
export * from "./hypequery-mark";
export * from "./input";
export * from "./markdown";
export * from "./mentions";
export * from "./menu-item";
export * from "./popover";
export * from "./portal";
export * from "./query-error";
export * from "./result-frame";
export * from "./error-notice";
export * from "./search-input";
export * from "./select";
export * from "./skeleton";
export * from "./table";
export * from "./tabs";
export * from "./textarea";
export * from "./thread-groups";
export * from "./thread-list";
export * from "./info-tip";
export * from "./tooltip";
export * from "./turn-steps";
export * from "./types";
export * from "./use-chat-thread";
export * from "./use-queued-query";
export {
  FOLLOW_INTERVAL_MS,
  type ChatSendRequest,
  type ChatStreamEvent,
  type ChatThreadView,
  type ChatTransport,
  type ChatTurnControls,
  type ChatTurnEnd,
  type ChatTurnOutcome,
  type UseChatThreadOptions,
} from "./chat-thread-model";
export { cn } from "./utils";
