import Link from "next/link";
import { RiErrorWarningLine as CircleAlert } from "@remixicon/react";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export function LiveDataNotice({
  canConfigure,
  className,
}: {
  canConfigure: boolean;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "flex flex-col gap-3 border-y border-amber-500/20 bg-amber-500/[0.04] px-4 py-3 text-base sm:flex-row sm:items-center",
        className,
      )}
    >
      <CircleAlert className="size-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
      <div className="min-w-0 flex-1">
        <p className="font-medium text-foreground">Live data is unavailable</p>
        <p className="mt-0.5 text-base text-text-dim">
          Connect ClickHouse or upload CSV files to query this project. Source and deployment
          metadata remain available.
        </p>
      </div>
      {canConfigure ? (
        <Button
          asChild
          variant="ghost"
          size="sm"
          className="h-7 shrink-0 self-start px-2 text-base sm:self-auto"
        >
          <Link href="/onboarding/clickhouse">Add data</Link>
        </Button>
      ) : (
        <span className="shrink-0 text-base text-text-dim">Ask an organisation admin</span>
      )}
    </div>
  );
}
