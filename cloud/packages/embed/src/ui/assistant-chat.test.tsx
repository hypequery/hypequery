// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { AssistantChat } from "./assistant-chat";

afterEach(cleanup);

/** The chat with "This is wrong" typed, whose page sends messages itself. */
function mount(running: boolean) {
  const onSend = vi.fn();
  const chat = {
    entries: [],
    input: "This is wrong",
    setInput: vi.fn(),
    running,
    loading: false,
    queued: [],
  } as unknown as Parameters<typeof AssistantChat>[0]["chat"];
  render(<AssistantChat chat={chat} config={{ onSend }} />);
  fireEvent.keyDown(screen.getByLabelText("Message to the assistant"), { key: "Enter" });
  return onSend;
}

it("hands Enter's message to the page", () => {
  expect(mount(false)).toHaveBeenCalledWith("This is wrong");
});

it("keeps the message while a reply is running, as the disabled send button does", () => {
  expect(mount(true)).not.toHaveBeenCalled();
});
