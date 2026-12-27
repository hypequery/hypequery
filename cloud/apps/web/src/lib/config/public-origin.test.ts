import { afterEach, describe, expect, it, vi } from "vitest";
import { publicAppOrigin } from "./public-origin";

afterEach(() => vi.unstubAllEnvs());

describe("the origin URLs in results are built on", () => {
  const request = new Request("http://10.0.0.4:3000/v1/projects");

  it("is the configured one, whatever host the request arrived on", () => {
    vi.stubEnv("BETTER_AUTH_URL", "https://app.example.com/login");
    expect(publicAppOrigin(request)).toBe("https://app.example.com");
  });

  it.each(["", "not a url"])("is the request's own when %j is configured", (configured) => {
    vi.stubEnv("BETTER_AUTH_URL", configured);
    expect(publicAppOrigin(request)).toBe("http://10.0.0.4:3000");
  });
});
