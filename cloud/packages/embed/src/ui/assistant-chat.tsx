"use client";
import type { ReactNode } from "react";
import { ChatSuggestion, ChatSuggestions } from "./chat";
import { AssistantMark } from "./assistant-mark";
import { mentionedIn, withoutMention } from "./mentions";
import { cn } from "./utils";
import {
  AssistantComposer,
  ComposerInput,
  ComposerMentions,
  ComposerQueue,
  ComposerSend,
  ComposerSpacer,
  ComposerToolbar,
} from "./composer";
import {
  Conversation,
  ConversationEntries,
  ConversationSkeleton,
  FollowNewTurns,
} from "./conversation";
import type { AnswerActions, ChatTurn, ChatView, QueuedMessage, TurnAnswer } from "./types";
import { ErrorNotice } from "./error-notice";

/**
 * A suggestion chip: sends a message, fills the composer for the person to
 * finish, or runs the page's own action (`onSelect`), e.g. opening a panel.
 */
export type ChatStarter = {
  readonly label: string;
  readonly fill?: string;
  readonly onSelect?: () => void;
};

/** Semantic composer state for a host-supplied composer. */
export type AssistantComposerSlotProps = {
  readonly input: string;
  readonly setInput: (value: string) => void;
  readonly submit: (text?: string) => void;
  readonly queued: readonly QueuedMessage[];
  readonly removeQueued: (id: number) => void;
  readonly queueHeld: boolean;
  readonly running: boolean;
  readonly canStop: boolean;
  readonly stop: () => void;
  readonly disabled: boolean;
  readonly placeholder?: string;
};

/**
 * What differs between chats. Everything is optional; the app's draft,
 * Production and onboarding chats and the embedded chat are each one of these.
 */
export type AssistantChatConfig<T extends ChatTurn = ChatTurn> = {
  /**
   * A new chat's heading. With one, an empty chat centres the heading, the
   * composer and the starters; the first message moves the composer down.
   */
  readonly emptyTitle?: string;
  /** A line under `emptyTitle`. */
  readonly emptyDescription?: string;
  /** Shown while the chat is empty, in the conversation (without `emptyTitle`). */
  readonly greeting?: ReactNode;
  /** Always above the turns, in place of the greeting. */
  readonly intro?: ReactNode;
  /** A status line at the top, e.g. that a draft was started from Published. */
  readonly notice?: ReactNode;
  readonly starters?: readonly ChatStarter[];
  /** Under the starters while a new chat is empty, e.g. a card on what the data holds. */
  readonly emptyFooter?: ReactNode;
  readonly placeholder?: string;
  /** Datasets the composer offers after `@`. */
  readonly mentionOptions?: readonly string[];
  /** Composer toolbar content on the left, e.g. "Production · read-only" or a mode picker. */
  readonly toolbarStart?: ReactNode;
  /** Toolbar content after that, before the send button, e.g. a context meter. */
  readonly toolbarEnd?: ReactNode;
  /** Below a turn's reply: a change set, a draft offer. */
  readonly extras?: (entry: T, index: number, live: boolean) => ReactNode;
  /** Draws an answer card in place of the default one. */
  readonly renderAnswer?: (answer: TurnAnswer) => ReactNode;
  /** Draws the person's message without exposing the default chat markup. */
  readonly renderUserMessage?: (turn: T, live: boolean) => ReactNode;
  /** Draws the assistant message wrapper around replies, cards and activity. */
  readonly renderAssistantMessage?: (turn: T, live: boolean, children: ReactNode) => ReactNode;
  /** Draws the assistant's current activity. */
  readonly renderActivity?: (label: string) => ReactNode;
  /** Replaces the empty-state heading while retaining the chat layout. */
  readonly renderEmptyState?: (title: string, description?: string) => ReactNode;
  /** Replaces load and turn errors. */
  readonly renderErrorState?: (message: string, retry?: () => void) => ReactNode;
  /** Replaces the composer control; notices and errors remain above it. */
  readonly renderComposer?: (props: AssistantComposerSlotProps) => ReactNode;
  /** Actions on each answer card, e.g. the app's "Add to dashboard" on Production. */
  readonly answerActions?: AnswerActions;
  /** Each turn gets `id="turn-N"`, for a host that scrolls to one (the app's trace). */
  readonly anchorTurns?: boolean;
  /** After the turns, e.g. a saved notice or a publish prompt. */
  readonly afterEntries?: ReactNode;
  /** Above the composer, e.g. failing checks. */
  readonly aboveComposer?: ReactNode;
  /** Overrides the standard inline error notice, e.g. for a host-specific callout. */
  readonly renderError?: (message: string) => ReactNode;
  /** Handles the composer instead of sending, e.g. onboarding's first questions. */
  readonly onSend?: (text: string) => void;
  /** Something else is working on this chat, e.g. its draft; sending waits for it. */
  readonly busy?: boolean;
  /** Holds sending without locking the composer, e.g. while a change set is applied. */
  readonly held?: boolean;
  readonly readOnly?: boolean;
  readonly disabled?: boolean;
  readonly className?: string;
};

