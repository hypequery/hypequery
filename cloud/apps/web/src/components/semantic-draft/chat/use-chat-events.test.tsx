// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, renderHook, waitFor } from "@testing-library/react";
import { openDocument, sendToChat, tellAssistant } from "@/lib/semantic-draft/client/chat-events";
import { useChatEvents } from "./use-chat-events";

afterEach(cleanup);
const setup = (sent: boolean, readOnly = false) => {
  const send = vi.fn(async () => sent);
  const setInput = vi.fn();
  const onOpenDocument = vi.fn();
  renderHook(() => useChatEvents({ send, setInput, readOnly, onOpenDocument }));
  return { send, setInput, onOpenDocument };
};

describe("chat events", () => {
  it("sends what a card or document tells the assistant, with its short display text", async () => {
    const { send, setInput } = setup(true);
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

  it("leaves a message that can't be sent now in the composer", async () => {
    const busy = setup(false);
    tellAssistant("x", "later");
    await waitFor(() => expect(busy.setInput).toHaveBeenCalledWith("About x: later"));
    cleanup();
    const readOnly = setup(true, true);
    tellAssistant("x", "read only");
    expect(readOnly.send).not.toHaveBeenCalled();
    expect(readOnly.setInput).toHaveBeenCalledWith("About x: read only");
  });

  it("opens the document a link asks for", () => {
    const { onOpenDocument } = setup(true);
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
        send,
        setInput: vi.fn(),
        readOnly: false,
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
