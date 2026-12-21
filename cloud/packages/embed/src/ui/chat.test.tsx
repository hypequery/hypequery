// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { ChatMessages, ChatScrollButton } from "./chat";

afterEach(cleanup);

describe("chat scrolling", () => {
  it("hides Jump to latest when the transcript no longer overflows", () => {
    let scrollHeight = 700;
    const view = render(
      <ChatMessages>
        <div>Conversation</div>
        <ChatScrollButton />
      </ChatMessages>,
    );
    const messages = view.container.querySelector<HTMLElement>('[data-slot="chat-messages"]')!;
    Object.defineProperties(messages, {
      clientHeight: { configurable: true, get: () => 500 },
      scrollHeight: { configurable: true, get: () => scrollHeight },
      scrollTop: { configurable: true, writable: true, value: 0 },
    });
    fireEvent.scroll(messages);
    expect(screen.getByRole("button", { name: "Jump to latest" })).toBeTruthy();

    scrollHeight = 500;
    view.rerender(
      <ChatMessages>
        <div>Short conversation</div>
        <ChatScrollButton />
      </ChatMessages>,
    );
    expect(screen.queryByRole("button", { name: "Jump to latest" })).toBeNull();
  });
});
