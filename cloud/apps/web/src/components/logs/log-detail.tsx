"use client";

import type { ReactNode } from "react";
import { RiCloseLine as X } from "@remixicon/react";
import { IconButton } from "@/components/ui/button";
import { CopyButton } from "@/components/ui/copy-button";
import {
  Sheet,
  SheetClose,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { cn } from "@/lib/utils";

/** The side panel one logged request or assistant turn opens in, named by its request ID. */
export function LogDetailSheet({
  title,
  closeLabel,
  requestId,
  onClose,
  children,
}: {
  title: string;
  closeLabel: string;
  requestId: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const descriptionId = `log-detail-${requestId}`;
  return (
    <Sheet
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <SheetContent hideClose aria-describedby={descriptionId}>
        <div className="flex h-12 shrink-0 items-center justify-between border-b border-border px-4">
          <SheetHeader className="min-w-0 space-y-0">
            <SheetTitle>{title}</SheetTitle>
            <SheetDescription
              id={descriptionId}
              className="mt-0.5 truncate font-mono text-base text-muted-foreground"
            >
              {requestId}
            </SheetDescription>
          </SheetHeader>
          <SheetClose asChild>
            <IconButton
              type="button"
              variant="ghost"
              tooltip={closeLabel}
              aria-label={closeLabel}
              className="size-8 text-muted-foreground"
            >
              <X className="size-3.5" />
            </IconButton>
          </SheetClose>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto p-4">
          <div className="flex items-center justify-between rounded-md border border-border bg-background px-3 py-2.5">
            <code className="min-w-0 truncate font-mono text-base text-muted-foreground">
              {requestId}
            </code>
            <CopyButton value={requestId} label="Copy request ID" iconOnly />
          </div>
          {children}
        </div>
      </SheetContent>
    </Sheet>
  );
}

export type LogDetailField = readonly [label: string, value: ReactNode, mono?: "mono"];

export function LogDetailFields({ fields }: { fields: readonly LogDetailField[] }) {
  return (
    <dl className="mt-5 divide-y divide-border border-y border-border">
      {fields.map(([label, value, mono]) => (
        <div key={label} className="grid grid-cols-[7rem_minmax(0,1fr)] gap-3 py-3 text-base">
          <dt className="text-muted-foreground">{label}</dt>
          <dd className={cn("min-w-0 break-words text-foreground", mono && "font-mono")}>
            {value}
          </dd>
        </div>
      ))}
    </dl>
  );
}

/** Why a request was refused or failed, and what to do about it. */
export function LogDetailReason({
  id,
  reason,
  children,
}: {
  /** The heading's id, which names the section. */
  id: string;
  reason: { readonly title: string; readonly explanation: string; readonly fix: string };
  children?: ReactNode;
}) {
  return (
    <section
      className="mt-5 rounded-md border border-border bg-background px-3.5 py-3 text-base leading-5"
      aria-labelledby={id}
    >
      <h3 id={id} className="font-medium text-foreground">
        {reason.title}
      </h3>
      <p className="mt-1 text-muted-foreground">{reason.explanation}</p>
      <p className="mt-2 text-foreground">
        <span className="font-medium">Fix: </span>
        {reason.fix}
      </p>
      {children}
    </section>
  );
}

/** What is and isn't kept about a request, at the end of its details. */
export function LogDetailNote({ children }: { children: ReactNode }) {
  return (
    <div className="mt-5 rounded-md bg-muted px-3.5 py-3 text-base leading-5 text-muted-foreground">
      {children}
    </div>
  );
}
