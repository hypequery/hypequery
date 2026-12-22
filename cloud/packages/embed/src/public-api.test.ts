/// <reference types="vite/client" />
import { describe, expect, it } from "vitest";
import * as iframe from "./bridge/host";
import * as root from "./index";

const names = (value: object) => Object.keys(value).sort();

const raw = import.meta.glob<string>(
  ["../package.json", "./bridge/host.ts", "./bridge/messages.ts", "./embed-theme.ts", "./token.ts"],
  { query: "?raw", import: "default", eager: true },
);

const manifest = JSON.parse(raw["../package.json"]!) as {
  exports: Record<string, unknown>;
  peerDependenciesMeta?: Record<string, { optional?: boolean }>;
};

describe("public package API", () => {
  it("is the iframe: mountEmbed and the protocol versions", () => {
    expect(names(root)).toEqual(["BRIDGE_VERSION", "EMBED_PROTOCOL_VERSION", "mountEmbed"]);
    expect(root.EMBED_PROTOCOL_VERSION).toBe(2);
    expect(root.BRIDGE_VERSION).toBe(2);
  });

  it("gives the iframe entry the same surface as the root", () => {
    expect(names(iframe)).toEqual(names(root));
    expect(iframe.mountEmbed).toBe(root.mountEmbed);
  });

  it("publishes only the root and iframe entries; everything else is internal", () => {
    const entries = Object.keys(manifest.exports);
    expect(entries.filter((entry) => !entry.startsWith("./internal/"))).toEqual([".", "./iframe"]);
  });

  it("makes React an optional peer, so a plain page can install it for mountEmbed", () => {
    expect(manifest.peerDependenciesMeta).toEqual({
      react: { optional: true },
      "react-dom": { optional: true },
    });
  });

  it("keeps the iframe entry's modules free of React, at runtime and in types", () => {
    const sources = Object.entries(raw).filter(([file]) => file.endsWith(".ts"));
    expect(sources).toHaveLength(4);
    for (const [file, text] of sources) expect(text, file).not.toMatch(/from "react/);
  });
});
