import { describe, expect, it, vi } from "vitest";
import { POST } from "./route";

describe("POST /api/csp-report", () => {
  it("logs violations and answers 204 whatever arrives", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const report = (body: string) =>
      POST(new Request("https://cloud.hypequery.com/api/csp-report", { method: "POST", body }));
    const response = await report(
      JSON.stringify({
        "csp-report": {
          "document-uri": "https://cloud.hypequery.com/login",
          "violated-directive": "img-src",
          "blocked-uri": "https://cdn.example.com/a.png",
        },
      }),
    );
    expect(response.status).toBe(204);
    expect(warn).toHaveBeenCalledWith(
      "csp violation",
      expect.objectContaining({ directive: "img-src" }),
    );
    expect((await report("x".repeat(40 * 1024))).status).toBe(204);
    expect((await report("garbage")).status).toBe(204);
    const declaredTooLarge = await POST(
      new Request("https://cloud.hypequery.com/api/csp-report", {
        method: "POST",
        headers: { "content-length": String(1024 * 1024) },
        body: "{}",
      }),
    );
    expect(declaredTooLarge.status).toBe(204);
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });
});