/**
 * An assistant chat assembled from the blocks: conversation, starters,
 * status lines and composer, configured by `config`. Drafts, Published and
 * onboarding share it; anything specific to one comes in through the config.
 */
export function AssistantChat<T extends ChatTurn = ChatTurn>({
  chat,
  config,
}: {
  chat: ChatView<T>;
  config: AssistantChatConfig<T>;
}) {
  // A turn is running however this page learned of it: sent here, rejoined, or followed
  // after a reload. Stop shows, and the composer queues.
  const replying = chat.running;
  const busy = Boolean(config.busy) || replying;
  const turns = chat.entries.filter((entry) => entry.kind === "turn");
  const ready = !chat.loading && !chat.loadError;
  // Sending is held while something else works on the chat; typing is not.
  const held = busy || Boolean(config.held);
  const locked = config.readOnly || config.disabled || chat.loading;
  const options = config.onSend ? [] : (config.mentionOptions ?? []);
  const mentioned = mentionedIn(chat.input, options);
  const send = (text?: string) => {
    if (!config.onSend && held) return void chat.enqueue(text ?? chat.input, mentioned);
    if (!config.onSend)
      return void chat.send(text, text === undefined ? { mentions: mentioned } : {});
    // Enter submits even while the send button is disabled.
    if (held) return;
    const value = (text ?? chat.input).trim();
    if (value) config.onSend(value);
  };

  // A new chat with nothing in it yet: the heading and composer sit in the middle.
  const empty = Boolean(
    config.emptyTitle && ready && !chat.entries.length && !config.intro && !config.notice,
  );

  // Starters stay put while something else runs (e.g. a rescan); they are only disabled.
  const showStarters = Boolean(
    config.starters?.length && ready && !turns.length && !config.readOnly,
  );
  const starters = showStarters ? (
    <ChatSuggestions className={empty ? "justify-center pt-2" : undefined}>
      {config.starters!.map((starter) => (
        <ChatSuggestion
          key={starter.label}
          disabled={held}
          onClick={() => {
            if (starter.onSelect) return starter.onSelect();
            if (starter.fill === undefined) send(starter.label);
            else chat.setInput(starter.fill);
          }}
        >
          {starter.label}
        </ChatSuggestion>
      ))}
    </ChatSuggestions>
  ) : null;
  const composerPlaceholder =
    held && !config.onSend ? "Type to queue a message for after this reply…" : config.placeholder;
  const composerControl = config.renderComposer ? (
    config.renderComposer({
      input: chat.input,
      setInput: chat.setInput,
      submit: send,
      queued: chat.queued,
      removeQueued: chat.unqueue,
      queueHeld: chat.queueHeld && !held,
      running: replying,
      canStop: chat.canStop,
      stop: chat.stop,
      disabled: Boolean(locked),
      ...(composerPlaceholder ? { placeholder: composerPlaceholder } : {}),
    })
  ) : (
    <AssistantComposer onSubmit={() => send()}>
      <ComposerMentions
        mentions={mentioned}
        onRemove={(name) => chat.setInput(withoutMention(chat.input, name))}
      />
      <ComposerInput
        aria-label="Message to the assistant"
        value={chat.input}
        onValueChange={chat.setInput}
        mentionOptions={options}
        rows={2}
        disabled={locked}
        placeholder={composerPlaceholder}
      />
      <ComposerToolbar>
        {config.toolbarStart}
        {config.toolbarEnd}
        <ComposerSpacer />
        <ComposerSend
          replying={replying}
          canStop={chat.canStop}
          onStop={chat.stop}
          disabled={locked || !chat.input.trim() || (held && Boolean(config.onSend))}
        />
      </ComposerToolbar>
    </AssistantComposer>
  );
  const composer = (
    <div className="mx-auto flex w-full max-w-[860px] shrink-0 flex-col gap-2 px-4 pb-5 sm:px-8">
      {config.aboveComposer}
      {chat.chatNotice ? (
        <p role="status" className="text-base text-muted-foreground">
          {chat.chatNotice}
        </p>
      ) : null}
      {chat.chatError ? (
        config.renderErrorState ? (
          config.renderErrorState(chat.chatError)
        ) : config.renderError ? (
          config.renderError(chat.chatError)
        ) : (
          <ErrorNotice message={chat.chatError} />
        )
      ) : null}
      {!config.renderComposer && chat.queued.length ? (
        <ComposerQueue
          queued={chat.queued}
          held={chat.queueHeld && !held}
          onRemove={chat.unqueue}
        />
      ) : null}
      {composerControl}
      {empty ? starters : null}
      {empty && config.emptyFooter ? <div className="pt-3">{config.emptyFooter}</div> : null}
    </div>
  );

  if (empty)
    return (
      <div
        data-slot="assistant-chat"
        data-empty=""
        className={cn("flex min-h-0 flex-1 flex-col", config.className)}
      >
        {/* The spacers centre a short page a little above the middle. When the content
            is taller than the page they collapse: it scrolls and the composer stays put. */}
        <div aria-hidden className="flex-1" />
        <div className="min-h-0 overflow-y-auto">
          {config.renderEmptyState ? (
            config.renderEmptyState(config.emptyTitle!, config.emptyDescription)
          ) : (
            <div className="mx-auto flex w-full max-w-[860px] flex-col items-center gap-3 px-4 pb-6 text-center sm:px-8">
              <AssistantMark className="h-9" />
              <h2 className="text-2xl font-semibold tracking-tight text-balance">
                {config.emptyTitle}
              </h2>
              {config.emptyDescription ? (
                <p className="max-w-md text-base text-muted-foreground text-pretty">
                  {config.emptyDescription}
                </p>
              ) : null}
            </div>
          )}
          {/* What a page shows after the turns, e.g. a staging notice, still shows here. */}
          {config.afterEntries ? (
            <div className="mx-auto flex w-full max-w-[860px] flex-col gap-3 px-4 pb-3 sm:px-8">
              {config.afterEntries}
            </div>
          ) : null}
        </div>
        {composer}
        <div aria-hidden className="flex-1 shrink-[999] basis-[12vh]" />
      </div>
    );

  return (
    <div
      data-slot="assistant-chat"
      className={cn("flex min-h-0 flex-1 flex-col", config.className)}
    >
      <Conversation aria-busy={busy}>
        {config.notice}
        {chat.loading ? <ConversationSkeleton /> : null}
        {chat.loadError ? (
          config.renderErrorState ? (
            config.renderErrorState(chat.loadError, chat.retryLoad)
          ) : (
            <ErrorNotice message={chat.loadError} onRetry={chat.retryLoad} />
          )
        ) : null}
        {config.intro ?? (ready && !turns.length ? config.greeting : null)}
        <FollowNewTurns count={turns.length} />
        <ConversationEntries
          chat={chat}
          {...(config.extras ? { extras: config.extras } : {})}
          {...(config.renderAnswer ? { renderAnswer: config.renderAnswer } : {})}
          {...(config.renderUserMessage ? { renderUserMessage: config.renderUserMessage } : {})}
          {...(config.renderAssistantMessage
            ? { renderAssistantMessage: config.renderAssistantMessage }
            : {})}
          {...(config.renderActivity ? { renderActivity: config.renderActivity } : {})}
          {...(config.answerActions ? { answerActions: config.answerActions } : {})}
          {...(config.anchorTurns ? { anchorTurns: true } : {})}
        />
        {config.afterEntries}
        {starters}
      </Conversation>
      {composer}
    </div>
  );
}
