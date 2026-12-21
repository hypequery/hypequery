// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { TooltipProvider } from "./tooltip";
import { mentionedIn, withoutMention } from "./mentions";
import { AssistantComposer, ComposerInput, ComposerMentions } from "./composer";

const DATASETS = ["orders", "order_items", "customers"];

function Harness({ onSend }: { onSend: (text: string, mentions: readonly string[]) => void }) {
  const [value, setValue] = useState("");
  const mentions = mentionedIn(value, DATASETS);
  return (
    <TooltipProvider>
      <AssistantComposer onSubmit={() => onSend(value, mentions)}>
        <ComposerMentions
          mentions={mentions}
          onRemove={(name) => setValue(withoutMention(value, name))}
        />
        <ComposerInput
          aria-label="Message"
          value={value}
          onValueChange={setValue}
          mentionOptions={DATASETS}
        />
      </AssistantComposer>
    </TooltipProvider>
  );
}

afterEach(cleanup);

describe("composer @mentions", () => {
  it("lists matching datasets after @ and completes the pick inline", async () => {
    const onSend = vi.fn();
    render(<Harness onSend={onSend} />);
    const box = screen.getByLabelText("Message") as HTMLTextAreaElement;
    await userEvent.type(box, "Add refunds to @ord");
    expect(screen.getAllByRole("option").map((option) => option.textContent)).toEqual([
      "@orders",
      "@order_items",
    ]);
    await userEvent.keyboard("{ArrowDown}{Enter}");
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(box.value).toBe("Add refunds to @order_items ");
    // The chip row names what the text mentions; with the list closed, Enter sends.
    expect(screen.getByRole("button", { name: "Remove @order_items" })).toBeTruthy();
    await userEvent.type(box, "please{Enter}");
    expect(onSend).toHaveBeenCalledWith("Add refunds to @order_items please", ["order_items"]);
  });

  it("closes the list on Escape, and removing a chip takes the mention out", async () => {
    render(<Harness onSend={vi.fn()} />);
    const box = screen.getByLabelText("Message") as HTMLTextAreaElement;
    await userEvent.type(box, "@cu");
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("listbox")).toBeNull();
    await userEvent.type(box, "s");
    await userEvent.keyboard("{Tab}");
    expect(box.value).toBe("@customers ");
    await userEvent.click(screen.getByRole("button", { name: "Remove @customers" }));
    expect(box.value).toBe("");
  });
});
