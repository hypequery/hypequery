import { describe, expect, it } from "vitest";
import { workspaceHome } from "./home";

describe("workspace home", () => {
  it.each([
    ["owner", "/chat"],
    ["admin", "/chat"],
    ["member", "/chat"],
    ["analyst", "/chat"],
    [null, "/datasets"],
  ])("sends %s to %s", (role, path) => {
    expect(workspaceHome(role)).toBe(path);
  });
});
