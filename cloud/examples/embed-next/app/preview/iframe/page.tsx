"use client";

import {
  mountEmbed,
  type HostEvent,
  type MountedEmbed,
  type MountEmbedOptions,
} from "@hypequery/embed/iframe";
import { useEffect, useRef, useState } from "react";

const region = {
  kind: "comparison",
  operator: "eq",
  left: { kind: "reference", name: "region" },
  right: { kind: "literal", value: "EMEA" },
} as const;

/**
 * A host page using embed-js, without React on its side: the iframe, the
 * handshake, tokens from this page's getToken, events, and the protocol's
 * commands. The framed page is `/preview/frame` with the stand-in client.
 */
export default function IframeHost() {
  const container = useRef<HTMLDivElement>(null);
  const embed = useRef<MountedEmbed | null>(null);
  const [view, setView] = useState<"chat" | "dashboard">("chat");
  const [log, setLog] = useState<string[]>([]);
  const [tokens, setTokens] = useState(0);
  const [question, setQuestion] = useState("Which carriers are slowest?");
  const [filtered, setFiltered] = useState(false);
  const [dark, setDark] = useState(false);
  /** What a new iframe starts with, so switching views keeps the filter and theme. */
  const settings = useRef<Pick<MountEmbedOptions, "pageFilters" | "theme">>({});
  const note = (line: string) => setLog((current) => [line, ...current].slice(0, 12));

  useEffect(() => {
    if (!container.current) return;
    embed.current = mountEmbed({
      container: container.current,
      url: "/preview/frame",
      view,
      ...settings.current,
      ...(view === "dashboard" ? { dashboardId: "sample-dashboard" } : {}),
      autoResize: view === "dashboard",
      getToken: async () => {
        setTokens((count) => count + 1);
        return { token: `demo-${Date.now()}`, expiresAt: new Date(Date.now() + 5 * 60_000) };
      },
      onEvent: (event: HostEvent) => note(`event: ${event.type}`),
      onThreadChange: (id) => note(`thread: ${id ?? "new"}`),
      onDashboardChange: (id) => note(`dashboard: ${id ?? "closed"}`),
    });
    return () => embed.current?.destroy();
  }, [view]);

  const button = {
    padding: "4px 10px",
    borderRadius: 6,
    border: "1px solid #d0d3d9",
    cursor: "pointer",
  };
  return (
    <main
      style={{ display: "grid", gridTemplateColumns: "300px 1fr", height: "100vh", fontSize: 13 }}
    >
      <aside
        style={{
          padding: 16,
          borderRight: "1px solid #e4e6eb",
          overflow: "auto",
          background: "#fff",
          color: "#1a1a1a",
        }}
      >
        <h1 style={{ fontSize: 16, marginTop: 0 }}>Host page (embed-js)</h1>
        <p style={{ color: "#73767d" }}>Tokens handed to the iframe: {tokens}</p>
        <div style={{ display: "grid", gap: 8 }}>
          <div style={{ display: "flex", gap: 6 }}>
            <button style={button} onClick={() => setView("chat")}>
              Chat view
            </button>
            <button style={button} onClick={() => setView("dashboard")}>
              Dashboard view
            </button>
          </div>
          <input
            value={question}
            onChange={(event) => setQuestion(event.target.value)}
            style={{ padding: 6 }}
          />
          <button style={button} onClick={() => embed.current?.ask(question)}>
            ask
          </button>
          <button style={button} onClick={() => embed.current?.openThread("sample-1")}>
            openThread(sample-1)
          </button>
          <button style={button} onClick={() => embed.current?.openDashboard("sample-dashboard")}>
            openDashboard(sample-dashboard)
          </button>
          <button style={button} onClick={() => embed.current?.openDashboard(null)}>
            openDashboard(null)
          </button>
          <button
            style={button}
            onClick={() => {
              const pageFilters = filtered ? [] : [region];
              settings.current = { ...settings.current, pageFilters };
              embed.current?.setContext(pageFilters);
              setFiltered(!filtered);
            }}
          >
            setContext({filtered ? "none" : "region = EMEA"})
          </button>
          <button
            style={button}
            onClick={() => {
              const theme = { colorScheme: dark ? "light" : "dark" } as const;
              settings.current = { ...settings.current, theme };
              embed.current?.setTheme(theme);
              setDark(!dark);
            }}
          >
            setTheme({dark ? "light" : "dark"})
          </button>
        </div>
        <h2 style={{ fontSize: 13, marginTop: 20 }}>From the iframe</h2>
        <ul style={{ paddingLeft: 16, color: "#73767d" }}>
          {log.map((line, index) => (
            <li key={index}>{line}</li>
          ))}
        </ul>
      </aside>
      <section style={{ background: "#f3f4f6", padding: 16, overflow: "auto" }}>
        <div
          ref={container}
          style={{ height: view === "chat" ? "100%" : undefined, background: "#fff" }}
        />
      </section>
    </main>
  );
}
