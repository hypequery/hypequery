import { describe, expect, it } from "vitest";
import { groupThreads, threadGroup, threadTitle } from "./thread-groups";

describe("chat titles", () => {
  it("uses the first line of the first message, cut at a word", () => {
    expect(threadTitle("  How is revenue\n defined?")).toBe("How is revenue");
    expect(threadTitle("")).toBe("New chat");
    const long = threadTitle(
      "Add a measure for net revenue that subtracts refunds and discounts from gross order value",
    );
    expect(long).toBe("Add a measure for net revenue that subtracts refunds and…");
    expect(long.length).toBeLessThanOrEqual(61);
  });
});

describe("chat sidebar groups", () => {
  const now = new Date(2026, 9, 18, 9, 0);
  it("sorts by local calendar day", () => {
    expect(threadGroup(new Date(2026, 9, 18, 0, 5), now)).toBe("Today");
    expect(threadGroup(new Date(2026, 9, 17, 23, 59), now)).toBe("Yesterday");
    expect(threadGroup(new Date(2026, 9, 12), now)).toBe("Previous 7 days");
    expect(threadGroup(new Date(2026, 8, 25), now)).toBe("Previous 30 days");
    expect(threadGroup(new Date(2026, 6, 1), now)).toBe("Older");
  });

  it("filters by title and leaves out empty groups", () => {
    const threads = [
      { title: "Revenue", lastActivityAt: new Date(2026, 9, 18, 8).toISOString() },
      { title: "Refunds", lastActivityAt: new Date(2026, 9, 10).toISOString() },
      { title: "Tenants", lastActivityAt: new Date(2026, 9, 18, 7).toISOString() },
    ];
    expect(groupThreads(threads, "re", now)).toEqual([
      { group: "Today", threads: [threads[0]] },
      { group: "Previous 30 days", threads: [threads[1]] },
    ]);
  });

  it("puts pinned chats first, latest pin first, and only there", () => {
    const threads = [
      { title: "Today's", lastActivityAt: new Date(2026, 9, 18, 8).toISOString(), pinnedAt: null },
      {
        title: "Old pin",
        lastActivityAt: new Date(2026, 6, 1).toISOString(),
        pinnedAt: new Date(2026, 9, 1).toISOString(),
      },
      {
        title: "New pin",
        lastActivityAt: new Date(2026, 9, 18, 7).toISOString(),
        pinnedAt: new Date(2026, 9, 17).toISOString(),
      },
    ];
    expect(groupThreads(threads, "", now)).toEqual([
      { group: "Pinned", threads: [threads[2], threads[1]] },
      { group: "Today", threads: [threads[0]] },
    ]);
  });
});
