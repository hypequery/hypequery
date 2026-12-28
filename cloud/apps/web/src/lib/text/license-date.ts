/** A licence's day (YYYY-MM-DD, UTC) in words: "31 December 2027". The same on the server and in any browser. */
export function licenseDate(day: string): string {
  return new Intl.DateTimeFormat("en-GB", { dateStyle: "long", timeZone: "UTC" }).format(
    new Date(`${day}T00:00:00.000Z`),
  );
}
