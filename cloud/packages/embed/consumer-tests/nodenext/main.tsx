import "@hypequery/embed/internal/styles.css";
import { EmbedChat, EmbedClient, EmbedProvider } from "@hypequery/embed/internal/react";
import { createRoot } from "react-dom/client";

const client = new EmbedClient({
  baseUrl: "https://example.com",
  getToken: async () => "token",
});

createRoot(document.getElementById("root")!).render(
  <EmbedProvider client={client}>
    <EmbedChat threadId={null} />
  </EmbedProvider>,
);
