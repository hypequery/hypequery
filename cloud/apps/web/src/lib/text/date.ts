/** Dates and ages as short text, in the reader's time zone. */

const DAY = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric" });

/** A date such as "3 Dec 2026". */
export const formatDay = (value: string | number | Date) => DAY.format(new Date(value));

/** How long ago something happened: "Just now", "5 min ago", "3 h ago", "12 d ago", then its date. */
export function timeAgo(value: string | number | Date, now = Date.now()) {
  const minutes = Math.round((now - new Date(value).getTime()) / 60_000);
  if (minutes < 1) return "Just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.round(hours / 24);
  return days < 30 ? `${days} d ago` : formatDay(value);
}
