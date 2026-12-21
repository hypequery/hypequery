"use client";
import {
  Fragment,
  useContext,
  useEffect,
  useRef,
  type ComponentProps,
  type ReactNode,
} from "react";
import { RiPencilLine as Pencil, RiStackLine as Layers } from "@remixicon/react";
import { ChatMessages, ChatScrollButton, ChatTypingIndicator, useChatScroll } from "./chat";
import { Skeleton } from "./skeleton";
import { AssistantIconContext, AssistantMark } from "./assistant-mark";
import { Markdown } from "./markdown";
import type { Answer } from "../protocol";
import { AnswerCard } from "./answer-card";
import { EventAnswerCard, isEventAnswer } from "./event-answer-card";
import { TurnStepTrail } from "./turn-steps";
import type { AnswerActions, ChatCompaction, ChatTurn, ChatView, TurnAnswer } from "./types";
import { cn } from "./utils";
import { mentionParts } from "./mentions";

/**
 * Conversation blocks for assistant chats (design "the app · 1"):
 *
 *   <Conversation>
 *     <ConversationNotice>…</ConversationNotice>
 *     <TurnReply><TurnMarkdown>{greeting}</TurnMarkdown></TurnReply>
 *     <ConversationEntries chat={chat} extras={(entry, index) => <ChangeSetCard … />} />
 *   </Conversation>
 *
 * Each takes `className` where it renders an element, and carries a `data-slot`.
 */
export function Conversation({ className, children, ...props }: ComponentProps<"div">) {
  return (
    <ChatMessages
      data-slot="conversation"
      className={cn(
        "mx-auto w-full max-w-[860px] gap-[22px] px-4 pb-4 pt-7 text-base sm:px-8",
        className,
      )}
      {...props}
    >
      {children}
      <ChatScrollButton />
    </ChatMessages>
  );
}

/**
 * The assistant's avatar: the host's icon or hypequery's mark, animated while
 * the assistant works. Nothing when the host's icon is `"none"`.
 */
export function AssistantAvatar({ working = false }: { working?: boolean }) {
  if (useContext(AssistantIconContext) === "none") return null;
  return (
    <span aria-hidden className="flex size-7 shrink-0 items-center justify-center">
      <AssistantMark working={working} className="h-6" />
    </span>
  );
}

/** Turns while a stored chat loads: a message, then a reply, twice. */
export function ConversationSkeleton() {
  return (
    <div role="status" aria-label="Loading this chat" className="flex flex-col gap-[22px]">
      <span className="sr-only">Loading this chat</span>
      {[0, 1].map((turn) => (
        <div key={turn} aria-hidden className="flex flex-col gap-[22px]">
          <Skeleton
            className={cn("h-11 self-end rounded-[14px_14px_4px_14px]", turn ? "w-48" : "w-64")}
          />
          <div className="flex max-w-[680px] gap-3">
            <Skeleton className="size-7 rounded-full" />
            <div className="flex flex-1 flex-col gap-2 pt-1.5">
              <Skeleton className="h-3.5 w-11/12" />
              <Skeleton className="h-3.5 w-4/5" />
              {turn ? null : <Skeleton className="h-3.5 w-3/5" />}
            </div>
          </div>
        </div>
      ))}
    </div>
  );
}

/** What the member sent, with the datasets they @mentioned highlighted. */
export function TurnUser({
  children,
  mentions,
  className,
}: {
  children: string;
  mentions?: readonly string[];
  className?: string;
}) {
  return (
    <div
      data-slot="turn-user"
      className={cn(
        "hq-rise flex max-w-[520px] flex-col gap-2 self-end whitespace-pre-wrap break-words rounded-[14px_14px_4px_14px] bg-bubble px-4 py-3 leading-relaxed",
        className,
      )}
    >
      <span className="sr-only">You: </span>
      <span>
        {mentionParts(children, mentions ?? []).map((part, index) =>
          part.mention ? (
            <span
              key={index}
              data-slot="mention"
              className="rounded bg-accent-soft px-1 font-mono text-[0.92em] text-accent"
            >
              {part.text}
            </span>
          ) : (
            part.text
          ),
        )}
      </span>
    </div>
  );
}

