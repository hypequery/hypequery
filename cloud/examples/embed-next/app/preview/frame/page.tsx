"use client";

import { EmbedFrame } from "@hypequery/embed/internal/frame";
import { useEffect, useState } from "react";
import { mockClient } from "../mock-client";

/**
 * What the hosted embed page (`/embed/{slug}` in the app) renders, on the
 * preview's stand-in client: open `/preview/iframe` to see it framed. Here
 * the only allowed origin is this app's own.
 */
export default function Frame() {
  const [origins, setOrigins] = useState<string[] | null>(null);
  // eslint-disable-next-line react-hooks/set-state-in-effect -- the origin exists only in the browser
  useEffect(() => setOrigins([window.location.origin]), []);
  if (!origins) return null;
  return (
    <div style={{ height: "100vh", display: "flex", flexDirection: "column" }}>
      <EmbedFrame
        allowedOrigins={origins}
        apiOrigin={origins[0]!}
        createClient={(getToken) => mockClient({ getToken })}
      />
    </div>
  );
}
