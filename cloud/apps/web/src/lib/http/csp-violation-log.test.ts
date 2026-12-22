import { describe, expect, it, vi } from "vitest";
import { createViolationLog } from "./csp-violation-log";

const violation = (documentPath = "/login") => ({
  directive: "img-src",
  blocked: "https://cdn.example.com",
  documentPath,
  disposition: "report" as const,
});

describe("CSP violation log", () => {
  it("logs each kind once a minute, with the repeats counted", () => {
    let time = 0;
    const write = vi.fn();
    const log = createViolationLog(write, () => time);
    for (let index = 0; index < 100; index++) log(violation());
    log(violation("/keys"));
    expect(write).toHaveBeenCalledTimes(2);
    time = 61_000;
    log(violation());
    expect(write).toHaveBeenCalledTimes(3);
    expect(write).toHaveBeenLastCalledWith(
      expect.objectContaining({ documentPath: "/login", count: 100 }),
    );
  });

  it("forgets the oldest kinds past its limit", () => {
    const write = vi.fn();
    const log = createViolationLog(write, () => 0);
    for (let index = 0; index < 600; index++) log(violation(`/p${index}`));
    log(violation("/p0"));
    expect(write).toHaveBeenCalledTimes(601);
  });
});
