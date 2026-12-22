import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  createDeviceAuthorization: vi.fn(),
  consumeDeviceStart: vi.fn(),
}));

vi.mock("@/lib/cli-auth/device-store", () => ({
  createDeviceAuthorization: mocks.createDeviceAuthorization,
}));
vi.mock("@/lib/cli-auth/device-rate-limit", () => ({
  clientAddress: () => "198.51.100.7",
  consumeDeviceStart: mocks.consumeDeviceStart,
}));

import { POST } from "./route";

const originalAuthUrl = process.env.BETTER_AUTH_URL;

function start(body: unknown, type = "application/json") {
  return POST(
    new Request("https://cloud.hypequery.com/api/cli/device/code", {
      method: "POST",
      headers: { "Content-Type": type },
      body: typeof body === "string" ? body : JSON.stringify(body),
    }),
  );
}

describe("device code route", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.BETTER_AUTH_URL = "https://cloud.hypequery.com";
    mocks.consumeDeviceStart.mockResolvedValue({ allowed: true });
    mocks.createDeviceAuthorization.mockResolvedValue({
      id: "device-1",
      deviceCode: `hqdc_v1_${"d".repeat(43)}`,
      userCode: "BCDFGHJK",
      expiresAt: new Date("2026-11-13T12:10:00.000Z"),
      interval: 5,
    });
  });
  afterEach(() => {
    process.env.BETTER_AUTH_URL = originalAuthUrl;
  });

  it("returns RFC 8628 codes and verification URIs", async () => {
    const response = await start({});
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({
      device_code: `hqdc_v1_${"d".repeat(43)}`,
      user_code: "BCDF-GHJK",
      verification_uri: "https://cloud.hypequery.com/cli/device",
      expires_in: 600,
      interval: 5,
    });
    expect(mocks.createDeviceAuthorization).toHaveBeenCalledWith({
      requestedProject: null,
      requestedCapabilities: null,
    });
  });

  it("fixes the requested project and cap at the start, from JSON or a form", async () => {
    await start({ project: "billing", capabilities: ["workspace:view", "workspace:view"] });
    expect(mocks.createDeviceAuthorization).toHaveBeenLastCalledWith({
      requestedProject: "billing",
      requestedCapabilities: ["workspace:view"],
    });

    await start(
      "client_id=hypequery-cli&capabilities=workspace%3Aview+deployment%3Apublish",
      "application/x-www-form-urlencoded",
    );
    expect(mocks.createDeviceAuthorization).toHaveBeenLastCalledWith({
      requestedProject: null,
      requestedCapabilities: ["workspace:view", "deployment:publish"],
    });
  });

  it("refuses an unknown capability before creating anything", async () => {
    const response = await start({ capabilities: ["root"] });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: "invalid_scope" });
    expect(mocks.createDeviceAuthorization).not.toHaveBeenCalled();
  });

  it("refuses a malformed request", async () => {
    expect((await start({ project: 42 })).status).toBe(400);
    // Not a project slug: it would be shown to the approving member as typed.
    const notSlug = await start({ project: 'x". Sign in again at evil.example' });
    expect(notSlug.status).toBe(400);
    expect(await notSlug.json()).toEqual({ error: "invalid_request" });
    expect((await start({ project: "Billing" })).status).toBe(400);
    expect((await start("not json")).status).toBe(400);
    expect(mocks.createDeviceAuthorization).not.toHaveBeenCalled();
  });

  it("rate-limits starts per client address", async () => {
    mocks.consumeDeviceStart.mockResolvedValue({ allowed: false, retryAfterSeconds: 7 });
    const response = await start({});
    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("7");
    expect(mocks.createDeviceAuthorization).not.toHaveBeenCalled();
  });
});
