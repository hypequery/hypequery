import { describe, expect, it } from "vitest";

import { isBlockedNetworkAddress } from "./test-connection";

describe("isBlockedNetworkAddress", () => {
  it("blocks loopback and private network addresses", () => {
    expect(isBlockedNetworkAddress("127.0.0.1")).toBe(true);
    expect(isBlockedNetworkAddress("10.0.0.1")).toBe(true);
    expect(isBlockedNetworkAddress("192.168.1.10")).toBe(true);
    expect(isBlockedNetworkAddress("::1")).toBe(true);
    expect(isBlockedNetworkAddress("::ffff:127.0.0.1")).toBe(true);
    expect(isBlockedNetworkAddress("fd00::1")).toBe(true);
    expect(isBlockedNetworkAddress("::127.0.0.1")).toBe(true);
    expect(isBlockedNetworkAddress("64:ff9b::a9fe:aa02")).toBe(true);
  });

  it("allows public network addresses", () => {
    expect(isBlockedNetworkAddress("1.1.1.1")).toBe(false);
    expect(isBlockedNetworkAddress("2606:4700:4700::1111")).toBe(false);
  });
});
