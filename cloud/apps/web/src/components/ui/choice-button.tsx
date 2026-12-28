"use client";

import type { ComponentType, ReactNode } from "react";
import Link from "next/link";
import { RiExternalLinkLine as External } from "@remixicon/react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

const CHOICE =
  "flex h-auto w-full items-start justify-start gap-3 whitespace-normal rounded-lg p-3 text-left font-normal";
/** Several to a row, e.g. a grid of guides. */
const COMPACT =
  "flex h-full w-full items-start justify-start gap-2 whitespace-normal rounded-lg p-2.5 text-left font-normal";

/** One way forward in a dialog: an icon, a title and a line saying what it does. */
export function ChoiceButton({
  icon: Icon,
  title,
  description,
  onClick,
  href,
  external = false,
  compact = false,
}: {
  icon: ComponentType<{ className?: string }>;
  title: string;
  description: ReactNode;
  onClick?: () => void;
  /** Navigates instead of acting in place. */
  href?: string;
  /** `href` is another site's, e.g. the docs: it opens in a new window and says so. */
  external?: boolean;
  /** Tighter, for several to a row. */
  compact?: boolean;
}) {
  const className = compact ? COMPACT : CHOICE;
  const body = (
    <>
      <Icon aria-hidden className="mt-0.5 size-4 shrink-0" />
      <span className="min-w-0 flex-1">
        <span className={cn("block font-medium", compact ? "text-base" : "text-base")}>
          {title}
        </span>
        <span
          className={cn(
            "block text-muted-foreground",
            compact ? "text-xs leading-snug" : "text-base",
          )}
        >
          {description}
        </span>
      </span>
      {external ? (
        <External aria-hidden className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
      ) : null}
    </>
  );
  if (href && external)
    return (
      <Button asChild variant="outline" className={className}>
        <a href={href} target="_blank" rel="noopener noreferrer" onClick={onClick}>
          {body}
          <span className="sr-only"> (opens in a new window)</span>
        </a>
      </Button>
    );
  return href ? (
    <Button asChild variant="outline" className={className}>
      <Link href={href} onClick={onClick}>
        {body}
      </Link>
    </Button>
  ) : (
    <Button type="button" variant="outline" className={className} onClick={onClick}>
      {body}
    </Button>
  );
}
