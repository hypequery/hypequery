import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { FORBIDDEN_MARKERS, FORBIDDEN_TRACED_PACKAGES, scanWebBuild } from "./check-web-bundle.mjs";

const repoRoot = fileURLToPath(new URL("../../../", import.meta.url));
const fromExecutor = createRequire(path.join(repoRoot, "apps/executor/package.json"));
const queryBuilderEntry = fromExecutor.resolve("@hypequery/clickhouse");
const clientEntry = createRequire(queryBuilderEntry).resolve("@clickhouse/client");
const datasetsEntry = fromExecutor.resolve("@hypequery/datasets");

/** Where each forbidden surface actually lives, resolved the way the executor resolves it. */
const SURFACE_SOURCES: Record<string, string> = {
  "ClickHouse client": path.dirname(clientEntry),
  "query builder or planner": path.dirname(queryBuilderEntry),
  "portable semantic executor": path.dirname(datasetsEntry),
  "executor service": path.join(repoRoot, "apps/executor/src"),
};

async function concatenated(dir: string) {
  const entries = await readdir(dir, { withFileTypes: true, recursive: true });
  const sources = await Promise.all(
    entries
      .filter((entry) => entry.isFile() && /\.(c|m)?[jt]s$/.test(entry.name))
      .filter((entry) => !entry.name.endsWith(".test.ts"))
      .map((entry) => readFile(path.join(entry.parentPath, entry.name), "utf8")),
  );
  return sources.join("\n");
}

const temporary: string[] = [];

/** A minimal but non-vacuous build tree: enough files to clear the scan floors. */
async function fakeBuild(extra: Record<string, string> = {}) {
  const root = await mkdtemp(path.join(tmpdir(), "web-bundle-"));
  temporary.push(root);
  const files: Record<string, string> = {};
  for (let index = 0; index < 12; index++) {
    files[`server/chunks/${index}.js`] = `export const chunk${index} = "ok";`;
    files[`static/chunks/${index}.js`] = `self.chunk${index} = 1;`;
  }
  for (let index = 0; index < 6; index++) {
    files[`server/app/route${index}/route.js.nft.json`] = JSON.stringify({
      version: 1,
      files: ["../../../../node_modules/next/dist/server/next.js"],
    });
  }
  for (const [file, contents] of Object.entries({ ...files, ...extra })) {
    await mkdir(path.dirname(path.join(root, file)), { recursive: true });
    await writeFile(path.join(root, file), contents);
  }
  return root;
}

afterEach(async () => {
  await Promise.all(temporary.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("web bundle launch gate", () => {
  it.each(FORBIDDEN_MARKERS)(
    "$marker still identifies the $surface it stands for",
    async ({ surface, marker }) => {
      // If an upgrade renames or drops a marker, this fails before the gate
      // quietly stops detecting anything.
      expect(await concatenated(SURFACE_SOURCES[surface]!)).toContain(marker);
    },
  );

  it("names every surface it guards", () => {
    const surfaces = new Set(FORBIDDEN_MARKERS.map((entry) => entry.surface));
    expect([...surfaces].sort()).toEqual(Object.keys(SURFACE_SOURCES).sort());
    for (const { surface } of FORBIDDEN_TRACED_PACKAGES) expect(surfaces).toContain(surface);
  });

  it("passes a build that contains none of them", async () => {
    const result = await scanWebBuild(await fakeBuild());
    expect(result).toMatchObject({ passed: true, findings: [], problems: [] });
  });

  it("finds the real ClickHouse client bundled into a browser chunk", async () => {
    // A bundler inlines the whole package, not just its re-exporting entry.
    const client = await concatenated(path.dirname(clientEntry));
    const build = await fakeBuild({ "static/chunks/app/page.js": client });

    const result = await scanWebBuild(build);

    expect(result.passed).toBe(false);
    expect(result.findings).toContainEqual(
      expect.objectContaining({
        file: path.join("static", "chunks", "app", "page.js"),
        surface: "ClickHouse client",
      }),
    );
  });

  it("finds the portable executor bundled into a server chunk", async () => {
    const executor = await concatenated(path.dirname(datasetsEntry));
    const build = await fakeBuild({ "server/app/api/query/route.js": executor });

    const result = await scanWebBuild(build);

    expect(result.findings.map((finding) => finding.surface)).toContain(
      "portable semantic executor",
    );
  });

  it("finds a server function that traces a ClickHouse package", async () => {
    const build = await fakeBuild({
      "server/app/api/query/route.js.nft.json": JSON.stringify({
        version: 1,
        files: [
          "../../../../node_modules/.pnpm/@clickhouse+client@1.23.1/node_modules/@clickhouse/client/dist/index.js",
        ],
      }),
    });

    const result = await scanWebBuild(build);

    expect(result.passed).toBe(false);
    expect(result.findings).toContainEqual(
      expect.objectContaining({
        surface: "ClickHouse client",
        evidence: expect.stringContaining("traces"),
      }),
    );
  });

  it("doesn't mistake a package whose store folder names ClickHouse as a peer", async () => {
    const build = await fakeBuild({
      "server/app/api/query/route.js.nft.json": JSON.stringify({
        version: 1,
        files: [
          "../../../../node_modules/.pnpm/@hypequery+datasets@0.27.0_@hypequery+clickhouse@2.13.0/node_modules/@hypequery/datasets/dist/agent-catalog.js",
        ],
      }),
    });
    const traced = (await scanWebBuild(build)).findings.filter((finding) =>
      finding.evidence.startsWith("traces"),
    );
    expect(traced).toEqual([]);
    const builder = await fakeBuild({
      "server/app/api/query/route.js.nft.json": JSON.stringify({
        version: 1,
        files: [
          "../../../../node_modules/.pnpm/@hypequery+clickhouse@2.13.0_@hypequery+datasets@0.27.0/node_modules/@hypequery/clickhouse/dist/index.js",
        ],
      }),
    });
    expect((await scanWebBuild(builder)).findings).toContainEqual(
      expect.objectContaining({ surface: "query builder or planner" }),
    );
  });

  it("refuses to pass an empty or missing build", async () => {
    const empty = await mkdtemp(path.join(tmpdir(), "web-bundle-empty-"));
    temporary.push(empty);

    const result = await scanWebBuild(empty);

    expect(result.passed).toBe(false);
    expect(result.problems).toEqual([
      "too few server files scanned",
      "too few browser files scanned",
      "too few server traces scanned",
    ]);
  });
});
