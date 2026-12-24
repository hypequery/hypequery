import { afterEach, expect, it, vi } from "vitest";
import { projectsApi } from "./client";

afterEach(() => vi.unstubAllGlobals());

it("keeps a long name's slug within the 64 characters a project may have", async () => {
  const fetch = vi.fn(async (_url: string, _init?: RequestInit) => Response.json({}));
  vi.stubGlobal("fetch", fetch);
  await projectsApi.create("Quarterly revenue ".repeat(4) + "report");
  const { project } = JSON.parse(String(fetch.mock.calls[0]![1]!.body)) as {
    project: { name: string; slug: string };
  };
  expect(project.name).toHaveLength(78);
  expect(project.slug.length).toBeLessThanOrEqual(64);
  expect(project.slug).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
});
