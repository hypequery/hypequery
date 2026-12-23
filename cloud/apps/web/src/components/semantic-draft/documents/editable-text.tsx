"use client";
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { sameDraftPage, useUnsavedChangesGuard } from "../use-unsaved-changes-guard";

/**
 * A block of text you click into and type, like a page in a notes app: no
 * box until focused, grows with its content, and saves when focus leaves. It
 * doesn't save mid-typing: each save reloads the draft and re-runs its checks,
 * which made the page jump under the cursor. Escape puts back the last saved text.
 */
export function EditableText({
  value,
  onCommit,
  placeholder,
  label,
  readOnly = false,
  singleLine = false,
  className,
  onKeyDown,
  inputRef,
}: {
  value: string;
  onCommit: (value: string) => void;
  placeholder: string;
  /** Accessible name; the visible heading usually says the same. */
  label: string;
  readOnly?: boolean;
  /** Enter doesn't add a line: the caller decides what it does. */
  singleLine?: boolean;
  className?: string;
  onKeyDown?: (event: KeyboardEvent<HTMLTextAreaElement>, text: string) => void;
  inputRef?: (element: HTMLTextAreaElement | null) => void;
}) {
  const [text, setText] = useState(value);
  const [focused, setFocused] = useState(false);
  const ref = useRef<HTMLTextAreaElement | null>(null);
  const saved = useRef(value);
  // A newly saved value (the assistant, another tab) shows unless you're typing.
  // A failed save leaves the value as it was, so your text stays.
  const [seen, setSeen] = useState(value);
  if (value !== seen && !focused) {
    setSeen(value);
    setText(value);
  }
  useEffect(() => {
    saved.current = seen;
  }, [seen]);
  // Typed but not yet committed (it saves on blur): a reload or a link would drop it.
  const typed = useRef(text);
  useEffect(() => {
    typed.current = text;
  }, [text]);
  useUnsavedChangesGuard(() => !readOnly && typed.current !== saved.current, {
    stays: sameDraftPage,
  });
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    // Measuring collapses the box for a moment. A scrolled page would clamp to the
    // shorter content and stay there, so put every scrolled ancestor back after.
    const scrolled: [HTMLElement, number][] = [];
    for (let parent = element.parentElement; parent; parent = parent.parentElement)
      if (parent.scrollTop) scrolled.push([parent, parent.scrollTop]);
    element.style.height = "auto";
    element.style.height = `${element.scrollHeight}px`;
    for (const [parent, top] of scrolled) parent.scrollTop = top;
  }, [text]);
  // Escape leaves the field too, but its blur must not save what was typed.
  const discarding = useRef(false);
  const commit = (next = text) => {
    if (next === saved.current) return;
    saved.current = next;
    onCommit(next);
  };
  if (readOnly)
    return text.trim() ? (
      <p className={cn("whitespace-pre-wrap", className)}>{text}</p>
    ) : (
      <p className={cn("text-text-dim", className)}>{placeholder}</p>
    );
  return (
    <Textarea
      ref={(element) => {
        ref.current = element;
        inputRef?.(element);
      }}
      aria-label={label}
      rows={1}
      value={text}
      placeholder={placeholder}
      maxLength={4000}
      onChange={(event) =>
        setText(singleLine ? event.target.value.replace(/\n/g, " ") : event.target.value)
      }
      onFocus={() => setFocused(true)}
      onBlur={() => {
        setFocused(false);
        if (discarding.current) discarding.current = false;
        else commit();
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          setText(saved.current);
          discarding.current = true;
          event.currentTarget.blur();
          return;
        }
        if (singleLine && event.key === "Enter") event.preventDefault();
        onKeyDown?.(event, text);
      }}
      className={cn(
        "-mx-1.5 block min-h-0 resize-none overflow-hidden border-0 bg-transparent px-1.5 py-1 text-base",
        "placeholder:text-text-dim hover:bg-bg-alt focus:bg-bg-alt focus-visible:border-0",
        className,
      )}
    />
  );
}
