// @vitest-environment jsdom
import { beforeAll, describe, expect, it } from "vitest";
import { bundleEmbedScript } from "../scripts/build-script.mjs";

/** The `<script>` build, run as a plain page would run it. */
describe("the <script> build of mountEmbed", () => {
  let code: string;
  beforeAll(async () => {
    code = await bundleEmbedScript();
  }, 60_000);

  it("is one small, self-contained script with no React", () => {
    expect(code).not.toMatch(/\bimport\b|\brequire\(|react/i);
    expect(code.length).toBeLessThan(10_000);
  });

  it("sets window.hypequery.mountEmbed, which mounts the hosted embed", () => {
    // A classic script's top-level `var` lands on window, as global eval's does.
    window.eval(code);
    const api = (window as unknown as { hypequery: Record<string, unknown> }).hypequery;
    expect(Object.keys(api).sort()).toEqual([
      "BRIDGE_VERSION",
      "EMBED_PROTOCOL_VERSION",
      "mountEmbed",
    ]);

    const container = document.createElement("div");
    document.body.appendChild(container);
    const embed = (api.mountEmbed as (options: unknown) => { destroy(): void })({
      container,
      url: "https://app.hypequery.com/embed/acme-analytics",
      getToken: async () => ({ token: "t", expiresAt: "2026-12-02T00:00:00Z" }),
    });
    const iframe = container.querySelector("iframe");
    expect(iframe?.src).toBe("https://app.hypequery.com/embed/acme-analytics");
    embed.destroy();
    expect(container.querySelector("iframe")).toBeNull();
  });
});
