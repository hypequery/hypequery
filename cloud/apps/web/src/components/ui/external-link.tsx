import type { ReactNode } from "react";
import { RiArrowRightUpLine as ArrowUpRight } from "@remixicon/react";
import { cn } from "@/lib/utils";

/** A link off the app, e.g. to the docs: opens in a new tab, marked with an up-right arrow. */
export function ExternalLink({
  href,
  children,
  className,
}: {
  href: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className={cn(
        "inline-flex items-center gap-1 text-base text-muted-foreground underline-offset-2 hover:text-foreground hover:underline",
        className,
      )}
    >
      {children}
      <ArrowUpRight aria-hidden className="size-3.5" />
    </a>
  );
}
