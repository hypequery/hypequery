// @vitest-environment jsdom
import type { SetStateAction } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, renderHook, waitFor } from "@testing-library/react";
import { openDocument, sendToChat, tellAssistant } from "@/lib/semantic-draft/client/chat-events";
import { useChatEvents } from "./use-chat-events";

afterEach(cleanup);
const setup = ({ canSend = true, sent = true, typed = "" } = {}) => {
  const send = vi.fn(async () => sent);
  let input = typed;
  const setInput = vi.fn((next: SetStateAction<string>) => {
    input = typeof next === "function" ? next(input) : next;
  });
  const onOpenDocument = vi.fn();
  renderHook(() => useChatEvents({ chat: { send, setInput, canSend }, onOpenDocument }));
  return { send, setInput, onOpenDocument, composer: () => input };
};

describe("chat events", () => {
  it("sends what a card or document tells the assistant, with its short display text", async () => {
    const { send, setInput } = setup();
    sendToChat({
      message: "Exclude rows where users.is_internal is true.",
      displayText: "Exclude",
    });
    tellAssistant("the held measure invoices.paid", "drop it");
    await waitFor(() => expect(send).toHaveBeenCalledTimes(2));
    expect(send).toHaveBeenNthCalledWith(1, "Exclude rows where users.is_internal is true.", {
      displayText: "Exclude",
    });
    expect(send).toHaveBeenNthCalledWith(2, "About the held measure invoices.paid: drop it", {});
    expect(setInput).not.toHaveBeenCalled();
  });

  it("holds a message that can't be sent now in the composer, after what is typed", () => {
    const empty = setup({ canSend: false });
    tellAssistant("x", "later");
    expect(empty.send).not.toHaveBeenCalled();
    expect(empty.composer()).toBe("About x: later");
    cleanup();
    const typing = setup({ canSend: false, typed: "And split revenue by plan" });
    tellAssistant("x", "later");
    expect(typing.composer()).toBe("And split revenue by plan\n\nAbout x: later");
  });

  it("leaves the composer to the chat when a message was sent and its turn failed", async () => {
    const { send, setInput } = setup({ sent: false });
    tellAssistant("x", "now");
    await waitFor(() => expect(send).toHaveBeenCalled());
    expect(setInput).not.toHaveBeenCalled();
  });

  it("opens the document a link asks for", () => {
    const { onOpenDocument } = setup();
    openDocument("glossary");
    expect(onOpenDocument).toHaveBeenCalledWith("glossary");
  });

  it("asks the host to bring the chat into view before it sends or queues a message", async () => {
    const order: string[] = [];
    const send = vi.fn(async () => {
      order.push("send");
      return true;
    });
    const onReveal = vi.fn(() => order.push("reveal"));
    renderHook(() =>
      useChatEvents({
        chat: { send, setInput: vi.fn(), canSend: true },
        onOpenDocument: vi.fn(),
        onReveal,
      }),
    );
    tellAssistant("x", "link it");
    await waitFor(() => expect(send).toHaveBeenCalled());
    expect(order).toEqual(["reveal", "send"]);
    // Not for a document link: that has its own way of showing itself.
    openDocument("glossary");
    expect(onReveal).toHaveBeenCalledTimes(1);
  });
});
