import { describe, expect, it } from "vitest";
import { projectProtocolTarget, protocolNameOfTarget } from "./protocol-target";

describe("projectProtocolTarget", () => {
  it("returns a plain object, so Server Components can pass it to Client Components", () => {
    const target = projectProtocolTarget("acme:shop");
    expect(Object.getPrototypeOf(target)).toBe(Object.prototype);
    expect(target).toEqual({ project: "acme:shop", environment: "production" });
    expect(protocolNameOfTarget(target)).toBe("acme:shop");
  });

  it("still validates the protocol name", () => {
    expect(() => projectProtocolTarget("not a protocol name!")).toThrow();
  });
});
