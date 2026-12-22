"use client";
import { useId, useRef, useState, type ComponentProps, type ReactNode } from "react";
import { RiCloseLine as X } from "@remixicon/react";
import { IconButton } from "./button";
import { ChatComposer, ChatComposerInput, ChatComposerStop, ChatComposerSubmit } from "./chat";
import { mentionQuery, mentionSuggestions, mentionedIn, withMention } from "./mentions";
import { cn } from "./utils";
import type { QueuedMessage } from "./types";

/**
 * Composer blocks for assistant chats, built on the `ui/chat` primitives:
 *
 *   <AssistantComposer onSubmit={send}>
 *     <ComposerMentions mentions={mentionedIn(input, datasets)} onRemove={...} />
 *     <ComposerInput value={input} onValueChange={...} mentionOptions={datasets} />
 *     <ComposerToolbar>
 *       {toolbar slots, e.g. a mode picker or a context meter}
 *       <ComposerSpacer />
 *       <ComposerSend replying={replying} onStop={stop} disabled={...} />
 *     </ComposerToolbar>
 *   </AssistantComposer>
 */
export function AssistantComposer({ className, onSubmit, ...props }: ComponentProps<"form">) {
  return (
    <ChatComposer
      data-slot="assistant-composer"
      className={cn(
        "relative flex-col items-stretch gap-2.5 rounded-[14px] border border-border-strong bg-card px-3 py-2.5",
        className,
      )}
      onSubmit={(event) => {
        event.preventDefault();
        onSubmit?.(event);
      }}
      {...props}
    />
  );
}

/** A dataset chip, as in the composer and on the member's sent message. */
export function MentionChip({
  name,
  onRemove,
  className,
}: {
  name: string;
  onRemove?: () => void;
  className?: string;
}) {
  return (
    <span
      data-slot="mention-chip"
      className={cn(
        "inline-flex h-6 items-center gap-0.5 rounded-md bg-accent-soft px-2 font-mono text-base text-accent",
        onRemove && "pr-0.5",
        className,
      )}
    >
      @{name}
      {onRemove ? (
        <IconButton
          type="button"
          variant="ghost"
          tooltip={`Remove @${name}`}
          aria-label={`Remove @${name}`}
          onClick={onRemove}
          className="size-5 p-0 text-accent hover:bg-accent/10 [&_svg]:size-3"
        >
          <X />
        </IconButton>
      ) : null}
    </span>
  );
}

/** The datasets the message @mentions, as chips; removing one takes it out of the text. */
export function ComposerMentions({
  mentions,
  onRemove,
}: {
  mentions: readonly string[];
  onRemove: (name: string) => void;
}) {
  if (!mentions.length) return null;
  return (
    <div data-slot="composer-mentions" className="flex flex-wrap gap-1.5" aria-label="About">
      {mentions.map((name) => (
        <MentionChip key={name} name={name} onRemove={() => onRemove(name)} />
      ))}
    </div>
  );
}

/**
 * The message box. Typing `@` lists the datasets the message can be about;
 * picking one completes it as `@name` in the text. Arrow keys move, Enter or
 * Tab picks, Escape closes the list; otherwise Enter sends as usual.
 */
