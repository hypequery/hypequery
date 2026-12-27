"use client";

import { mountEmbed, type HostEvent } from "@hypequery/embed";
import { useEffect, useRef } from "react";

/** The project's hosted embed, e.g. `https://app.hypequery.com/embed/acme-analytics`. */
const embedUrl = process.env.NEXT_PUBLIC_HYPEQUERY_EMBED_URL;

export default function Page() {
  const container = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!container.current || !embedUrl) return;
    const embed = mountEmbed({
      container: container.current,
      url: embedUrl,
      // Your backend mints a short-lived token for the signed-in end user.
      getToken: async () => {
        const response = await fetch("/api/hypequery-token", { method: "POST" });
        if (!response.ok) throw new Error("Could not get a hypequery token.");
        return (await response.json()) as { token: string; expiresAt: string };
      },
      // Host events: answers, saved dashboards, errors and usage limits, without rows.
      onEvent: (event: HostEvent) => console.info("hypequery embed event", event),
      theme: { colors: { accent: "#0f766e" }, radius: { lg: "16px" } },
      greeting: "Ask anything about your shipments.",
      starterPrompts: ["How is our on-time rate trending?", "Which carriers are slowest?"],
    });
    return () => embed.destroy();
  }, []);

  return (
    <main style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr) 420px", height: "100vh" }}>
      <section style={{ padding: 32 }}>
        <h1>Your product</h1>
        {embedUrl ? null : <p style={{ color: "crimson" }}>Set NEXT_PUBLIC_HYPEQUERY_EMBED_URL.</p>}
      </section>
      <aside ref={container} style={{ borderLeft: "1px solid #e4e6eb", minHeight: 0 }} />
    </main>
  );
}
