"use client";

import { useRef, useState } from "react";
import { RiInformationLine as Info } from "@remixicon/react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/popover";
import { cn } from "@/lib/utils";

/** The store sentence; a region only when one is configured as a label. */
export function dataStoreSentence(region: string | null) {
  return `Stored in hypequery's hosted ClickHouse${region ? `, in ${region}` : ""}, in a database only this project can read.`;
}

/** Decision 0023 §6–7: where uploaded data lives, how long, and what the assistant sees. */
export function DataHandlingPoints({ region }: { region: string | null }) {
  return (
    <ul className="list-disc space-y-1 pl-4 text-left">
      <li>{dataStoreSentence(region)}</li>
      <li>Kept until you delete it; uploaded files are removed once loaded.</li>
      <li>
        To suggest a model, the assistant reads table metadata and a small sample of values, which
        are sent to the AI model provider.
      </li>
    </ul>
  );
}

/**
 * A small trigger; the points show on hover or focus, and a click (or tap) pins
 * them open until Escape or a click elsewhere. A Radix tooltip closes on
 * pointerdown, so a button-styled trigger never opened when clicked.
 */
export function DataHandlingNote({
  region,
  className,
}: {
  region: string | null;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const [pinned, setPinned] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const peek = (next: boolean) => {
    if (!pinned) setOpen(next);
  };
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setPinned(false);
      }}
    >
      <PopoverAnchor asChild>
        <Button
          ref={triggerRef}
          type="button"
          variant="link"
          size="sm"
          aria-expanded={open}
          data-state={open ? "open" : "closed"}
          className={cn("h-auto gap-1 p-0 text-sm text-muted-foreground", className)}
          onPointerEnter={(event) => event.pointerType === "mouse" && peek(true)}
          onPointerLeave={(event) => event.pointerType === "mouse" && peek(false)}
          onFocus={() => peek(true)}
          onBlur={() => peek(false)}
          onClick={() => {
            setPinned(!pinned);
            setOpen(!pinned);
          }}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              setPinned(false);
              setOpen(false);
            }
          }}
        >
          <Info aria-hidden className="size-3.5" />
          How your data is handled
        </Button>
      </PopoverAnchor>
      <PopoverContent
        role="tooltip"
        side="top"
        className="w-auto max-w-xs rounded border-0 bg-foreground px-2 py-1 text-base text-background"
        // The trigger handles its own clicks; it isn't "outside".
        onInteractOutside={(event) => {
          if (triggerRef.current?.contains(event.target as Node)) event.preventDefault();
        }}
        onOpenAutoFocus={(event) => event.preventDefault()}
        onCloseAutoFocus={(event) => event.preventDefault()}
      >
        <DataHandlingPoints region={region} />
      </PopoverContent>
    </Popover>
  );
}
