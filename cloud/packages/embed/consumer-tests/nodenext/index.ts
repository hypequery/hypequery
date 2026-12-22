import { BRIDGE_VERSION, mountEmbed } from "@hypequery/embed";
import { EmbedClient } from "@hypequery/embed/internal/client";
import { tileQuery } from "@hypequery/embed/internal/dashboard";
import { CHART_TYPES } from "@hypequery/embed/internal/charts";
import type { DashboardDocument } from "@hypequery/embed/internal/protocol";

const client = new EmbedClient({
  baseUrl: "https://example.com",
  getToken: async () => "token",
});

const document: DashboardDocument | undefined = undefined;

void [BRIDGE_VERSION, CHART_TYPES, client, document, mountEmbed, tileQuery];
