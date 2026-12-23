/** What to show for a caught failure: its own message, or `fallback` when it has none. */
export function errorMessage(failure: unknown, fallback = "Something went wrong.") {
  return failure instanceof Error && failure.message ? failure.message : fallback;
}
