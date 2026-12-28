"use client";
import { useRef, useState } from "react";
import { EditableText } from "./editable-text";

const kept = (items: readonly string[]) => items.map((item) => item.trim()).filter(Boolean);
const same = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((item, i) => item === b[i]);

/**
 * A bulleted list you edit in place: Enter starts the next bullet, Backspace
 * on an empty bullet removes it. Blank bullets stay while you type but aren't
 * saved.
 */
export function EditableList({
  items,
  onCommit,
  label,
  placeholder,
  readOnly = false,
}: {
  items: readonly string[];
  onCommit: (items: string[]) => void;
  label: string;
  placeholder: string;
  readOnly?: boolean;
}) {
  const [rows, setRows] = useState<string[]>(items.length ? [...items] : [""]);
  const [editing, setEditing] = useState(false);
  const [seen, setSeen] = useState(items);
  // A save from elsewhere shows unless you're editing this list.
  if (items !== seen && !editing) {
    setSeen(items);
    if (!same(kept(rows), kept(items))) setRows(items.length ? [...items] : [""]);
  }
  const inputs = useRef<(HTMLTextAreaElement | null)[]>([]);
  const update = (next: string[]) => {
    setRows(next.length ? next : [""]);
    if (!same(kept(next), kept(items))) onCommit(kept(next));
  };
  const focus = (index: number) =>
    window.requestAnimationFrame(() => inputs.current[index]?.focus());
  if (readOnly && !items.length) return <p className="text-text-dim">{placeholder}</p>;
  return (
    <ul
      aria-label={label}
      className="space-y-0.5"
      onFocus={() => setEditing(true)}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setEditing(false);
      }}
    >
      {rows.map((item, index) => (
        <li key={index} className="flex items-baseline gap-2">
          <span aria-hidden className="select-none text-text-dim">
            •
          </span>
          <EditableText
            singleLine
            readOnly={readOnly}
            value={item}
            label={`${label} ${index + 1}`}
            placeholder={index === 0 ? placeholder : "List item"}
            inputRef={(element) => {
              inputs.current[index] = element;
            }}
            onCommit={(value) => update(rows.map((row, i) => (i === index ? value : row)))}
            onKeyDown={(event, text) => {
              if (event.key === "Enter") {
                update([...rows.slice(0, index), text, "", ...rows.slice(index + 1)]);
                focus(index + 1);
              } else if (event.key === "Backspace" && !text && rows.length > 1) {
                event.preventDefault();
                update(rows.filter((_, i) => i !== index));
                focus(Math.max(0, index - 1));
              }
            }}
          />
        </li>
      ))}
    </ul>
  );
}
