import { describe, expect, it, vi } from "vitest";

import {
  availableUpdate,
  checkForUpdate,
  RELEASE_TAGS_URL,
  updateCheckEnabled,
  updateCheckNotice,
  updateCheckSettingProblems,
  type UpdateStore,
} from "./update-check";

const production = { NODE_ENV: "production", HYPEQUERY_VERSION: "1.2.0" };

function memoryStore(initial: string | null = null) {
  let value = initial;
  const write = vi.fn(async (version: string) => {
    value = version;
  });
  return { read: async () => value, write } satisfies UpdateStore;
}

const tags = (...versions: string[]) =>
  vi.fn(async () => Response.json(versions.map((version) => ({ ref: `refs/tags/${version}` }))));

describe("the update check's settings", () => {
  it("is on for a production self-hosted instance unless it is turned off", () => {
    expect(updateCheckEnabled(production)).toBe(true);
    expect(updateCheckEnabled({ ...production, UPDATE_CHECK_ENABLED: "false" })).toBe(false);
    expect(updateCheckEnabled({ ...production, HYPEQUERY_CLOUD_REGION: "eu" })).toBe(false);
    expect(updateCheckEnabled({ NODE_ENV: "development" })).toBe(false);
  });

  it("says at start-up where it reads from, and refuses a switch it can't read", () => {
    expect(updateCheckNotice(production)).toContain("https://api.github.com once a day");
    expect(updateCheckNotice({ ...production, UPDATE_CHECK_ENABLED: "false" })).toBe(
      "Update check is off.",
    );
    expect(updateCheckSettingProblems({ UPDATE_CHECK_ENABLED: "no" })).toEqual([
      'UPDATE_CHECK_ENABLED must be "true" or "false".',
    ]);
    expect(updateCheckSettingProblems({})).toEqual([]);
  });
});

describe("checking for an update", () => {
  it("keeps the newest app release, and says nothing about the instance", async () => {
    const store = memoryStore();
    const fetch = tags("app-v1.1.0", "app-v1.10.0", "app-v1.9.0", "clickhouse@9.0.0");
    await checkForUpdate(production, { store, fetch });
    expect(store.write).toHaveBeenCalledExactlyOnceWith("1.10.0");
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(RELEASE_TAGS_URL);
    expect(JSON.stringify(init.headers)).not.toContain("1.2.0");
    expect(init).toMatchObject({ redirect: "error" });
    expect(init.body).toBeUndefined();
  });

  it("keeps the last answer when GitHub can't be reached or answers oddly", async () => {
    const store = memoryStore("1.3.0");
    for (const fetch of [
      vi.fn(async () => {
        throw new TypeError("fetch failed");
      }),
      vi.fn(async () => new Response("rate limited", { status: 403 })),
      vi.fn(async () => new Response("<html>")),
      vi.fn(async () => Response.json({ message: "moved" })),
      vi.fn(async () => Response.json([null, {}, { ref: 1 }])),
    ]) {
      await checkForUpdate(production, { store, fetch });
    }
    expect(store.write).not.toHaveBeenCalled();
    expect(await store.read()).toBe("1.3.0");
  });

  it("stops offering a release that was withdrawn", async () => {
    // The second is GitHub's answer when no app tag is left.
    for (const fetch of [tags("app-v1.1.0", "app-v1.2.0"), tags()]) {
      const store = memoryStore("1.3.0");
      await checkForUpdate(production, { store, fetch });
      await expect(availableUpdate(production, store)).resolves.toBeNull();
    }
  });

  it("sends nothing when it is off", async () => {
    const fetch = tags("app-v2.0.0");
    const off = { ...production, UPDATE_CHECK_ENABLED: "false" };
    await checkForUpdate(off, { store: memoryStore(), fetch });
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe("the update to show", () => {
  it("names the release and links to its notes", async () => {
    await expect(availableUpdate(production, memoryStore("1.3.0"))).resolves.toEqual({
      version: "1.3.0",
      notesUrl: "https://github.com/hypequery/hypequery/releases/tag/app-v1.3.0",
    });
  });

  it("goes away once the instance is upgraded, and when the check is turned off", async () => {
    const store = memoryStore("1.3.0");
    const upgraded = { ...production, HYPEQUERY_VERSION: "1.3.0" };
    await expect(availableUpdate(upgraded, store)).resolves.toBeNull();
    const off = { ...production, UPDATE_CHECK_ENABLED: "false" };
    await expect(availableUpdate(off, store)).resolves.toBeNull();
    await expect(availableUpdate(production, memoryStore())).resolves.toBeNull();
  });
});
