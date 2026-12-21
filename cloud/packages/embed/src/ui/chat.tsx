"use client";

import * as React from "react";
import { cva, type VariantProps } from "class-variance-authority";
import {
  RiArrowDownLine as ArrowDown,
  RiSendPlane2Line as SendHorizontal,
  RiStopLine as Square,
} from "@remixicon/react";

import { Button } from "./button";
import { Textarea } from "./textarea";
import { cn } from "./utils";

/**
 * Chat primitives. They own layout, accessibility and scrolling only; pair
 * them with a headless chat hook for the conversation itself.
 *
 *   <Chat aria-labelledby="chat-title">
 *     <ChatHeader><ChatTitle id="chat-title">Chat</ChatTitle></ChatHeader>
 *     <ChatMessages>
 *       <ChatMessage from="user">Hi</ChatMessage>
 *       <ChatMessage><Markdown>{reply}</Markdown></ChatMessage>
 *       <ChatTypingIndicator>Thinking</ChatTypingIndicator>
 *       <ChatScrollButton />
 *     </ChatMessages>
 *     <ChatComposer onSubmit={...}>
 *       <ChatComposerInput value={input} onChange={...} />
 *       {streaming ? <ChatComposerStop onClick={stop} /> : <ChatComposerSubmit />}
 *     </ChatComposer>
 *   </Chat>
 *
 * Every part takes `className` and its element's props, and carries a
 * `data-slot` for styling from outside.
 */
function Chat({ className, ...props }: React.ComponentProps<"section">) {
  return (
    <section
      data-slot="chat"
      className={cn("flex min-h-0 flex-col border border-border bg-bg-alt", className)}
      {...props}
    />
  );
}

function ChatHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="chat-header"
      className={cn("flex items-center gap-2 border-b border-border px-4 py-3", className)}
      {...props}
    />
  );
}

function ChatTitle({ className, ...props }: React.ComponentProps<"h2">) {
  return (
    <h2
      data-slot="chat-title"
      className={cn("text-lg font-medium text-foreground", className)}
      {...props}
    />
  );
}

type ButtonProps = React.ComponentProps<typeof Button>;

/** Distance from the bottom, in pixels, within which the log counts as at the bottom. */
const AT_BOTTOM_THRESHOLD = 48;

function isAtBottom(element: HTMLElement) {
  const overflow = Math.max(0, element.scrollHeight - element.clientHeight);
  if (overflow <= AT_BOTTOM_THRESHOLD) return true;
  return overflow - Math.max(0, element.scrollTop) < AT_BOTTOM_THRESHOLD;
}

type ChatScrollState = { readonly atBottom: boolean; readonly scrollToBottom: () => void };
const ChatScrollContext = React.createContext<ChatScrollState | null>(null);

/** Whether the surrounding `ChatMessages` is scrolled to the end, and a way to get there. */
function useChatScroll() {
  const context = React.useContext(ChatScrollContext);
  if (!context) throw new Error("useChatScroll must be used inside <ChatMessages>.");
  return context;
}

/**
 * The scrolling transcript. It follows new content while the reader is at
 * the bottom and stays put once they scroll up to read earlier messages.
 */
