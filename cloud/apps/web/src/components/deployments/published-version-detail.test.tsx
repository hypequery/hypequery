// @vitest-environment jsdom
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { PublishedVersionDetail } from "./published-version-detail";
import type { listPublishedVersions } from "@/lib/deployments/versions";
import {
  CONTRACT_V2_FIXTURE,
  CONTRACT_V3_FIXTURE,
} from "@/lib/datasets/contract-versions.fixtures";

type History = Awaited<ReturnType<typeof listPublishedVersions>>;
const mocks = vi.hoisted(() => ({ refresh: vi.fn(), fetch: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: mocks.refresh }) }));
function version(number: number): History["versions"][number] {
  return {
    projectId: "project",
    number,
    label: `v${number}`,
    releaseIdentity: String(number).repeat(64),
    firstActivationRevision: `revision-${number}`,
    publishedAt: "2026-10-17T10:00:00Z",
    publishedByUserId: "user",
    publishedByCredentialId: null,
    source: "chat",
    draftId: `draft-${number}`,
    draftName: `Draft ${number}`,
    baseRevision: null,
    createdByUserId: "user",
    createdByCredentialId: null,
  };
}
const history: History = {
  versions: [version(2), version(1)],
  currentVersion: "v2",
  currentRevision: "a".repeat(64),
  nextBefore: null,
};
function snapshot(number: number) {
  return {
    version: version(number),
    contract: {
      kind: "hypequery-deployment",
      version: 2,
      datasets: [
        {
          name: "orders",
          source: "orders",
          tenant: { kind: "not-required" },
          dimensions: [],
          measures: [
            {
              name: "revenue",
              aggregation: number === 1 ? "sum" : "avg",
              field: "amount",
              filters: [],
            },
          ],
          filters: [],
          relationships: [],
        },
      ],
    },
  };
}
function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}
beforeAll(() => {
  HTMLElement.prototype.hasPointerCapture = () => false;
  HTMLElement.prototype.setPointerCapture = () => {};
  HTMLElement.prototype.releasePointerCapture = () => {};
  HTMLElement.prototype.scrollIntoView = () => {};
});
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("fetch", mocks.fetch);
  mocks.fetch.mockImplementation(async (url: string) => json(snapshot(url.endsWith("v1") ? 1 : 2)));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
const openOldVersion = async () => {
  const user = userEvent.setup();
  await screen.findByRole("region", { name: "Version changes" });
  return user;
};

const detailProps = {
  version: version(1),
  versions: history.versions,
  currentVersion: history.currentVersion,
};

describe("published version detail", () => {
  it("links back to Releases filtered to Published versions", async () => {
    render(<PublishedVersionDetail {...detailProps} />);
    expect(screen.getByRole("navigation", { name: "Breadcrumb" })).toBeTruthy();
    expect(
      within(screen.getByRole("navigation", { name: "Breadcrumb" }))
        .getByRole("link", { name: "Releases" })
        .getAttribute("href"),
    ).toBe("/deployments?view=versions");
    await openOldVersion();
  });
  it("names releases by short hash and compares immutable property values against Live", async () => {
    render(<PublishedVersionDetail {...detailProps} />);
    await openOldVersion();
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("11111111");
    expect(screen.getByText(/^Published 17 Oct 2026/)).toBeTruthy();
    expect(screen.getByText("22222222 → 11111111: 0 added, 1 modified, 0 removed")).toBeTruthy();
    // No numbered version labels anywhere on the page (decision 0014, amended 2026-11-20).
    expect(screen.queryByText(/\bv\d+\b/)).toBeNull();
    expect(screen.getByRole("link", { name: "Open in Data Model" }).getAttribute("href")).toBe(
      `/datasets?deployment=${version(1).releaseIdentity}`,
    );
    // In the comparison; the contract JSON below shows the same values.
    const comparison = within(screen.getByRole("table"));
    expect(comparison.getByText('"avg"')).toBeTruthy();
    expect(comparison.getByText('"sum"')).toBeTruthy();
    expect(mocks.fetch.mock.calls.every(([, options]) => options.cache === "no-store")).toBe(true);
  });
  it("leaves making a version live to Releases", async () => {
    render(<PublishedVersionDetail {...detailProps} />);
    await openOldVersion();
    expect(screen.queryByRole("button", { name: /Roll back/ })).toBeNull();
    const links = screen.getAllByRole("link", { name: "Releases" });
    expect(links.map((link) => link.getAttribute("href"))).toContain("/deployments");
    expect(mocks.fetch.mock.calls.some(([, options]) => options.method === "POST")).toBe(false);
  });
  it("retries a snapshot that failed to load", async () => {
    mocks.fetch.mockResolvedValueOnce(json({ error: "Version unavailable." }, 503));
    render(<PublishedVersionDetail {...detailProps} />);
    const user = userEvent.setup();
    await screen.findByRole("alert");
    await user.click(screen.getByRole("button", { name: "Try again" }));
    await screen.findByRole("region", { name: "Version changes" });
  });
  it("aborts an old snapshot request when switching versions", async () => {
    let oldSignal: AbortSignal | undefined;
    mocks.fetch.mockImplementationOnce((_url, options) => {
      oldSignal = options.signal;
      return new Promise(() => {});
    });
    const { unmount } = render(<PublishedVersionDetail {...detailProps} />);
    await screen.findByRole("status");
    unmount();
    expect(oldSignal?.aborted).toBe(true);
    render(<PublishedVersionDetail {...detailProps} version={version(2)} />);
    await waitFor(() =>
      expect(screen.getByRole("region", { name: "Version datasets" })).toBeTruthy(),
    );
  });
  it.each([
    [
      CONTRACT_V2_FIXTURE,
      "Version 2",
      "6 dimensions · 2 measures · 2 filters · 0 relationships",
      "Time: createdAt · Event dataset: customerId / status",
    ],
    [
      CONTRACT_V3_FIXTURE,
      "Version 3",
      "6 dimensions · 8 measures · 2 filters · 0 relationships · 1 segment · 5 time measures · " +
        "2 approximate",
      "Time: createdAt (also shippedAt) · Event dataset: customerId / status",
    ],
  ])("summarises each dataset's contract features (%#)", async (contract, label, line, time) => {
    mocks.fetch.mockImplementation(async () => json({ version: version(2), contract }));
    render(<PublishedVersionDetail {...detailProps} version={version(2)} />);
    const datasets = await screen.findByRole("region", { name: "Version datasets" });
    expect(within(datasets).getByText(line)).toBeTruthy();
    expect(within(datasets).getByText(time)).toBeTruthy();
    expect(screen.getByText(label)).toBeTruthy();
  });
});
