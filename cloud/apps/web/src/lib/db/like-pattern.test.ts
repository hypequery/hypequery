import { describe, expect, it } from "vitest";
import { containsLikePattern } from "./like-pattern";

describe("containsLikePattern", () => {
  it("wraps the term and escapes LIKE wildcards", () => {
    expect(containsLikePattern("north")).toBe("%north%");
    expect(containsLikePattern("50%_off\\")).toBe("%50\\%\\_off\\\\%");
  });
});
