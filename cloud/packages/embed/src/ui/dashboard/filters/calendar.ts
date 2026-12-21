/** A calendar month, 0-based as in `Date`. */
export type Month = { readonly year: number; readonly month: number };

export const WEEKDAYS = ["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"] as const;

const pad = (value: number) => String(value).padStart(2, "0");

export const monthOf = (day: string): Month => ({
  year: Number(day.slice(0, 4)),
  month: Number(day.slice(5, 7)) - 1,
});

export function shiftMonth({ year, month }: Month, by: number): Month {
  const date = new Date(Date.UTC(year, month + by, 1));
  return { year: date.getUTCFullYear(), month: date.getUTCMonth() };
}

export function monthLabel({ year, month }: Month) {
  return new Date(Date.UTC(year, month, 1)).toLocaleDateString("en-US", {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });
}

/** A day as the calendar reads it aloud ("September 7, 2026"). */
export function dayLabel(day: string) {
  return new Date(`${day}T00:00:00Z`).toLocaleDateString("en-US", {
    month: "long",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  });
}

/** A month's days as `YYYY-MM-DD`, weeks starting Monday, with blanks before the 1st. */
export function monthGrid({ year, month }: Month): (string | null)[] {
  const first = new Date(Date.UTC(year, month, 1)).getUTCDay();
  const blanks = (first + 6) % 7;
  const length = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return [
    ...Array.from({ length: blanks }, () => null),
    ...Array.from({ length }, (_, at) => `${year}-${pad(month + 1)}-${pad(at + 1)}`),
  ];
}
