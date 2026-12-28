import { renderToStaticMarkup } from "react-dom/server";
import type { ReadingPart } from "@hypequery/embed/internal/ui";
import { describe, expect, it } from "vitest";
import { MarkedQuestion } from "./marked-question";

const part = (id: string, phrase: string) => ({ id, phrase }) as unknown as ReadingPart;
const shown = (text: string, phrases: string[]) =>
  renderToStaticMarkup(
    <MarkedQuestion text={text} parts={phrases.map((phrase, at) => part(String(at), phrase))} />,
  );

describe("the marked question", () => {
  it("shows the question once when one phrase holds two shorter ones", () => {
    const html = shown("net revenue by month in 2026", [
      "net revenue by month",
      "revenue",
      "month",
    ]);
    expect(html.replace(/<[^>]+>/g, "")).toBe("“net revenue by month in 2026”");
    expect(html.match(/<mark/g)).toHaveLength(1);
  });

  it("marks phrases that don't overlap", () => {
    const html = shown("revenue by month", ["month", "revenue"]);
    expect(html.match(/<mark/g)).toHaveLength(2);
  });
});