/** The assistant's side of a turn: avatar and a column of reply blocks. */
export function TurnReply({
  children,
  className,
  working,
}: {
  children: ReactNode;
  className?: string;
  /** The reply is still coming in. */
  working?: boolean;
}) {
  return (
    <div data-slot="turn-reply" className={cn("flex max-w-[680px] gap-3", className)}>
      <AssistantAvatar working={working} />
      {/* A reply's first line sits level with the middle of the avatar. */}
      <div className="flex min-w-0 flex-1 flex-col gap-3 [&>.sr-only+[data-slot=markdown]]:pt-[3px] [&>.sr-only+p]:pt-[3px]">
        <span className="sr-only">Assistant: </span>
        {children}
      </div>
    </div>
  );
}

/** Inline code reads as a chip, as in the design. */
const REPLY =
  "leading-relaxed [&_:not(pre)>code]:rounded [&_:not(pre)>code]:bg-bubble [&_:not(pre)>code]:px-1.5 [&_:not(pre)>code]:py-px";

/** A reply in Markdown. One still arriving just grows; no caret follows it. */
export function TurnMarkdown({ children }: { children: string }) {
  return <Markdown className={cn(REPLY, "hq-rise")}>{children}</Markdown>;
}

/**
 * Follows the conversation to its end when a turn is added: sending a
 * message always shows it, even after scrolling back to read.
 */
export function FollowNewTurns({ count }: { count: number }) {
  const { scrollToBottom } = useChatScroll();
  const seen = useRef(count);
  useEffect(() => {
    if (count > seen.current) scrollToBottom();
    seen.current = count;
  }, [count, scrollToBottom]);
  return null;
}

/** A centred status line in the conversation, e.g. a draft started from Published. */
export function ConversationNotice({ children }: { children: ReactNode }) {
  return (
    <div
      role="status"
      data-slot="conversation-notice"
      className="flex items-center gap-2 self-center rounded-full border border-draft/20 bg-draft-soft px-3 py-1 text-base text-draft"
    >
      <Pencil aria-hidden className="size-3" />
      <span>{children}</span>
    </div>
  );
}

/** Where earlier messages were summarized for the assistant. */
export function CompactionDivider({ entry }: { entry: ChatCompaction }) {
  return (
    <div
      role="note"
      data-slot="compaction-divider"
      className="flex items-center gap-3 text-xs text-text-dim"
    >
      <span aria-hidden className="h-px flex-1 bg-border" />
      <span className="inline-flex items-center gap-1.5">
        <Layers aria-hidden className="size-3" />
        {entry.auto ? "Earlier messages summarized automatically" : "Earlier messages summarized"}
        {" · the assistant now reads the summary"}
      </span>
      <span aria-hidden className="h-px flex-1 bg-border" />
    </div>
  );
}

/**
 * The stored conversation: each turn's message, steps and replies, the reply
 * being streamed, and where earlier messages were summarized. `extras` adds
 * what a turn offers below its reply, e.g. a change set or a draft offer.
 */
