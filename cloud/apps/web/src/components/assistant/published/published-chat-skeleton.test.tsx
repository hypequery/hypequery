// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { PublishedChatSkeleton } from "./published-chat-skeleton";

afterEach(cleanup);

describe("Production chat while it loads", () => {
  it("shows a new chat centred rather than as turns, leaving the sidebar to the chat route", () => {
    const { container } = render(<PublishedChatSkeleton thread={false} />);
    expect(screen.queryByRole("complementary", { name: "Chats" })).toBeNull();
    expect(container.querySelector(".justify-center")).toBeTruthy();
    expect(screen.queryByRole("status", { name: "Loading chat" })).toBeTruthy();
  });

  it("shows turns for an existing chat", () => {
    render(<PublishedChatSkeleton thread />);
    expect(screen.queryByRole("complementary", { name: "Chats" })).toBeNull();
    // Announced once: by the conversation's own skeleton.
    expect(screen.getAllByRole("status", { name: "Loading chat" })).toHaveLength(1);
  });
});
