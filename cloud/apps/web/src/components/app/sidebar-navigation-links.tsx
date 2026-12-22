"use client";

import { useLinkStatus } from "next/link";
import { RiLoader4Line as LoaderCircle } from "@remixicon/react";

import { cn } from "@/lib/utils";

export function isActivePath(pathname: string, href: string) {
  return pathname === href || pathname.startsWith(`${href}/`);
}

/**
 * A clicked navigation link's page is on its way. Render it inside the Link
 * (useLinkStatus reads the nearest one). Always rendered at a fixed size, so it
 * never shifts the row, and it fades in only after 100ms, so a prefetched or
 * fast page never flashes it.
 */
export function LinkPendingHint({ className }: { className?: string }) {
  const { pending } = useLinkStatus();
  return (
    <LoaderCircle
      aria-hidden
      data-pending={pending || undefined}
      className={cn(
        "size-3 shrink-0 text-text-dim opacity-0 transition-opacity motion-reduce:animate-none",
        pending && "animate-spin opacity-100 delay-100",
        className,
      )}
    />
  );
}
