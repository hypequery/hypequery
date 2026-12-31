/** A stored chat, or an answer's trace, holding results the member may no longer see. */
export class LimitedHistoryError extends Error {
  constructor() {
    super("This chat used data you no longer have access to.");
    this.name = "LimitedHistoryError";
  }
}
