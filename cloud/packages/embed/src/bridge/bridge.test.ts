// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { connectToHost } from "./frame";
import { mountEmbed } from "./host";
import { envelope, isBridgeMessage, originAllowed } from "./messages";

/** A frame window whose parent records what it's sent, and a way to send it messages. */
function fakeFrame(referrer = "", ancestorOrigins: readonly string[] = []) {
  const parent = { postMessage: vi.fn() };
  const listeners = new Set<(event: MessageEvent) => void>();
  const frame = {
    parent,
    document: { referrer },
    location: { ancestorOrigins },
    addEventListener: (_type: string, listener: (event: MessageEvent) => void) =>
      listeners.add(listener),
    removeEventListener: (_type: string, listener: (event: MessageEvent) => void) =>
      listeners.delete(listener),
  };
  const deliver = (data: unknown, origin: string, source: unknown = parent) => {
    for (const listener of [...listeners]) listener({ data, origin, source } as MessageEvent);
  };
  return { frame: frame as unknown as Window, parent, deliver };
}

describe("allowed origins", () => {
  it("match exactly or by subdomain wildcard, with the port", () => {
    const allowed = ["https://app.acme.com", "https://*.acme.io", "http://*.local.test:3000"];
    expect(originAllowed("https://app.acme.com", allowed)).toBe(true);
    expect(originAllowed("https://eu.acme.io", allowed)).toBe(true);
    expect(originAllowed("https://acme.io", allowed)).toBe(false);
    expect(originAllowed("http://eu.acme.io", allowed)).toBe(false);
    expect(originAllowed("http://a.local.test:3000", allowed)).toBe(true);
    expect(originAllowed("http://a.local.test", allowed)).toBe(false);
    expect(originAllowed("https://evil.com/https://app.acme.com", allowed)).toBe(false);
  });
});

describe("protocol version", () => {
  it("rejects removed v1 messages", () => {
    expect(isBridgeMessage({ hq: "embed", v: 1, type: "ready" })).toBe(false);
    expect(isBridgeMessage(envelope({ type: "ready" }))).toBe(true);
  });
});

