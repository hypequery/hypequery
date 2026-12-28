"use client";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { RiSparklingLine as Sparkles } from "@remixicon/react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { tellAssistant } from "@/lib/semantic-draft/client/chat-events";

type TellAssistantProps = {
  /** What the message is about, e.g. "the finding “users counts staff”". */
  subject: string;
  label?: string;
  placeholder?: string;
  disabled?: boolean;
  onSend?: (text: string) => void | Promise<unknown>;
};

/**
 * "Tell the assistant…" on a finding, a held measure or a question: the
 * member's own words go to this draft's chat, prefixed with what they refer
 * to, and the assistant acts on them there.
 *
 * `trigger` stays in its action row; `panel` is a full-width row of its own
 * underneath, so opening it never squeezes the actions beside it. The field
 * takes focus; Escape cancels and Cmd/Ctrl+Enter sends.
 */
export function useTellAssistant({
  subject,
  label = "Tell the assistant…",
  placeholder,
  disabled = false,
  onSend = (text) => tellAssistant(subject, text),
}: TellAssistantProps): { trigger: ReactNode; panel: ReactNode } {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const field = useRef<HTMLTextAreaElement | null>(null);
  useEffect(() => {
    if (open) field.current?.focus();
  }, [open]);
  const send = async () => {
    if (!text.trim() || disabled) return;
    await onSend(text);
    setText("");
    setOpen(false);
  };
  const trigger = (
    <Button
      type="button"
      size="sm"
      variant="ghost"
      className="h-7 gap-1 px-2 text-base text-muted-foreground [&_svg]:size-3.5"
      disabled={disabled}
      aria-expanded={open}
      onClick={() => setOpen(true)}
    >
      <Sparkles aria-hidden />
      {label}
    </Button>
  );
  const panel = open ? (
    <form
      aria-label={`Tell the assistant about ${subject}`}
      className="w-full space-y-2"
      onSubmit={(event) => {
        event.preventDefault();
        void send();
      }}
    >
      <Textarea
        ref={field}
        aria-label="Message to the assistant"
        placeholder={placeholder ?? "What should the assistant do about this?"}
        value={text}
        maxLength={2000}
        rows={2}
        className="w-full"
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
            event.preventDefault();
            void send();
          }
          if (event.key === "Escape") {
            event.preventDefault();
            setOpen(false);
          }
        }}
      />
      <div className="flex justify-end gap-2">
        <Button type="button" size="sm" variant="ghost" onClick={() => setOpen(false)}>
          Cancel
        </Button>
        <Button type="submit" size="sm" disabled={disabled || !text.trim()}>
          Send to chat
        </Button>
      </div>
    </form>
  ) : null;
  return { trigger, panel };
}

/** The trigger with its panel underneath, where nothing else shares the row. */
export function TellAssistant(props: TellAssistantProps) {
  const { trigger, panel } = useTellAssistant(props);
  return (
    <>
      {trigger}
      {panel}
    </>
  );
}
