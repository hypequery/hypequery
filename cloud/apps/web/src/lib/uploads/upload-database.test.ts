import { describe, expect, it } from "vitest";
import { isUploadDatabase } from "./upload-database";

describe("isUploadDatabase", () => {
  it("matches only up_ followed by 32 lowercase hex characters", () => {
    expect(isUploadDatabase("up_a6bf706ecb1e4711b9ed1b66d41325a7")).toBe(true);
    expect(isUploadDatabase("up_A6BF706ECB1E4711B9ED1B66D41325A7")).toBe(false);
    expect(isUploadDatabase("up_short")).toBe(false);
    expect(isUploadDatabase("analytics")).toBe(false);
    expect(isUploadDatabase("hypequery_examples")).toBe(false);
  });
});
