import { describe, expect, it } from "vitest";

import { safeCallbackUrl } from "./safe-callback-url";

describe("safeCallbackUrl", () => {
  it("preserves only same-origin paths and query parameters", () => {
    expect(safeCallbackUrl("/datasets?tab=deployments")).toBe("/datasets?tab=deployments");
  });

  it.each([
    "//evil.example/path",
    "/\n/evil.example",
    "/\r/evil.example",
    "/\t/evil.example",
    "https://evil.example/path",
    "https:\\evil.example",
  ])("rejects an external callback encoded as %j", (callback) => {
    expect(safeCallbackUrl(callback)).toBe("/");
  });

  it("preserves an opaque CLI authorization handle", () => {
    const callback = `/cli/authorize?request=${"a".repeat(43)}`;
    expect(safeCallbackUrl(callback)).toBe(callback);
  });

  it.each([
    "/cli/authorize?redirect_uri=http%3A%2F%2F127.0.0.1%3A50642%2Fcallback",
    "/cli/authorize?redirect_uri=127.0.0.1%3A50642",
    "/cli/authorize?redirect_uri=a:b",
  ])("rejects %j, which Better Auth would refuse at magic-link verification", (callback) => {
    expect(safeCallbackUrl(callback)).toBe("/");
  });
});
