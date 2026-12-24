"use client";
import type { ReactNode } from "react";
import {
  AssistantChat as SharedAssistantChat,
  type AssistantChatConfig as SharedAssistantChatConfig,
} from "@hypequery/embed/internal/ui";
import type { ApprovalMode } from "@/lib/assistant/changes";
import type { ThreadTurn } from "@/lib/assistant/threads";
import { ApprovalModePicker } from "./approval-mode";
import { ContextMeter } from "./chat-tools";
import type { AssistantChat as AssistantChatState } from "./use-assistant-chat";
import { PlanLimitNotice } from "@/components/billing/plan-limit-notice";
import { isPlanLimitMessage } from "@/lib/billing/plan-limits";
import { ErrorNotice } from "@/components/ui/error-notice";

export type { ChatStarter } from "@hypequery/embed/internal/ui";

/** The shared chat's config, plus what only the app's assistant chats have. */
export type AssistantChatConfig = SharedAssistantChatConfig<ThreadTurn> & {
  /** Shows the mode picker: whether edits wait for approval. */
  readonly approval?: {
    readonly mode: ApprovalMode;
    readonly onChange: (mode: ApprovalMode) => void;
  };
  /** The context meter; on unless turned off. */
  readonly tools?: { readonly context?: boolean };
};

/**
 * The app's assistant chat: the shared chat (packages/embed) with the draft
 * mode picker and the context meter in its toolbar. Compacting and applying a
 * change set hold sending, as a running reply does.
 */
export function AssistantChat({
  chat,
  config,
}: {
  chat: AssistantChatState;
  config: AssistantChatConfig;
}) {
  const { approval, tools, toolbarStart, toolbarEnd, extras, ...shared } = config;
  const busy = Boolean(config.busy);
  return (
    <SharedAssistantChat
      chat={chat}
      config={{
        ...shared,
        renderError: (message) =>
          isPlanLimitError(message) ? (
            <PlanLimitNotice message={message} />
          ) : (
            <ErrorNotice message={message} />
          ),
        held: Boolean(config.held) || chat.compacting || chat.deciding !== null,
        // A turn the server kept after it was stopped or couldn't finish says so under it.
        extras: (entry, index, live) => (
          <>
            {!live && entry.status === "stopped" ? (
              <TurnEndNote>Stopped. What it did so far is kept.</TurnEndNote>
            ) : null}
            {!live && entry.status === "failed" ? (
              <TurnEndNote>
                Didn&apos;t finish{entry.error ? `: ${entry.error}` : "."} What it did so far is
                kept.
              </TurnEndNote>
            ) : null}
            {extras?.(entry, index, live)}
          </>
        ),
        toolbarStart: (
          <>
            {toolbarStart}
            {approval ? (
              <ApprovalModePicker
                mode={approval.mode}
                onChange={approval.onChange}
                disabled={config.readOnly}
              />
            ) : null}
          </>
        ),
        toolbarEnd: (
          <>
            {tools?.context === false ? null : (
              <ContextMeter
                context={chat.context}
                compacting={chat.compacting}
                disabled={config.readOnly || busy || !chat.threadId}
                onCompact={() => void chat.compact()}
              />
            )}
            {toolbarEnd}
          </>
        ),
      }}
    />
  );
}

/** Billing refusals need more visual weight than a transient chat failure. */
export function isPlanLimitError(message: string) {
  return isPlanLimitMessage(message);
}

function TurnEndNote({ children }: { children: ReactNode }) {
  return <p className="text-base text-muted-foreground">{children}</p>;
}
