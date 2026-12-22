import { describe, expect, it } from "vitest";

import { matchOperationPath } from "./path-match";

describe("matchOperationPath", () => {
  it("matches literal segments and captures parameters", () => {
    expect(
      matchOperationPath("/projects/{project}/connect-info", [
        "projects",
        "analytics",
        "connect-info",
      ]),
    ).toEqual({
      project: "analytics",
    });
    expect(matchOperationPath("/projects", ["projects"])).toEqual({});
  });

  it("refuses a different length, a different literal or an empty parameter", () => {
    expect(matchOperationPath("/projects/{project}", ["projects"])).toBeNull();
    expect(matchOperationPath("/projects/{project}", ["drafts", "analytics"])).toBeNull();
    expect(matchOperationPath("/projects/{project}", ["projects", ""])).toBeNull();
  });
});
