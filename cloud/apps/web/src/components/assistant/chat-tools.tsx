"use client";
import { RiStackLine as Layers } from "@remixicon/react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import type { ChatContext } from "./use-assistant-chat";

/** 1,234 → "1.2k"; 1,234,567 → "1.2M". */
export function formatTokens(tokens: number) {
  if (tokens < 1_000) return String(tokens);
  if (tokens < 1_000_000) return `${(tokens / 1_000).toFixed(tokens < 10_000 ? 1 : 0)}k`;
  return `${(tokens / 1_000_000).toFixed(1)}M`;
}

const ASIDE_BUTTON =
  "h-6 gap-1 rounded-md px-1.5 text-xs font-normal text-muted-foreground [&_svg]:size-3.5";

/**
 * How much of the context window the chat holds, with Compact now. Long chats
 * are also summarized automatically before a turn past `autoCompactAt`.
 */
export function ContextMeter({
  context,
  compacting,
  disabled,
  onCompact,
}: {
  context: ChatContext;
  compacting: boolean;
  disabled: boolean;
  onCompact: () => void;
}) {
  const share = Math.min(1, context.tokens / context.window);
  const percent = Math.round(share * 100);
  const near = context.tokens >= context.autoCompactAt * 0.8;
  const radius = 6;
  const circumference = 2 * Math.PI * radius;
  return (
    <Popover>
      {/* Its own provider: the onboarding chat renders outside the app shell's. */}
      <TooltipProvider delayDuration={150}>
        <Tooltip>
          <TooltipTrigger asChild>
            <PopoverTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className={ASIDE_BUTTON}
                aria-label={`Context: ${context.tokens.toLocaleString()} of ${context.window.toLocaleString()} tokens used`}
              >
                <svg aria-hidden viewBox="0 0 16 16" className="size-3.5 -rotate-90">
                  <circle
                    cx="8"
                    cy="8"
                    r={radius}
                    fill="none"
                    strokeWidth="2"
                    className="stroke-border"
                  />
                  <circle
                    cx="8"
                    cy="8"
                    r={radius}
                    fill="none"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeDasharray={circumference}
                    strokeDashoffset={
                      circumference * (1 - Math.max(share, context.tokens ? 0.02 : 0))
                    }
                    className={near ? "stroke-draft" : "stroke-accent"}
                  />
                </svg>
                {/* A new chat shows the ring alone; a bare "0" reads like an unknown count. */}
                {context.tokens ? (
                  <span className="font-mono tabular-nums">
                    {/* A share of the window; under 1% would round to a misleading 0%. */}
                    {percent < 1 ? "<1" : percent}%
                  </span>
                ) : null}
              </Button>
            </PopoverTrigger>
          </TooltipTrigger>
          <TooltipContent>
            Context: {percent}% of {formatTokens(context.window)} tokens used
          </TooltipContent>
        </Tooltip>
      </TooltipProvider>
      <PopoverContent align="start" className="w-80 rounded-xl p-3.5 text-base">
        <div className="flex items-baseline justify-between gap-2">
          <h3 className="font-semibold">Context</h3>
          <span className="font-mono text-base tabular-nums text-muted-foreground">
            {formatTokens(context.tokens)} / {formatTokens(context.window)} · {percent}%
          </span>
        </div>
        <div
          role="meter"
          aria-label="Context used"
          aria-valuemin={0}
          aria-valuemax={context.window}
          aria-valuenow={context.tokens}
          className="relative mt-2.5 h-1.5 overflow-hidden rounded-full bg-border"
        >
          <div
            className={cn("h-full rounded-full", near ? "bg-draft" : "bg-accent")}
            style={{ width: `${Math.max(share * 100, context.tokens ? 1 : 0)}%` }}
          />
          <div
            aria-hidden
            title="Summarized automatically here"
            className="absolute inset-y-0 w-px bg-foreground/40"
            style={{ left: `${(context.autoCompactAt / context.window) * 100}%` }}
          />
        </div>
        <p className="mt-2.5 leading-relaxed text-muted-foreground">
          What the assistant reads each turn: its instructions, the data model, your business
          context and this conversation. Past {formatTokens(context.autoCompactAt)} tokens, earlier
          messages are summarized automatically. You keep seeing all of them.
        </p>
        {context.compactions ? (
          <p className="mt-1.5 text-base text-muted-foreground">
            Summarized {context.compactions} time{context.compactions === 1 ? "" : "s"} so far.
          </p>
        ) : null}
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="mt-3 w-full"
          loading={compacting}
          loadingText="Summarizing…"
          disabled={disabled || compacting || !context.canCompact}
          onClick={onCompact}
        >
          <Layers />
          Compact now
        </Button>
      </PopoverContent>
    </Popover>
  );
}
