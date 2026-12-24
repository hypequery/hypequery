import Link from "next/link";
import {
  RiDatabase2Line as Database,
  RiErrorWarningLine as Warning,
  RiRefreshLine as Retry,
} from "@remixicon/react";
import { Button } from "@/components/ui/button";

const UNREACHABLE = "ClickHouse could not be reached:";

/**
 * The chat couldn't open its first draft. Fills the chat area: an icon, what
 * went wrong, "Try again", and for admins a way to the connection when the
 * connection is the cause.
 */
export function ChatUnavailable({
  message,
  connection,
  canManageConnection,
}: {
  readonly message: string;
  /** The ClickHouse connection failed, whether or not ClickHouse was reached. */
  readonly connection: boolean;
  readonly canManageConnection: boolean;
}) {
  const unreachable = message.startsWith(UNREACHABLE);
  // The prefix becomes the title, so the detail doesn't say it twice.
  const detail = unreachable ? message.slice(UNREACHABLE.length).trim() : message;
  const Icon = connection ? Database : Warning;
  const title = unreachable
    ? "Couldn't reach ClickHouse"
    : connection
      ? "Couldn't use the ClickHouse connection"
      : "Couldn't open the chat";
  return (
    <div className="flex min-h-full flex-1 items-center justify-center p-6">
      <div
        role="alert"
        data-slot="chat-unavailable"
        className="flex max-w-sm flex-col items-center gap-3 text-center"
      >
        <span className="flex size-10 items-center justify-center rounded-full bg-destructive/10 text-destructive">
          <Icon aria-hidden className="size-5" />
        </span>
        <div className="flex flex-col gap-1">
          <h1 className="text-lg font-medium text-foreground">{title}</h1>
          <p className="text-base text-muted-foreground">{detail}</p>
        </div>
        <div className="flex flex-wrap justify-center gap-2 pt-1">
          <Button asChild size="sm">
            <Link href="/chat" prefetch={false}>
              <Retry aria-hidden />
              Try again
            </Link>
          </Button>
          {connection && canManageConnection ? (
            <Button asChild size="sm" variant="outline">
              <Link href="/settings/clickhouse">Check connection</Link>
            </Button>
          ) : null}
        </div>
      </div>
    </div>
  );
}
