import { expect, it } from "vitest";
import { formatDay, timeAgo } from "./date";

const NOW = Date.UTC(2026, 11, 23, 12);
const MINUTE = 60_000;
const ago = (ms: number) => timeAgo(NOW - ms, NOW);

it("says how long ago in the largest whole unit, then the date", () => {
  expect(ago(20_000)).toBe("Just now");
  expect(ago(5 * MINUTE)).toBe("5 min ago");
  expect(ago(3 * 60 * MINUTE)).toBe("3 h ago");
  expect(ago(12 * 24 * 60 * MINUTE)).toBe("12 d ago");
  expect(ago(40 * 24 * 60 * MINUTE)).toBe(formatDay(NOW - 40 * 24 * 60 * MINUTE));
  expect(formatDay(NOW)).toBe("23 Dec 2026");
});
