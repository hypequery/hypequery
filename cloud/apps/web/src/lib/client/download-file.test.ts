import { describe, expect, it } from "vitest";
import { filenameOf } from "./download-file";

describe("server downloads", () => {
  it("reads the filename a response names, the UTF-8 form first", () => {
    expect(filenameOf(`attachment; filename="cafe.csv"; filename*=UTF-8''caf%C3%A9.csv`)).toBe(
      "café.csv",
    );
    expect(filenameOf(`attachment; filename="revenue.xlsx"`)).toBe("revenue.xlsx");
    expect(filenameOf(null)).toBeNull();
  });
});
