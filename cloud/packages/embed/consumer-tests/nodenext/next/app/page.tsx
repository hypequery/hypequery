"use client";

import { EmbedChat, EmbedClient, EmbedProvider } from "@hypequery/embed/internal/react";

const client = new EmbedClient({
  baseUrl: "https://example.com",
  getToken: async () => "token",
});

export default function Page() {
  return (
    <EmbedProvider client={client}>
      <EmbedChat threadId={null} />
    </EmbedProvider>
  );
}
