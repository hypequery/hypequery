import type { VerifiedStoredDeploymentBundle } from "@/lib/control-plane/postgres";
import { prepareProtocolDeploymentBundleManifest } from "@hypequery/protocol";
import { describe, expect, it } from "vitest";

import { sourceSnapshotFromBundle } from "./source";

function bundleWithSource(): VerifiedStoredDeploymentBundle {
  const api = Buffer.from("export { orders } from './orders.js';\n");
  const orders = Buffer.from("export const orders = defineDataset({});\n");
  return {
    identity: "1".repeat(64),
    manifest: {
      kind: "hypequery-deployment-bundle",
      version: 1,
      deployment: {
        path: "deployment.json",
        identity: "2".repeat(64),
        sha256: "3".repeat(64),
        byteLength: 1,
      },
      artifacts: [],
      source: {
        root: "source",
        entrypoint: "analytics/api.ts",
        revision: {
          kind: "git",
          commit: "4".repeat(40),
          dirty: true,
          branch: "feature/customer-retention",
        },
        files: [
          {
            path: "analytics/api.ts",
            sha256: "5".repeat(64),
            byteLength: api.byteLength,
          },
          {
            path: "analytics/orders.ts",
            sha256: "6".repeat(64),
            byteLength: orders.byteLength,
          },
        ],
      },
    },
    contract: {
      kind: "hypequery-deployment",
      version: 2,
      datasets: [],
    },
    files: [
      {
        path: "source/analytics/api.ts",
        sha256: "5".repeat(64),
        byteLength: api.byteLength,
        contentsBase64: api.toString("base64"),
      },
      {
        path: "source/analytics/orders.ts",
        sha256: "6".repeat(64),
        byteLength: orders.byteLength,
        contentsBase64: orders.toString("base64"),
      },
    ],
  };
}

describe("deployment source snapshots", () => {
  it("accepts CLI bundles containing Git branch provenance", () => {
    expect(() =>
      prepareProtocolDeploymentBundleManifest(bundleWithSource().manifest),
    ).not.toThrow();
  });

  it("projects verified multi-file bundle bytes into an immutable source workspace", () => {
    const snapshot = sourceSnapshotFromBundle(bundleWithSource());

    expect(snapshot).toMatchObject({
      entrypoint: "analytics/api.ts",
      revision: {
        commit: "4".repeat(40),
        dirty: true,
        branch: "feature/customer-retention",
      },
      files: [
        {
          path: "analytics/api.ts",
          contents: "export { orders } from './orders.js';\n",
        },
        {
          path: "analytics/orders.ts",
          contents: "export const orders = defineDataset({});\n",
        },
      ],
    });
    expect(Object.isFrozen(snapshot)).toBe(true);
    expect(Object.isFrozen(snapshot?.files)).toBe(true);
  });

  it("does not pretend old bundles have original source", () => {
    const bundle = bundleWithSource();
    expect(
      sourceSnapshotFromBundle({
        ...bundle,
        manifest: { ...bundle.manifest, source: undefined },
      }),
    ).toBeNull();
  });

  it("keeps non-UTF-8 files in the workspace without rendering replacement text", () => {
    const bundle = bundleWithSource();
    const binary = Buffer.from([0xff, 0xfe]);
    expect(
      sourceSnapshotFromBundle({
        ...bundle,
        manifest: {
          ...bundle.manifest,
          source: {
            ...bundle.manifest.source!,
            files: [
              {
                path: "analytics/logo.bin",
                sha256: "7".repeat(64),
                byteLength: binary.byteLength,
              },
            ],
            entrypoint: "analytics/logo.bin",
          },
        },
        files: [
          {
            path: "source/analytics/logo.bin",
            sha256: "7".repeat(64),
            byteLength: binary.byteLength,
            contentsBase64: binary.toString("base64"),
          },
        ],
      })?.files[0]?.contents,
    ).toBeNull();
  });
});
