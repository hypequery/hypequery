"use client";

import Link from "next/link";
import { useState } from "react";
import { RiCloseLine as Close, RiErrorWarningLine as CircleAlert } from "@remixicon/react";

import { Button, IconButton } from "@/components/ui/button";
import type { LicenseWarning } from "@/lib/entitlements/license";
import { licenseDate } from "@/lib/text/license-date";

/** App-wide, for Admins of a self-hosted instance, until dismissed or the page reloads. */
export function LicenseBanner({ license }: { license: LicenseWarning }) {
  const [dismissed, setDismissed] = useState(false);
  if (dismissed) return null;
  return (
    <div
      role="status"
      className="flex shrink-0 flex-col gap-2 border-b border-amber-500/20 bg-amber-500/[0.06] px-4 py-2 text-base sm:flex-row sm:items-center"
    >
      <CircleAlert className="size-3.5 shrink-0 text-amber-600 dark:text-amber-400" aria-hidden />
      <p className="min-w-0 flex-1 text-text-dim">
        <span className="font-medium text-foreground">
          {license.status === "ending"
            ? `The enterprise licence ends on ${licenseDate(license.lastDay)}.`
            : `The enterprise licence ended on ${licenseDate(license.lastDay)}.`}
        </span>{" "}
        Enterprise features turn off after {licenseDate(license.featuresLastDay)} unless it is
        renewed.
      </p>
      <div className="flex shrink-0 items-center gap-1 self-start sm:self-auto">
        <Button asChild variant="ghost" size="sm" className="h-7 px-2 text-base">
          <Link href="/settings/licence">View licence</Link>
        </Button>
        <IconButton
          type="button"
          variant="ghost"
          tooltip="Dismiss"
          aria-label="Dismiss"
          className="size-7 text-text-dim"
          onClick={() => setDismissed(true)}
        >
          <Close />
        </IconButton>
      </div>
    </div>
  );
}
