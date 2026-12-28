"use client";

import type { ReactNode } from "react";
import { RiCloseLine as Close } from "@remixicon/react";
import { IconButton } from "@/components/ui/button";

/** One line pinned above the setup chat, dismissible unless it says what must be fixed first. */
export function SetupBanner({
  label,
  icon,
  title,
  children,
  action,
  role,
  onDismiss,
}: {
  label: string;
  icon: ReactNode;
  title: string;
  /** What follows the title, in the quieter colour. */
  children: ReactNode;
  action?: ReactNode;
  role?: "status";
  onDismiss?: () => void;
}) {
  return (
    <section
      aria-label={label}
      role={role}
      className="flex shrink-0 items-center gap-3 border-b border-border bg-card px-4 py-2 text-base"
    >
      {icon}
      <span className="min-w-0">
        <span className="font-medium">{title}</span>
        <span className="text-muted-foreground"> · {children}</span>
      </span>
      <span className="ml-auto flex shrink-0 items-center gap-3">
        {action}
        {onDismiss ? (
          <IconButton
            type="button"
            variant="ghost"
            tooltip="Dismiss"
            className="size-7"
            onClick={onDismiss}
          >
            <Close aria-hidden className="size-4" />
          </IconButton>
        ) : null}
      </span>
    </section>
  );
}
