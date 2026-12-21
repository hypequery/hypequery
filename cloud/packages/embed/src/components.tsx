import { useEffect, useRef, type ComponentType, type ReactNode } from "react";
import { RiDashboardLine as DashboardIcon } from "@remixicon/react";
import { useEmbed, useEmbedCatalog } from "./context";
import { useEmbedChat, usageLimitText, type EmbedTurn } from "./hooks";
import type { Answer, DashboardChange } from "./protocol";
import { AnswerCard, type ChartRenderer } from "./ui/answer-card";
import { AssistantChat } from "./ui/assistant-chat";
import { Button } from "./ui/button";
import type { QueuedMessage } from "./ui/types";

export { AnswerCard, type AnswerSource, type ChartRenderer } from "./ui/answer-card";
export { describeQuery } from "./ui/describe-query";

export type EmbedComposerSlotProps = {
  readonly input: string;
  readonly setInput: (value: string) => void;
  /** Sends now, or queues while a reply is running. */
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

export type EmbedUserMessageSlotProps = {
  readonly text: string;
  readonly mentions: readonly string[];
  readonly pending: boolean;
};

export type EmbedAssistantMessageSlotProps = {
  readonly children: ReactNode;
  readonly pending: boolean;
};

export type EmbedActivitySlotProps = { readonly label: string };
export type EmbedEmptyStateSlotProps = {
  readonly title: string;
  readonly description?: string;
};
export type EmbedErrorStateSlotProps = {
  readonly message: string;
  readonly retry?: () => void;
};
export type EmbedUsageNoticeSlotProps = {
  readonly message: string;
  readonly exhausted: boolean;
};
export type EmbedDashboardChangeSlotProps = {
  readonly change: DashboardChange;
  readonly onOpen?: () => void;
};

/** Parts a host can replace without rebuilding the chat (decision 0015 §8). */
export interface EmbedSlots {
  /** Draws answer charts; set it on `<EmbedProvider Chart>` to use it everywhere. */
  readonly Chart?: ChartRenderer;
  /** Replaces the whole answer card. */
  readonly Answer?: ComponentType<{ readonly answer: Answer }>;
  /** Replaces the complete composer control with semantic state and actions. */
  readonly Composer?: ComponentType<EmbedComposerSlotProps>;
  readonly UserMessage?: ComponentType<EmbedUserMessageSlotProps>;
  /** Wraps the assistant's replies, answer cards and activity. */
  readonly AssistantMessage?: ComponentType<EmbedAssistantMessageSlotProps>;
  readonly Activity?: ComponentType<EmbedActivitySlotProps>;
  readonly EmptyState?: ComponentType<EmbedEmptyStateSlotProps>;
  readonly ErrorState?: ComponentType<EmbedErrorStateSlotProps>;
  readonly UsageNotice?: ComponentType<EmbedUsageNoticeSlotProps>;
  readonly DashboardChange?: ComponentType<EmbedDashboardChangeSlotProps>;
}

export interface EmbedChatProps {
  /** The thread to open; without one, the first question starts a new thread. */
  readonly threadId: string | null;
  /** A new thread got its id, e.g. to keep it in the host's URL. */
  readonly onThread?: (id: string, title: string) => void;
  /** Defaults to the permission set's; a host may override them. */
  readonly starterPrompts?: readonly string[];
  /** The heading of an empty chat. */
  readonly title?: string;
  /** A line under the heading. */
  readonly greeting?: string;
  readonly placeholder?: string;
  readonly slots?: EmbedSlots;
  /** Composer toolbar content, e.g. the host's own controls. */
  readonly toolbar?: ReactNode;
  /** The dashboard open beside the chat; messages name it so the assistant can add to it. */
  readonly dashboardId?: string | null;
  /** The assistant created or changed a dashboard (e.g. reload it if it's open). */
  readonly onDashboard?: (change: DashboardChange & { readonly revision: number }) => void;
  /** Opens a dashboard from the chat; without it, the chat only says what changed. */
  readonly onOpenDashboard?: (dashboardId: string) => void;
  /**
   * A question the host asks for the person (protocol command `ask`). Sent
   * once per `id`; queued if a reply is running.
   */
  readonly ask?: { readonly id: number | string; readonly text: string };
  /** The `ask` with this id was sent, so a remounted chat doesn't send it again. */
  readonly onAsked?: (id: number | string) => void;
  readonly className?: string;
}

/** At or below this many messages left today, the chat says how many. */
const LOW_USAGE = 5;

/** What the assistant did to the end user's dashboards in a turn, with a way to open each. */
function DashboardChanges({
  changes,
  onOpen,
  Slot,
}: {
  changes: readonly DashboardChange[];
  onOpen: ((dashboardId: string) => void) | undefined;
  Slot?: ComponentType<EmbedDashboardChangeSlotProps>;
}) {
  // One line per dashboard: the latest change to it in the turn.
  const latest = [...new Map(changes.map((change) => [change.dashboardId, change])).values()];
  return (
    <ul className="mt-2 space-y-1.5">
      {latest.map((change) => {
        return (
          <li key={change.dashboardId}>
            {Slot ? (
              <Slot
                change={change}
                {...(onOpen ? { onOpen: () => onOpen(change.dashboardId) } : {})}
              />
            ) : (
              <div className="flex items-center gap-2 rounded-lg border border-border bg-card px-3 py-2 text-base [&_svg]:size-4">
                <DashboardIcon aria-hidden className="shrink-0 text-muted-foreground" />
                <span className="min-w-0 flex-1 truncate">
                  {change.action === "created" ? "Created" : "Updated"} the dashboard{" "}
                  <span className="font-medium">{change.title}</span>
                </span>
                {onOpen ? (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => onOpen(change.dashboardId)}
                    className="h-7 shrink-0 px-2 text-primary hover:text-primary"
                  >
                    Open
                  </Button>
                ) : null}
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
}

/**
 * A complete chat for one thread: the same conversation, composer, queue and
 * answer cards as hypequery's own chat, themed by `<EmbedProvider>`.
 * It answers questions about the end user's data; it can't edit data models.
 */
export function EmbedChat({
  threadId,
  onThread,
  starterPrompts: hostStarters,
  title = "Ask about your data",
  greeting,
  placeholder = "Ask about your data",
  slots,
  toolbar,
  dashboardId,
  onDashboard,
  onOpenDashboard,
  ask,
  onAsked,
  className,
}: EmbedChatProps) {
  const chat = useEmbedChat(threadId, {
    ...(onThread ? { onThread } : {}),
    ...(dashboardId !== undefined ? { dashboardId } : {}),
    ...(onDashboard ? { onDashboard } : {}),
  });
  // The host's question goes once the thread has loaded, whatever is running.
  const asked = useRef<number | string | null>(null);
  const ready = !chat.loading && !chat.loadError;
  useEffect(() => {
    if (!ask || !ready || asked.current === ask.id) return;
    asked.current = ask.id;
    if (chat.streaming !== null) chat.enqueue(ask.text);
    else void chat.send(ask.text);
    onAsked?.(ask.id);
  }, [ask, ready, chat, onAsked]);
  const { catalog } = useEmbedCatalog();
  const { usage, limitHold } = useEmbed();
  // A few left: say so quietly. None left, or a refusal still in force:
  // say when they're back, and hold the composer.
  const held = limitHold
    ? limitHold
    : usage !== null && usage.remaining === 0
      ? {
          limit: usage.tenantExhausted ? ("tenant-messages" as const) : ("user-messages" as const),
          resetsAt: usage.resetsAt,
        }
      : null;
  const exhausted = held !== null;
  const usageMessage = held
    ? usageLimitText(held)
    : usage && usage.remaining <= LOW_USAGE
      ? `${usage.remaining} ${usage.remaining === 1 ? "question" : "questions"} left today`
      : null;
  const UsageNotice = slots?.UsageNotice;
  const usageNotice = usageMessage ? (
    UsageNotice ? (
      <UsageNotice message={usageMessage} exhausted={Boolean(held)} />
    ) : (
      <p
        role="status"
        className={`px-1 pb-2 text-center text-base ${held ? "text-muted-foreground" : "text-text-dim"}`}
      >
        {usageMessage}
      </p>
    )
  ) : null;
  const starterPrompts = hostStarters ?? catalog?.permissions.starterPrompts ?? [];
  const Answer = slots?.Answer;
  const ChartSlot = slots?.Chart;
  const Composer = slots?.Composer;
  const UserMessage = slots?.UserMessage;
  const AssistantMessage = slots?.AssistantMessage;
  const Activity = slots?.Activity;
  const EmptyState = slots?.EmptyState;
  const ErrorState = slots?.ErrorState;
  return (
    <AssistantChat<EmbedTurn>
      chat={chat}
      config={{
        emptyTitle: title,
        ...(greeting ? { emptyDescription: greeting } : {}),
        starters: starterPrompts.map((label) => ({ label })),
        placeholder,
        ...(toolbar ? { toolbarStart: toolbar } : {}),
        ...(usageNotice ? { aboveComposer: usageNotice } : {}),
        ...(exhausted ? { disabled: true } : {}),
        extras: (turn) =>
          turn.dashboards?.length ? (
            <DashboardChanges
              changes={turn.dashboards}
              onOpen={onOpenDashboard}
              {...(slots?.DashboardChange ? { Slot: slots.DashboardChange } : {})}
            />
          ) : null,
        renderAnswer: (answer) =>
          Answer ? (
            <Answer answer={answer} />
          ) : (
            <AnswerCard answer={answer} {...(ChartSlot ? { Chart: ChartSlot } : {})} />
          ),
        ...(Composer ? { renderComposer: (props) => <Composer {...props} /> } : {}),
        ...(UserMessage
          ? {
              renderUserMessage: (turn: EmbedTurn, pending: boolean) => (
                <UserMessage text={turn.user} mentions={turn.mentions ?? []} pending={pending} />
              ),
            }
          : {}),
        ...(AssistantMessage
          ? {
              renderAssistantMessage: (_turn: EmbedTurn, pending: boolean, children: ReactNode) => (
                <AssistantMessage pending={pending}>{children}</AssistantMessage>
              ),
            }
          : {}),
        ...(Activity ? { renderActivity: (label: string) => <Activity label={label} /> } : {}),
        ...(EmptyState
          ? {
              renderEmptyState: (emptyTitle: string, description?: string) => (
                <EmptyState title={emptyTitle} {...(description ? { description } : {})} />
              ),
            }
          : {}),
        ...(ErrorState
          ? {
              renderErrorState: (message: string, retry?: () => void) => (
                <ErrorState message={message} {...(retry ? { retry } : {})} />
              ),
            }
          : {}),
        ...(className ? { className } : {}),
      }}
    />
  );
}
