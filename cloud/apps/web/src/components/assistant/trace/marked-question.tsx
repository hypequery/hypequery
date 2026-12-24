import type { ReactNode } from "react";
import type { ReadingPart } from "@hypequery/embed/internal/ui";
import { cn } from "@/lib/utils";
import { originOf, PHRASE_HIGHLIGHT } from "./explain-badges";

/** The question, its phrases marked by where each part came from. */
export function MarkedQuestion({ text, parts }: { text: string; parts: readonly ReadingPart[] }) {
  const marks = parts
    .filter((part) => part.phrase)
    .flatMap((part) => {
      const at = text.toLocaleLowerCase().indexOf(part.phrase!.toLocaleLowerCase());
      return at === -1 ? [] : [{ at, end: at + part.phrase!.length, part }];
    })
    .sort((a, b) => a.at - b.at);
  const pieces: ReactNode[] = [];
  let cursor = 0;
  for (const mark of marks) {
    // Inside or across a phrase already marked: that one's highlight stands.
    if (mark.at < cursor) continue;
    if (mark.at > cursor) pieces.push(text.slice(cursor, mark.at));
    pieces.push(
      <mark
        key={mark.part.id}
        className={cn("rounded px-0.5 text-foreground", PHRASE_HIGHLIGHT[originOf(mark.part)])}
      >
        {text.slice(mark.at, mark.end)}
      </mark>,
    );
    cursor = mark.end;
  }
  pieces.push(text.slice(cursor));
  return <p className="text-base">“{pieces}”</p>;
}
