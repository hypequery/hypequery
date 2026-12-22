import { describe, expect, it } from "vitest";
import { cursorPageSearch, hasPreviousCursorPage } from "./cursor-pages";

describe("cursor pages", () => {
  it("walks forward and back through the pages it came from", () => {
    const first = new URLSearchParams("status=error");
    expect(hasPreviousCursorPage(first)).toBe(false);
    const second = cursorPageSearch(first, "next", "c1");
    expect(second.get("cursor")).toBe("c1");
    const third = cursorPageSearch(second, "next", "c2");
    expect(third.get("cursor")).toBe("c2");
    expect(hasPreviousCursorPage(third)).toBe(true);

    const back = cursorPageSearch(third, "previous", null);
    expect(back.get("cursor")).toBe("c1");
    expect(back.get("status")).toBe("error");
    const start = cursorPageSearch(back, "previous", null);
    expect(start.toString()).toBe("status=error");
  });

  it("goes to the first page from a page opened directly", () => {
    expect(cursorPageSearch(new URLSearchParams("cursor=c9"), "previous", null).toString()).toBe(
      "",
    );
  });
});