function ChatMessages({ className, onScroll, ref, ...props }: React.ComponentProps<"div">) {
  const log = React.useRef<HTMLDivElement | null>(null);
  const [atBottom, setAtBottom] = React.useState(true);
  // Mirrors `atBottom` for the effect below, which must not re-run on scroll.
  const follow = React.useRef(true);
  const measure = React.useCallback((element: HTMLDivElement) => {
    const bottom = isAtBottom(element);
    if (bottom && element.scrollHeight <= element.clientHeight + AT_BOTTOM_THRESHOLD)
      follow.current = true;
    setAtBottom((current) => (current === bottom ? current : bottom));
    return bottom;
  }, []);

  // After every render: new messages and streamed text re-render the log.
  React.useLayoutEffect(() => {
    const element = log.current;
    if (!element) return;
    if (follow.current) element.scrollTop = element.scrollHeight;
    measure(element);
  });

  // Cards and charts can change height without a scroll event. Re-measure the
  // viewport and its direct children so a stale jump button cannot survive a shrink.
  React.useEffect(() => {
    const element = log.current;
    if (!element || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => measure(element));
    const observeChildren = () => {
      observer.disconnect();
      observer.observe(element);
      for (const child of element.children) observer.observe(child);
      measure(element);
    };
    observeChildren();
    if (typeof MutationObserver === "undefined") return () => observer.disconnect();
    const mutations = new MutationObserver(observeChildren);
    mutations.observe(element, { childList: true });
    return () => {
      mutations.disconnect();
      observer.disconnect();
    };
  }, [measure]);

  const scroll = React.useMemo<ChatScrollState>(
    () => ({
      atBottom,
      scrollToBottom: () => {
        follow.current = true;
        log.current?.scrollTo({ top: log.current.scrollHeight, behavior: "smooth" });
      },
    }),
    [atBottom],
  );

  return (
    <ChatScrollContext.Provider value={scroll}>
      <div
        data-slot="chat-messages"
        ref={(node) => {
          log.current = node;
          if (typeof ref === "function") return ref(node);
          if (ref) ref.current = node;
        }}
        role="log"
        aria-live="polite"
        className={cn(
          "flex flex-1 flex-col gap-3 overflow-y-auto p-4 text-base leading-relaxed",
          className,
        )}
        onScroll={(event) => {
          const element = event.currentTarget;
          const bottom = measure(element);
          follow.current = bottom;
          onScroll?.(event);
        }}
        {...props}
      />
    </ChatScrollContext.Provider>
  );
}

/** Appears once the reader has scrolled up; returns them to the latest message. */
function ChatScrollButton({
  className,
  children = "Jump to latest",
  onClick,
  ...props
}: ButtonProps) {
  const { atBottom, scrollToBottom } = useChatScroll();
  if (atBottom) return null;
  return (
    <Button
      data-slot="chat-scroll-button"
      type="button"
      variant="outline"
      size="sm"
      className={cn("sticky bottom-0 mt-auto self-center rounded-full shadow-none", className)}
      onClick={(event) => {
        scrollToBottom();
        onClick?.(event);
      }}
      {...props}
    >
      <ArrowDown />
      {children}
    </Button>
  );
}

const chatMessageVariants = cva("max-w-[85%] break-words px-3 py-2", {
  variants: {
    from: {
      user: "self-end whitespace-pre-wrap bg-foreground text-background",
      assistant: "self-start border border-border bg-card text-foreground",
    },
  },
  defaultVariants: { from: "assistant" },
});

const SPEAKERS = { user: "You", assistant: "Assistant" } as const;

export type ChatMessageProps = React.ComponentProps<"div"> &
  VariantProps<typeof chatMessageVariants> & {
    /** Who screen readers hear before the message; defaults to "You" or "Assistant". */
    readonly speaker?: string;
  };

/**
 * One message. User text keeps its line breaks; render an assistant's reply
 * with `<Markdown>` to format it.
 */
function ChatMessage({ className, from, speaker, children, ...props }: ChatMessageProps) {
  const role = from ?? "assistant";
  return (
    <div
      data-slot="chat-message"
      data-from={role}
      className={cn(chatMessageVariants({ from }), className)}
      {...props}
    >
      <span className="sr-only">{`${speaker ?? SPEAKERS[role]}: `}</span>
      {children}
    </div>
  );
}

/** What the assistant is doing, e.g. "Thinking…", with a highlight sweeping across it. */
function ChatTypingIndicator({ className, children, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="chat-typing-indicator"
      role="status"
      className={cn("hq-rise flex items-center gap-2 text-base text-muted-foreground", className)}
      {...props}
    >
      <span className="hq-shimmer">{children}</span>
    </div>
  );
}

