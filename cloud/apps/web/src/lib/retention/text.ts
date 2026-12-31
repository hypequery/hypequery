import { plural } from "@/lib/text/format";
import type { RetentionKey } from "./periods";

/** What each period covers, as Settings says it. */
export const RETENTION_LABELS: Readonly<
  Record<RetentionKey, { readonly name: string; readonly description: string }>
> = {
  requestLogs: {
    name: "Request logs",
    description: "API, MCP and assistant requests on the Logs page, with each request's query.",
  },
  chats: {
    name: "Chats",
    description:
      "Your team's chats and your customers' embedded chats, counted from when each was last used.",
  },
  auditLog: {
    name: "Audit log",
    description: "Who changed what in this organisation.",
  },
};

const DELETED: Readonly<Record<RetentionKey, (days: string) => string>> = {
  requestLogs: (days) => `Request logs older than ${days}, within the hour.`,
  chats: (days) => `Chats unused for ${days}, within a day.`,
  auditLog: (days) => `Audit log events older than ${days}, within a day.`,
};

/** What the next clean-up deletes once a period is this many days. */
export function retentionDeletes(key: RetentionKey, days: number): string {
  return DELETED[key](plural(days, "day"));
}
