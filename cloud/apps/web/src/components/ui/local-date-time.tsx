"use client";

import { useHydrated } from "@/lib/client/browser-state";

export function LocalDateTime({
  value,
  dateOnly = false,
}: {
  value: Date | string;
  dateOnly?: boolean;
}) {
  const hydrated = useHydrated();
  const date = new Date(value);
  const label = hydrated
    ? dateOnly
      ? date.toLocaleDateString()
      : date.toLocaleString()
    : new Intl.DateTimeFormat("en-GB", {
        dateStyle: "medium",
        ...(dateOnly ? {} : { timeStyle: "short" as const }),
        timeZone: "UTC",
      }).format(date);
  return <time dateTime={date.toISOString()}>{label}</time>;
}
