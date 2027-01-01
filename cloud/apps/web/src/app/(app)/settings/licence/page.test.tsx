import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ context: vi.fn() }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("not found");
  },
  redirect: (url: string) => {
    throw new Error(`redirect ${url}`);
  },
}));
vi.mock("@/lib/organizations/request-context", () => ({ getOrganizationContext: mocks.context }));
vi.mock("@/lib/entitlements/license-public-keys", async () => ({
  LICENSE_PUBLIC_KEYS: [(await import("@/lib/entitlements/license.fixtures")).TEST_PUBLIC_KEY],
}));

import { signLicense } from "@/lib/entitlements/license.fixtures";
import LicensePage from "./page";

const render = async () => renderToStaticMarkup(await LicensePage());

beforeEach(() => {
  vi.stubEnv("HYPEQUERY_CLOUD_REGION", "");
  mocks.context.mockResolvedValue({ membership: { role: "admin" } });
});
afterEach(() => vi.unstubAllEnvs());

it("shows an Admin the licence, without the key or the customer's name", async () => {
  const key = signLicense();
  vi.stubEnv("HYPEQUERY_EE_LICENSE_KEY", key);
  const html = await render();
  expect(html).toContain("lic_test");
  expect(html).not.toContain("Acme");
  expect(html).not.toContain(key);
});

it("tells other members to ask an Admin", async () => {
  mocks.context.mockResolvedValue({ membership: { role: "member" } });
  expect(await render()).toContain("Ask an organisation owner or admin");
});

it("does not exist in our hosted deployment", async () => {
  vi.stubEnv("HYPEQUERY_CLOUD_REGION", "eu");
  await expect(render()).rejects.toThrow("not found");
});

it("sends a signed-out visitor to sign in", async () => {
  mocks.context.mockResolvedValue(null);
  await expect(render()).rejects.toThrow("redirect /login");
});
