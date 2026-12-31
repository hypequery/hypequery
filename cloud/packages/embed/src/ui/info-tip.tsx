"use client";

import { useState, type ReactNode } from "react";
import { RiInformationLine as Info } from "@remixicon/react";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "./tooltip";
import { cn } from "./utils";

/**
 * An info icon that explains what it sits beside, on hover, focus or tap. For
 * standing explanations; anything the reader must act on stays in view.
 */
export function InfoTip({
  about,
  className,
  children,
}: {
  /** What it explains, for the button's name: "About query time". */
  about: string;
  className?: string;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  return (
    <TooltipProvider delayDuration={150}>
      <Tooltip open={open} onOpenChange={setOpen}>
        <TooltipTrigger asChild>
          <button
            type="button"
            aria-label={`About ${about}`}
            className={cn(
              "inline-flex size-4 shrink-0 items-center justify-center rounded text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring",
              className,
            )}
            // Radix closes a tooltip on press; a tap is the only way to open one on a phone.
            onPointerDown={(event) => event.preventDefault()}
            onClick={(event) => {
              event.preventDefault();
              setOpen(true);
            }}
          >
            <Info aria-hidden className="size-3.5" />
          </button>
        </TooltipTrigger>
        <TooltipContent className="max-w-sm px-3 py-2 text-base leading-relaxed font-normal tracking-normal normal-case">
          {children}
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}
