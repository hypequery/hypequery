import {
  BRIDGE_VERSION,
  EMBED_PROTOCOL_VERSION,
  mountEmbed,
  type EmbedCommand,
  type EmbedTheme,
  type HostEvent,
  type MountEmbedOptions,
  type MountedEmbed,
  type QueryFilter,
} from "@hypequery/embed";
import * as iframe from "@hypequery/embed/iframe";

// A host page with no framework: no React installed, no @types/react.
const theme: EmbedTheme = { colorScheme: "dark", colors: { accent: "#0f766e" } };
const region: QueryFilter = {
  kind: "comparison",
  operator: "eq",
  left: { kind: "reference", name: "region" },
  right: { kind: "literal", value: "EMEA" },
};
const options: MountEmbedOptions = {
  container: document.getElementById("analytics")!,
  url: "https://app.hypequery.com/embed/acme-analytics",
  getToken: async () => ({ token: "token", expiresAt: Date.now() + 60_000 }),
  onEvent: (event: HostEvent) => {
    if (event.type === "answer") console.info(event.answer.title, event.rowCount);
  },
  theme,
  pageFilters: [region],
};
if (iframe.mountEmbed !== mountEmbed) throw new Error("The iframe entry differs from the root.");
const embed: MountedEmbed = mountEmbed(options);
const command: EmbedCommand = { command: "ask", text: "How are we trending?" };
embed.ask(command.command === "ask" ? command.text : "");
embed.setContext([region]);
embed.setTheme(theme);
void [BRIDGE_VERSION, EMBED_PROTOCOL_VERSION];
