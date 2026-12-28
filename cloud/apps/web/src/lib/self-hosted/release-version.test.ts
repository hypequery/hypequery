import { describe, expect, it } from "vitest";

import { newestUpdate } from "./release-version";

describe("the newest update", () => {
  it("compares versions as numbers, not text", () => {
    expect(newestUpdate("1.9.0", ["1.8.0", "1.10.0", "1.9.1"])).toBe("1.10.0");
    expect(newestUpdate("1.9.0", ["1.10.0", "2.0.0", "1.11.3"])).toBe("2.0.0");
  });

  it("is null when nothing is newer", () => {
    expect(newestUpdate("1.2.0", ["1.2.0", "1.1.9", "0.9.0"])).toBeNull();
    expect(newestUpdate("1.2.0", [])).toBeNull();
  });

  it("offers a release candidate only to someone running one", () => {
    expect(newestUpdate("1.0.0", ["1.1.0-rc.0"])).toBeNull();
    expect(newestUpdate("1.0.0-rc.2", ["1.0.0-rc.1", "1.0.0-rc.10", "1.0.0-rc.9"])).toBe(
      "1.0.0-rc.10",
    );
    expect(newestUpdate("1.0.0-rc.2", ["1.0.0-rc.3", "1.0.0"])).toBe("1.0.0");
    expect(newestUpdate("1.0.0", ["1.0.0-rc.3"])).toBeNull();
  });

  it("orders pre-release parts by semver's rules", () => {
    const order = ["1.0.0-alpha", "1.0.0-alpha.1", "1.0.0-alpha.beta", "1.0.0-beta", "1.0.0-rc.1"];
    for (const [index, version] of order.entries()) {
      expect(newestUpdate(version, order.slice(0, index + 1))).toBeNull();
      expect(newestUpdate(version, order)).toBe(index === order.length - 1 ? null : "1.0.0-rc.1");
    }
  });

  it("offers nothing to a build that is not a release, and skips tags it can't read", () => {
    expect(newestUpdate("dev", ["1.0.0"])).toBeNull();
    expect(newestUpdate("acme-build", ["1.0.0"])).toBeNull();
    expect(newestUpdate("1.0.0", ["latest", "1.1", "v2.0.0", "1.0.1"])).toBe("1.0.1");
  });
});
