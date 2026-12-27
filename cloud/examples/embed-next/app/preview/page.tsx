"use client";

import {
  Dashboard,
  DashboardLibrary,
  EmbedProvider,
  EmbedWorkspace,
  type HostEvent,
} from "@hypequery/embed/internal/react";
import { useEffect, useMemo, useState } from "react";
import { mockClient, previewData } from "./mock-client";

/**
 * The embed with canned replies and generated rows (no hypequery project
 * needed): chat with recent threads, answer cards with inline controls, and
 * dashboards. The toolbar switches theme, width (sidebar or drawer), whether
 * the permission set allows export, and chat or dashboards.
 */
export default function Preview() {
  const [allowExport, setAllowExport] = useState(true);
  // Kept across permission changes, so chats and dashboards made here stay.
  const [data] = useState(previewData);
  const client = useMemo(() => mockClient({ allowExport, data }), [allowExport, data]);
  const [scheme, setScheme] = useState<"light" | "dark">("light");
  const [width, setWidth] = useState<"wide" | "narrow">("wide");
  const [surface, setSurface] = useState<"chat" | "dashboards">("chat");
  const [dashboardId, setDashboardId] = useState<string | null>(null);
  const [events, setEvents] = useState<HostEvent[]>([]);

  // A copied dashboard link opens that dashboard. The data lives in this page, so
  // only the sample dashboards' links outlast a reload.
  useEffect(() => {
    const linked = new URLSearchParams(window.location.search).get("dashboard");
    if (!linked) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the link exists only in the browser
    setSurface("dashboards");
    setDashboardId(linked);
  }, []);

  const button = (active: boolean) => ({
    padding: "4px 10px",
    borderRadius: 6,
    border: "1px solid #d0d3d9",
    background: active ? "#1a1a1a" : "#fff",
    color: active ? "#fff" : "#1a1a1a",
    cursor: "pointer",
  });

  return (
    <main style={{ display: "grid", gridTemplateRows: "auto 1fr", height: "100vh" }}>
      <header
        style={{
          display: "flex",
          flexWrap: "wrap",
          gap: 8,
          alignItems: "center",
          padding: "12px 20px",
          borderBottom: "1px solid #e4e6eb",
          background: "#fff",
          color: "#1a1a1a",
          fontSize: 13,
        }}
      >
        <strong style={{ marginRight: 8 }}>Embed preview</strong>
        <button style={button(surface === "chat")} onClick={() => setSurface("chat")}>
          Chat
        </button>
        <button style={button(surface === "dashboards")} onClick={() => setSurface("dashboards")}>
          Dashboards
        </button>
        <span style={{ width: 12 }} />
        <button style={button(width === "wide")} onClick={() => setWidth("wide")}>
          Wide
        </button>
        <button style={button(width === "narrow")} onClick={() => setWidth("narrow")}>
          Narrow
        </button>
        <span style={{ width: 12 }} />
        <button
          style={button(scheme === "dark")}
          onClick={() => setScheme(scheme === "light" ? "dark" : "light")}
        >
          Dark
        </button>
        <label style={{ display: "flex", gap: 4, alignItems: "center" }}>
          <input
            type="checkbox"
            checked={allowExport}
            onChange={(event) => setAllowExport(event.target.checked)}
          />
          Permission set allows export
        </label>
        <span style={{ marginLeft: "auto", color: "#73767d" }}>
          {events.length ? `Last host event: ${events.at(-1)!.type}` : "Host events appear here"}
        </span>
      </header>
      <div
        style={{ display: "flex", justifyContent: "center", background: "#f3f4f6", minHeight: 0 }}
      >
        <div
          style={{
            width: width === "wide" ? "min(1100px, 100%)" : 380,
            borderLeft: "1px solid #e4e6eb",
            borderRight: "1px solid #e4e6eb",
            minHeight: 0,
            display: "flex",
            flexDirection: "column",
          }}
        >
          <EmbedProvider
            key={String(allowExport)}
            client={client}
            theme={{ colorScheme: scheme }}
            onEvent={(event) => setEvents((current) => [...current, event])}
          >
            {surface === "chat" ? (
              <EmbedWorkspace
                greeting="Ask anything about your shipments. Say “save it” or “add it” to build a dashboard."
                dashboardUrl={(id) => `${window.location.origin}/preview?dashboard=${id}`}
                starterPrompts={[
                  "How is our on-time rate trending?",
                  "Which carriers are slowest?",
                ]}
              />
            ) : dashboardId ? (
              <>
                <button
                  style={{ ...button(false), margin: "12px 16px 0", alignSelf: "flex-start" }}
                  onClick={() => setDashboardId(null)}
                >
                  ← All dashboards
                </button>
                <Dashboard
                  key={dashboardId}
                  id={dashboardId}
                  shareUrl={(id) => `${window.location.origin}/preview?dashboard=${id}`}
                  onDuplicate={setDashboardId}
                />
              </>
            ) : (
              <DashboardLibrary onOpen={setDashboardId} />
            )}
          </EmbedProvider>
        </div>
      </div>
    </main>
  );
}
