"use client";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { heldReasonDetail } from "@/lib/semantic-draft/checks/held-reasons";

/** A held reason in a few words; hovering or focusing it says why and what to do. */
export function HeldReason({ text }: { text: string }) {
  const detail = heldReasonDetail(text);
  if (!detail) return <>{text}</>;
  return (
    <TooltipProvider delayDuration={150}>
      <Tooltip>
        <TooltipTrigger asChild>
          <span
            tabIndex={0}
            className="underline decoration-border-strong decoration-dotted underline-offset-2 outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            {text}
          </span>
        </TooltipTrigger>
        <TooltipContent className="max-w-xs">{detail}</TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}
