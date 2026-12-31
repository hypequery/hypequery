// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { YoureLiveDialog } from "./youre-live-dialog";

afterEach(cleanup);

describe("You're live", () => {
  it("offers chat, and the MCP and React guides in the docs, after the first publication", async () => {
    const user = userEvent.setup();
    const onChat = vi.fn();
    render(<YoureLiveDialog canConnect onChat={onChat} />);
    expect(screen.getByRole("dialog", { name: "You're live" })).toBeTruthy();
    expect(screen.getByRole("link", { name: /Connect via MCP/ }).getAttribute("href")).toBe(
      "https://hypequery.com/docs/cloud/mcp",
    );
    expect(screen.getByRole("link", { name: /Connect in React/ }).getAttribute("href")).toBe(
      "https://hypequery.com/docs/cloud/react",
    );
    // Chatting closes it over the chat.
    await user.click(screen.getByRole("button", { name: /Chat to your data/ }));
    expect(onChat).toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("offers no connection to members who can't see it", () => {
    render(<YoureLiveDialog canConnect={false} onChat={() => {}} />);
    expect(screen.queryByRole("link", { name: /Connect/ })).toBeNull();
  });

  it("doesn't offer chat when the assistant can't answer", () => {
    render(<YoureLiveDialog canConnect onChat={null} />);
    expect(screen.queryByRole("button", { name: /Chat to your data/ })).toBeNull();
    expect(screen.getByRole("link", { name: /Connect via MCP/ })).toBeTruthy();
  });

  it("leads to Customer access", () => {
    render(<YoureLiveDialog canConnect onChat={() => {}} />);
    const link = screen.getByRole("link", { name: /Set up customer access/ });
    expect(link.getAttribute("href")).toBe("/settings/customers/setup");
  });
});