export function ConversationEntries<T extends ChatTurn>({
  chat,
  extras,
  renderAnswer,
  answerActions,
  anchorTurns = false,
  renderUserMessage,
  renderAssistantMessage,
  renderActivity,
}: {
  chat: Pick<ChatView<T>, "entries" | "streaming" | "activity" | "running">;
  extras?: (entry: T, index: number, live: boolean) => ReactNode;
  /** Draws an answer card; the default runs its query through the AnswerSource. */
  renderAnswer?: (answer: TurnAnswer) => ReactNode;
  renderUserMessage?: (turn: T, live: boolean) => ReactNode;
  renderAssistantMessage?: (turn: T, live: boolean, children: ReactNode) => ReactNode;
  renderActivity?: (label: string) => ReactNode;
  /**
   * Actions on the default answer card's header, e.g. "Add to dashboard",
   * given the answer as the card shows it and a way to change what it shows.
   */
  answerActions?: AnswerActions;
  /** Gives each turn `id="turn-N"` (its index among turns), for a host that scrolls to one. */
  anchorTurns?: boolean;
}) {
  let turnNumber = -1;
  return chat.entries.map((entry, index) => {
    if (entry.kind === "compaction")
      return <CompactionDivider key={`compaction-${index}`} entry={entry} />;
    turnNumber += 1;
    const turnIndex = turnNumber;
    // The turn in progress: the running turn's entry, which carries the mark until it's stored.
    const live = chat.running && "pending" in entry;
    const replies = live && chat.streaming ? [...entry.replies, chat.streaming] : entry.replies;
    const answers = entry.answers ?? [];
    // Steps are out of sight (collapsed, or only the current one), so each
    // card says how it was calculated itself.
    const draw = (answer: TurnAnswer) =>
      // AN-V3: a funnel or retention answer draws its own card.
      isEventAnswer(answer) ? (
        <EventAnswerCard
          answer={answer}
          {...(answerActions ? { actions: answerActions(answer, () => {}) } : {})}
        />
      ) : renderAnswer ? (
        renderAnswer(answer)
      ) : (
        <AnswerCard
          answer={answer}
          {...(answerActions
            ? {
                actions: (shown: Answer, replace: (next: Answer) => void) =>
                  answerActions({ ...answer, ...shown }, replace),
              }
            : {})}
        />
      );
    // An answer card sits where it came in: before the reply that followed it.
    // One stored without a place (older turns) goes after the last reply.
    const placeOf = (answer: TurnAnswer) =>
      Math.min(answer.afterReply ?? replies.length, replies.length);
    const answersAt = (position: number) =>
      answers
        .filter((answer) => placeOf(answer) === position)
        .map((answer) => <Fragment key={answer.answerId}>{draw(answer)}</Fragment>);
    const extra = extras?.(entry, index, live);
    const assistant = (
      <>
        <TurnStepTrail
          steps={entry.steps}
          answers={answers}
          live={live}
          activity={live ? chat.activity : null}
          {...(renderActivity ? { renderActivity } : {})}
        />
        {replies.map((reply, replyIndex) => (
          <Fragment key={replyIndex}>
            {answersAt(replyIndex)}
            <TurnMarkdown>{reply}</TurnMarkdown>
          </Fragment>
        ))}
        {answers
          .filter((answer) => placeOf(answer) === replies.length)
          .map((answer) => (
            <Fragment key={answer.answerId}>{draw(answer)}</Fragment>
          ))}
        {live && chat.activity && !entry.steps.length ? (
          renderActivity ? (
            renderActivity(chat.activity)
          ) : (
            <ChatTypingIndicator className="min-h-7">{chat.activity}…</ChatTypingIndicator>
          )
        ) : null}
        {extra}
      </>
    );
    return (
      // `turn-N`: the trace's Session band scrolls the chat to the turn that set a part.
      <div
        key={index}
        {...(anchorTurns ? { id: `turn-${turnIndex}` } : {})}
        data-slot="turn"
        className="flex flex-col gap-[22px]"
      >
        {renderUserMessage ? (
          renderUserMessage(entry, live)
        ) : (
          <TurnUser mentions={entry.mentions}>{entry.user}</TurnUser>
        )}
        {replies.length || answers.length || entry.steps.length || extra || live ? (
          renderAssistantMessage ? (
            renderAssistantMessage(entry, live, assistant)
          ) : (
            <TurnReply working={live}>{assistant}</TurnReply>
          )
        ) : null}
      </div>
    );
  });
}