/** Suggested replies, pinned under the messages. */
function ChatSuggestions({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="chat-suggestions"
      className={cn("mt-auto flex flex-wrap gap-2", className)}
      {...props}
    />
  );
}

function ChatSuggestion({
  className,
  variant = "outline",
  size = "sm",
  ...props
}: Omit<ButtonProps, "size"> & { size?: Exclude<ButtonProps["size"], "icon"> }) {
  return (
    <Button
      data-slot="chat-suggestion"
      type="button"
      variant={variant}
      size={size}
      className={cn("rounded-full", className)}
      {...props}
    />
  );
}

const chatStatusVariants = cva("px-4 pb-2 text-base", {
  variants: {
    variant: {
      notice: "text-muted-foreground",
      error: "text-destructive",
    },
  },
  defaultVariants: { variant: "notice" },
});

export type ChatStatusProps = React.ComponentProps<"p"> & VariantProps<typeof chatStatusVariants>;

/** A line under the messages: a notice is announced politely, an error at once. */
function ChatStatus({ className, variant, ...props }: ChatStatusProps) {
  return (
    <p
      data-slot="chat-status"
      data-variant={variant ?? "notice"}
      role={variant === "error" ? "alert" : "status"}
      className={cn(chatStatusVariants({ variant }), className)}
      {...props}
    />
  );
}

function ChatComposer({ className, ...props }: React.ComponentProps<"form">) {
  return (
    <form
      data-slot="chat-composer"
      className={cn("flex items-end gap-2 border-t border-border p-3", className)}
      {...props}
    />
  );
}

/**
 * The message box. Enter submits the surrounding `ChatComposer`, Shift+Enter
 * adds a line, and Enter while an IME is composing is left alone.
 */
const ChatComposerInput = React.forwardRef<
  HTMLTextAreaElement,
  React.ComponentProps<"textarea">
  // forwardRef, not a ref prop: React 18 (a supported peer) drops `ref` on a
  // function component, and the mention picker restores the caret through it.
>(({ className, onKeyDown, rows = 1, ...props }, ref) => {
  return (
    <Textarea
      ref={ref}
      data-slot="chat-composer-input"
      rows={rows}
      className={cn("max-h-40 min-h-10 resize-none border-border text-base", className)}
      onKeyDown={(event) => {
        onKeyDown?.(event);
        if (event.defaultPrevented) return;
        if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
          event.preventDefault();
          event.currentTarget.form?.requestSubmit();
        }
      }}
      {...props}
    />
  );
});
ChatComposerInput.displayName = "ChatComposerInput";

function ChatComposerSubmit({
  className,
  children = <SendHorizontal />,
  size = "icon",
  tooltip = "Send message",
  ...props
}: ButtonProps) {
  return (
    <Button
      tooltip={tooltip}
      data-slot="chat-composer-submit"
      type="submit"
      size={size}
      aria-label="Send"
      className={cn("shrink-0", className)}
      {...props}
    >
      {children}
    </Button>
  );
}

/** Takes the submit button's place while a reply streams. */
function ChatComposerStop({
  className,
  children = <Square className="fill-current" />,
  size = "icon",
  tooltip = "Stop generating",
  variant = "outline",
  ...props
}: ButtonProps) {
  return (
    <Button
      tooltip={tooltip}
      data-slot="chat-composer-stop"
      type="button"
      size={size}
      variant={variant}
      aria-label="Stop"
      className={cn("shrink-0", className)}
      {...props}
    >
      {children}
    </Button>
  );
}

export {
  Chat,
  ChatComposer,
  ChatComposerInput,
  ChatComposerStop,
  ChatComposerSubmit,
  ChatHeader,
  ChatMessage,
  ChatMessages,
  ChatScrollButton,
  ChatStatus,
  ChatSuggestion,
  ChatSuggestions,
  ChatTitle,
  ChatTypingIndicator,
  chatMessageVariants,
  useChatScroll,
};