describe("the frame side", () => {
  it("refuses to run at the top level", async () => {
    const top = { document: { referrer: "" } } as unknown as Window & { parent: unknown };
    (top as { parent: unknown }).parent = top;
    await expect(
      connectToHost({ allowedOrigins: ["https://app.acme.com"], window: top }),
    ).rejects.toThrow(/only runs inside an embed/);
  });

  it("says ready to the allowed origins it can name, and takes init only from one of them", async () => {
    const { frame, parent, deliver } = fakeFrame("https://eu.acme.io/dashboard");
    const connecting = connectToHost({
      allowedOrigins: ["https://app.acme.com", "https://*.acme.io"],
      window: frame,
    });
    expect(parent.postMessage.mock.calls.map(([, origin]) => origin).sort()).toEqual([
      "https://app.acme.com",
      "https://eu.acme.io",
    ]);
    expect(parent.postMessage.mock.calls.map(([message]) => message.v)).toEqual([2, 2]);
    // An unlisted origin, or a window other than the parent, is ignored.
    deliver(envelope({ type: "init", options: { threadId: "evil" } }), "https://evil.example");
    deliver(envelope({ type: "init", options: { threadId: "evil" } }), "https://eu.acme.io", {});
    deliver(envelope({ type: "init", options: { threadId: "t1" } }), "https://eu.acme.io");
    const bridge = await connecting;
    expect(bridge.hostOrigin).toBe("https://eu.acme.io");
    expect(bridge.options.threadId).toBe("t1");

    // From now on it talks to that origin only.
    parent.postMessage.mockClear();
    bridge.emit({ type: "usageLimit", message: "Limit reached" });
    expect(parent.postMessage).toHaveBeenCalledWith(
      envelope({ type: "event", event: { type: "usageLimit", message: "Limit reached" } }),
      "https://eu.acme.io",
    );
  });

  it("gets tokens from the host and takes only well-formed commands from it", async () => {
    const { frame, parent, deliver } = fakeFrame();
    const connecting = connectToHost({ allowedOrigins: ["https://app.acme.com"], window: frame });
    deliver(envelope({ type: "init", options: {} }), "https://app.acme.com");
    const bridge = await connecting;

    const token = bridge.getToken();
    const [request] = parent.postMessage.mock.calls.at(-1)!;
    expect(request).toMatchObject({ type: "getToken" });
    // Another origin can't answer it.
    deliver(envelope({ type: "token", id: request.id, token: "forged" }), "https://evil.example");
    deliver(envelope({ type: "token", id: request.id, token: "hqemb_ok" }), "https://app.acme.com");
    await expect(token).resolves.toBe("hqemb_ok");

    const commands: unknown[] = [];
    bridge.onCommand((command) => commands.push(command));
    deliver(envelope({ type: "command", command: "ask", text: "  " }), "https://app.acme.com");
    deliver(
      envelope({ type: "command", command: "openThread", threadId: 42 }),
      "https://app.acme.com",
    );
    deliver(envelope({ type: "command", command: "ask", text: "Trend?" }), "https://app.acme.com");
    deliver(
      envelope({ type: "command", command: "openDashboard", dashboardId: "d1" }),
      "https://app.acme.com",
    );
    deliver(envelope({ type: "command", command: "ask", text: "x" }), "https://evil.example");
    expect(commands).toEqual([
      { command: "ask", text: "Trend?" },
      { command: "openDashboard", dashboardId: "d1" },
    ]);
  });

  it("reaches a wildcard host that sends no referrer, where the browser names the parent", async () => {
    const { frame, parent } = fakeFrame("", ["https://eu.acme.io"]);
    void connectToHost({ allowedOrigins: ["https://*.acme.io"], window: frame }).catch(() => null);
    expect(parent.postMessage.mock.calls.map(([, origin]) => origin)).toEqual([
      "https://eu.acme.io",
    ]);
    // A parent the list doesn't cover still gets nothing.
    const other = fakeFrame("", ["https://evil.example"]);
    await expect(
      connectToHost({ allowedOrigins: ["https://*.acme.io"], window: other.frame }),
    ).rejects.toThrow(/No site is allowed/);
  });

  it("gives up when no host answers", async () => {
    vi.useFakeTimers();
    const { frame } = fakeFrame();
    const connecting = connectToHost({
      allowedOrigins: ["https://app.acme.com"],
      window: frame,
      timeoutMs: 100,
    });
    vi.advanceTimersByTime(150);
    await expect(connecting).rejects.toThrow(/didn't answer/);
    vi.useRealTimers();
  });
});

describe("embed-js (the host side)", () => {
  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("answers the handshake and token requests from its iframe only, and sends commands", async () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const onEvent = vi.fn();
    const getToken = vi.fn(async () => ({ token: "hqemb_t", expiresAt: "2030-01-01T00:00:00Z" }));
    const embed = mountEmbed({
      container,
      url: "https://app.hypequery.com/embed/acme",
      getToken,
      onEvent,
      threadId: "t1",
    });
    const frame = embed.iframe.contentWindow!;
    const sent = vi.spyOn(frame, "postMessage").mockImplementation(() => undefined);
    const from = (data: unknown, origin = "https://app.hypequery.com", source: unknown = frame) =>
      window.dispatchEvent(new MessageEvent("message", { data, origin, source: source as Window }));

    // Commands wait for the handshake.
    embed.ask("How are we trending?");
    embed.openDashboard("dashboard-1");
    expect(sent).not.toHaveBeenCalled();
    from(envelope({ type: "ready" }));
    expect(sent.mock.calls.map(([message]) => (message as { type: string }).type)).toEqual([
      "init",
      "command",
      "command",
    ]);
    expect(sent.mock.calls[2]![0]).toMatchObject({
      v: 2,
      command: "openDashboard",
      dashboardId: "dashboard-1",
    });
    expect(sent.mock.calls[0]![0]).toMatchObject({ options: { threadId: "t1" } });
    expect(sent.mock.calls[0]![1]).toBe("https://app.hypequery.com");

    from(envelope({ type: "getToken", id: 7 }));
    await vi.waitFor(() =>
      expect(sent).toHaveBeenLastCalledWith(
        envelope({
          type: "token",
          id: 7,
          token: { token: "hqemb_t", expiresAt: "2030-01-01T00:00:00Z" },
        }),
        "https://app.hypequery.com",
      ),
    );
    // Another origin, or another window, gets nothing.
    from(envelope({ type: "getToken", id: 8 }), "https://evil.example");
    from(envelope({ type: "getToken", id: 9 }), "https://app.hypequery.com", window);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(getToken).toHaveBeenCalledTimes(1);

    from(envelope({ type: "event", event: { type: "error", code: "X", message: "m" } }));
    expect(onEvent).toHaveBeenCalledWith({ type: "error", code: "X", message: "m" });
    embed.destroy();
    expect(container.querySelector("iframe")).toBeNull();
  });

  it("gives a reloaded frame the options as they are now, not as mounted", () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const region = (value: string) => ({
      kind: "comparison" as const,
      operator: "eq" as const,
      left: { kind: "reference" as const, name: "region" },
      right: { kind: "literal" as const, value },
    });
    const embed = mountEmbed({
      container,
      url: "https://app.hypequery.com/embed/acme",
      getToken: async () => "hqemb_t",
      threadId: "t1",
      pageFilters: [region("EMEA")],
    });
    const frame = embed.iframe.contentWindow!;
    const sent = vi.spyOn(frame, "postMessage").mockImplementation(() => undefined);
    const from = (data: unknown) =>
      window.dispatchEvent(
        new MessageEvent("message", { data, origin: "https://app.hypequery.com", source: frame }),
      );
    from(envelope({ type: "ready" }));
    embed.setContext([region("APAC")]);
    embed.setTheme({ colorScheme: "dark" });
    from(envelope({ type: "threadChange", threadId: "t2" }));
    sent.mockClear();

    from(envelope({ type: "ready" }));
    expect(sent.mock.calls[0]![0]).toMatchObject({
      type: "init",
      options: { threadId: "t2", pageFilters: [region("APAC")], theme: { colorScheme: "dark" } },
    });
    embed.destroy();
  });
});
