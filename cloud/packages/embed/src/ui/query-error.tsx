"use client";
import { RiErrorWarningLine as Warning, RiRefreshLine as Retry } from "@remixicon/react";
import { createContext, useContext, type ReactNode } from "react";
import { Button } from "./button";
import { cn } from "./utils";

/** The app request a card's rows came from, to quote to support. */
export function RequestId({ id, href }: { id: string; href?: string | undefined }) {
  return (
    <span data-slot="request-id" className="text-muted-foreground">
      Request ID: <code className="font-mono select-all">{id}</code>
      {href ? (
        <>
          {" · "}
          <a href={href} className="underline underline-offset-2 hover:text-foreground">
            View in Logs
          </a>
        </>
      ) : null}
    </span>
  );
}

/** A failure's title: which limit it hit when the gateway's code says, else the general one. */
const TITLES: Readonly<Record<string, string>> = {
  HQ_EXEC_QUERY_TIME_LIMIT: "This query took too long",
  HQ_EXEC_QUERY_MEMORY_LIMIT: "This query needed too much memory",
  HQ_EXEC_QUERY_RESULT_LIMIT: "This result is too large",
  HQ_SEMANTIC_BUDGET_EXCEEDED: "This result is too large",
};

export function queryErrorTitle(code: string | undefined): string {
  return (
    (code !== undefined && Object.hasOwn(TITLES, code) ? TITLES[code] : undefined) ??
    "Couldn't load this data"
  );
}

/** A failed query, as a host's `QueryRefusalContext` is asked about it. */
export type QueryRefusal = {
  readonly message: string;
  readonly code?: string | undefined;
  readonly compact: boolean;
};

/**
 * Lets a host show some refusals its own way, e.g. the app's plan limits with
 * Upgrade, in place of the message and "Try again" (which can't help). It
 * returns null for every failure it leaves to the standard view. Embeds set
 * none.
 */
export const QueryRefusalContext = createContext<((refusal: QueryRefusal) => ReactNode) | null>(
  null,
);

/**
 * Why a card's or tile's query failed, a link to the request in Logs when
 * known, and "Try again". Minimal: an icon and two lines. With a `height` it fills
 * the space the chart would have, so a failed tile keeps its size;
 * `compact` fits a one-line slot, e.g. a KPI.
 */
export function QueryError({
  message,
  code,
  requestId,
  requestHref,
  onRetry,
  height,
  compact = false,
}: {
  readonly message?: string | null;
  /** The gateway's code, e.g. `HQ_EXEC_QUERY_TIME_LIMIT`, which names the limit in the title. */
  readonly code?: string | undefined;
  readonly requestId?: string | undefined;
  /** Where to read the failed request, e.g. the app's Logs. */
  readonly requestHref?: string | undefined;
  readonly onRetry: () => void;
  /** The chart's height in pixels, to hold its place. */
  readonly height?: number;
  /** One row instead of a centred block. */
  readonly compact?: boolean;
}) {
  const renderRefusal = useContext(QueryRefusalContext);
  const hosted = message ? renderRefusal?.({ message, code, compact }) : null;
  if (hosted)
    return (
      <div
        data-slot="query-error"
        style={!compact && height ? { height } : undefined}
        className={cn(
          compact ? "py-2" : "flex flex-col items-center justify-center px-6",
          !compact && !height && "py-8",
        )}
      >
        {hosted}
      </div>
    );
  const detail = message ?? "The query could not run.";
  const retry = (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      className={cn("h-7 gap-1 px-2 text-muted-foreground", compact && "ml-auto")}
      onClick={onRetry}
    >
      <Retry aria-hidden />
      Try again
    </Button>
  );
  // The message is what helps, so it gets the room: no request ID beside it (Logs has it).
  if (compact)
    return (
      <div role="alert" data-slot="query-error" className="flex items-start gap-2 py-2 text-base">
        <Warning aria-hidden className="mt-0.5 size-4 shrink-0 text-destructive" />
        <span className="min-w-0 flex-1 text-muted-foreground [overflow-wrap:anywhere]">
          {detail}
        </span>
        {retry}
      </div>
    );
  return (
    <div
      role="alert"
      data-slot="query-error"
      style={height ? { height } : undefined}
      className={cn(
        "flex flex-col items-center justify-center gap-2 px-6 text-center text-base",
        !height && "py-8",
      )}
    >
      <Warning aria-hidden className="size-5 text-destructive" />
      <div className="max-w-lg space-y-0.5">
        <p className="font-medium text-foreground">{queryErrorTitle(code)}</p>
        <p className="text-muted-foreground [overflow-wrap:anywhere]">{detail}</p>
        {requestId && requestHref ? (
          <a
            href={requestHref}
            className="text-muted-foreground underline underline-offset-2 hover:text-foreground"
          >
            View in Logs
          </a>
        ) : null}
      </div>
      {retry}
    </div>
  );
}
