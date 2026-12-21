// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { connectToHost } from "./frame";
import { envelope } from "./messages";

function fakeFrame() {
  const parent = { postMessage: vi.fn() };
  const listeners = new Set<(event: MessageEvent) => void>();
  const frame = {
    parent,
    document: { referrer: "" },
    location: { ancestorOrigins: [] },
    addEventListener: (_type: string, listener: (event: MessageEvent) => void) =>
      listeners.add(listener),
    removeEventListener: (_type: string, listener: (event: MessageEvent) => void) =>
      listeners.delete(listener),
  };
  const deliver = (data: unknown, origin: string) => {
    for (const listener of [...listeners])
      listener({ data, origin, source: parent } as unknown as MessageEvent);
  };
  return { frame: frame as unknown as Window, deliver };
}

describe("commands sent before the frame listens", () => {
  it("wait and replay in order to the first listener, once", async () => {
    const { frame, deliver } = fakeFrame();
    const host = "https://app.acme.com";
    const connecting = connectToHost({ allowedOrigins: [host], window: frame });
    // The host flushes its queue straight after init, before React subscribes.
    deliver(envelope({ type: "init", options: {} }), host);
    deliver(envelope({ type: "command", command: "ask", text: "First?" }), host);
    deliver(envelope({ type: "command", command: "openDashboard", dashboardId: "d1" }), host);
    const bridge = await connecting;

    const first: unknown[] = [];
    bridge.onCommand((command) => first.push(command));
    expect(first).toEqual([
      { command: "ask", text: "First?" },
      { command: "openDashboard", dashboardId: "d1" },
    ]);

    const second: unknown[] = [];
    bridge.onCommand((command) => second.push(command));
    deliver(envelope({ type: "command", command: "ask", text: "Live?" }), host);
    expect(second).toEqual([{ command: "ask", text: "Live?" }]);
    expect(first).toHaveLength(3);
  });
});
