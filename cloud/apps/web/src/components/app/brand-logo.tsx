import Link from "next/link";

import { cn } from "@/lib/utils";

export function BrandLogo({
  href = "/",
  size = "default",
  className,
}: {
  href?: string;
  size?: "compact" | "default" | "large";
  className?: string;
}) {
  return (
    <Link href={href} className={cn("group flex min-w-0 items-center text-foreground", className)}>
      <span
        className={cn(
          "truncate font-bold tracking-[-0.035em]",
          size === "large" ? "text-lg" : "text-base",
        )}
      >
        hypequery
      </span>
    </Link>
  );
}
