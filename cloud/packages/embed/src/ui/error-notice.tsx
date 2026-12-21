"use client";
import { RiErrorWarningLine as Warning, RiRefreshLine as Retry } from "@remixicon/react";
import { Button } from "./button";
import { cn } from "./utils";

/**
 * Something failed: a warning icon, what went wrong, and "Try again" when it
 * can. Minimal on purpose, the same everywhere: a chat that didn't load, a
 * list that didn't load, a save that didn't go through.
 */
export function ErrorNotice({
  message,
  onRetry,
  className,
}: {
  readonly message: string;
  readonly onRetry?: () => void;
  readonly className?: string;
}) {
  return (
    <div
      role="alert"
      data-slot="error-notice"
      className={cn("flex items-start gap-2 text-base", className)}
    >
      {/* The icon sits on the first line; the text wraps beside it. */}
      <Warning aria-hidden className="mt-0.5 size-4 shrink-0 text-destructive" />
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
        <span className="min-w-0 break-words text-foreground">{message}</span>
        {onRetry ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="-my-1 h-7 gap-1 px-2 text-muted-foreground"
            onClick={onRetry}
          >
            <Retry aria-hidden />
            Try again
          </Button>
        ) : null}
      </div>
    </div>
  );
}
