// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { TELL_ASSISTANT_EVENT, tellMessage } from "@/lib/semantic-draft/client/chat-events";
import { TellAssistant, useTellAssistant } from "./tell-assistant";

afterEach(cleanup);

describe("Tell the assistant", () => {
  it("prefixes the member's words with what they refer to", () => {
    expect(tellMessage("measure subscriptions.mrr", "  only count EUR  ")).toBe(
      "About measure subscriptions.mrr: only count EUR",
    );
  });

  it("sends the message to this chat as a window event, then closes", async () => {
    const user = userEvent.setup();
    const heard = vi.fn();
    const listener = (event: Event) => heard((event as CustomEvent).detail);
    window.addEventListener(TELL_ASSISTANT_EVENT, listener);
    render(<TellAssistant subject="the finding “users counts staff”" />);
    await user.click(screen.getByRole("button", { name: "Tell the assistant…" }));
    const field = screen.getByRole("textbox", { name: "Message to the assistant" });
    expect(document.activeElement).toBe(field);
    expect(
      (screen.getByRole("button", { name: "Send to chat" }) as HTMLButtonElement).disabled,
    ).toBe(true);
    await user.type(field, "Staff have emails at acme.com{Control>}{Enter}{/Control}");
    expect(heard).toHaveBeenCalledWith({
      message: "About the finding “users counts staff”: Staff have emails at acme.com",
    });
    expect(screen.queryByRole("textbox")).toBeNull();
    window.removeEventListener(TELL_ASSISTANT_EVENT, listener);
  });

  it("uses its own sender when given one, and Escape cancels", async () => {
    const user = userEvent.setup();
    const onSend = vi.fn();
    render(<TellAssistant subject="x" label="Change it" onSend={onSend} />);
    await user.click(screen.getByRole("button", { name: "Change it" }));
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("textbox")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Change it" }));
    await user.type(screen.getByRole("textbox"), "Use paid only");
    await user.click(screen.getByRole("button", { name: "Send to chat" }));
    expect(onSend).toHaveBeenCalledWith("Use paid only");
  });

  it("opens on its own full-width row under the actions, with Cancel then Send at the right", async () => {
    const user = userEvent.setup();
    function Card() {
      const tell = useTellAssistant({ subject: "x", onSend: vi.fn() });
      return (
        <section>
          <div data-testid="actions">
            <button type="button">Check again</button>
            {tell.trigger}
          </div>
          {tell.panel}
        </section>
      );
    }
    render(<Card />);
    await user.click(screen.getByRole("button", { name: "Tell the assistant…" }));
    const actions = screen.getByTestId("actions");
    const form = screen.getByRole("form", { name: "Tell the assistant about x" });
    // The trigger stays in the action row; the form is not inside it.
    expect(actions.contains(screen.getByRole("button", { name: "Tell the assistant…" }))).toBe(
      true,
    );
    expect(actions.contains(form)).toBe(false);
    expect(actions.nextElementSibling).toBe(form);
    expect(document.activeElement).toBe(screen.getByRole("textbox"));
    const buttons = [...form.querySelectorAll("button")].map((button) => button.textContent);
    expect(buttons).toEqual(["Cancel", "Send to chat"]);
  });

  it("sends only on Cmd or Ctrl+Enter; plain Enter is a new line", async () => {
    const user = userEvent.setup();
    const onSend = vi.fn();
    render(<TellAssistant subject="x" onSend={onSend} />);
    await user.click(screen.getByRole("button", { name: "Tell the assistant…" }));
    await user.type(screen.getByRole("textbox"), "one{Enter}two");
    expect(onSend).not.toHaveBeenCalled();
    await user.keyboard("{Meta>}{Enter}{/Meta}");
    expect(onSend).toHaveBeenCalledWith("one\ntwo");
  });
});