export function ComposerInput({
  value,
  onValueChange,
  mentionOptions = [],
  className,
  ...props
}: Omit<ComponentProps<"textarea">, "value" | "onChange"> & {
  value: string;
  onValueChange: (value: string) => void;
  mentionOptions?: readonly string[];
}) {
  const ref = useRef<HTMLTextAreaElement | null>(null);
  const listId = useId();
  const [caret, setCaret] = useState(0);
  const [active, setActive] = useState(0);
  const [dismissed, setDismissed] = useState<string | null>(null);
  const query = mentionOptions.length ? mentionQuery(value, caret) : null;
  const key = query ? `${query.start}:${query.query}` : null;
  const suggestions =
    query && key !== dismissed
      ? mentionSuggestions(mentionOptions, query.query, mentionedIn(value, mentionOptions))
      : [];
  const open = suggestions.length > 0;
  const highlighted = Math.min(active, suggestions.length - 1);

  const pick = (name: string) => {
    if (!query) return;
    const next = withMention(value, query.start, caret, name);
    onValueChange(next.text);
    setActive(0);
    requestAnimationFrame(() => {
      ref.current?.focus();
      ref.current?.setSelectionRange(next.caret, next.caret);
      setCaret(next.caret);
    });
  };

  return (
    <div className="relative">
      {open ? (
        <ul
          id={listId}
          role="listbox"
          aria-label="Datasets"
          className="absolute bottom-full left-0 z-20 mb-2 max-h-56 w-64 overflow-y-auto rounded-lg border border-border bg-card p-1"
        >
          {suggestions.map((name, index) => (
            <li
              key={name}
              id={`${listId}-${index}`}
              role="option"
              aria-selected={index === highlighted}
              className={cn(
                "cursor-pointer rounded-md px-2 py-1.5 font-mono text-base",
                index === highlighted ? "bg-accent-soft text-accent" : "text-foreground",
              )}
              onMouseDown={(event) => {
                // Keep focus in the box, so the caret and query survive the click.
                event.preventDefault();
                pick(name);
              }}
            >
              @{name}
            </li>
          ))}
        </ul>
      ) : null}
      <ChatComposerInput
        ref={ref}
        value={value}
        aria-autocomplete={mentionOptions.length ? "list" : undefined}
        aria-controls={open ? listId : undefined}
        aria-expanded={mentionOptions.length ? open : undefined}
        aria-activedescendant={open ? `${listId}-${highlighted}` : undefined}
        onChange={(event) => {
          onValueChange(event.target.value);
          setCaret(event.target.selectionStart ?? event.target.value.length);
          setActive(0);
          setDismissed(null);
        }}
        onSelect={(event) => setCaret(event.currentTarget.selectionStart ?? 0)}
        onKeyDown={(event) => {
          if (!open) return;
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            const step = event.key === "ArrowDown" ? 1 : -1;
            setActive((highlighted + step + suggestions.length) % suggestions.length);
          } else if (event.key === "Enter" || event.key === "Tab") {
            event.preventDefault();
            pick(suggestions[highlighted]!);
          } else if (event.key === "Escape") {
            event.preventDefault();
            setDismissed(key);
          }
        }}
        className={cn(
          "min-h-12 border-0 bg-transparent px-1 text-base focus-visible:border-0",
          className,
        )}
        {...props}
      />
    </div>
  );
}

export function ComposerToolbar({ className, ...props }: ComponentProps<"div">) {
  return (
    <div
      data-slot="composer-toolbar"
      className={cn("flex min-w-0 items-end gap-1", className)}
      {...props}
    />
  );
}

export function ComposerSpacer() {
  return <span aria-hidden className="ml-auto" />;
}

/** Send, or Stop while the assistant replies. */
export function ComposerSend({
  replying,
  canStop = true,
  onStop,
  disabled,
}: {
  replying: boolean;
  /** Stop can't reach the turn yet, e.g. a new chat before it has an id. */
  canStop?: boolean;
  onStop: () => void;
  disabled: boolean;
}): ReactNode {
  if (!replying)
    return <ChatComposerSubmit className="size-[34px] rounded-[9px]" disabled={disabled} />;
  // While a reply streams, a typed message can still be queued.
  return (
    <span className="flex items-center gap-1.5">
      {disabled ? null : <ChatComposerSubmit className="size-[34px] rounded-[9px]" />}
      <ChatComposerStop
        className="size-[34px] rounded-[9px]"
        disabled={!canStop}
        onClick={onStop}
      />
    </span>
  );
}

/** Messages waiting for the reply in progress, each removable before it goes. */
export function ComposerQueue({
  queued,
  held,
  onRemove,
}: {
  queued: readonly QueuedMessage[];
  /** A turn failed or was stopped: the queue waits for the next send. */
  held: boolean;
  onRemove: (id: number) => void;
}) {
  return (
    <div data-slot="composer-queue" className="flex flex-col gap-1.5">
      <p className="text-base text-muted-foreground">
        {held ? "Queue paused. Send a message to continue." : "Queued, sent after this reply"}
      </p>
      <ul className="flex flex-col gap-1.5">
        {queued.map((message) => (
          <li
            key={message.id}
            className="flex items-center gap-2 rounded-[10px] border border-dashed border-border-strong bg-card/60 py-1.5 pl-3 pr-1.5 text-base"
          >
            <span className="min-w-0 flex-1 truncate">{message.text}</span>
            <IconButton
              type="button"
              variant="ghost"
              tooltip="Remove from queue"
              aria-label={`Remove queued message: ${message.text}`}
              className="size-7 shrink-0 text-text-dim hover:text-foreground"
              onClick={() => onRemove(message.id)}
            >
              <X className="size-3.5" />
            </IconButton>
          </li>
        ))}
      </ul>
    </div>
  );
}
