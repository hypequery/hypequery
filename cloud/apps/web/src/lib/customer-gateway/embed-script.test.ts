import { createHash } from "node:crypto";
import { BRIDGE_VERSION } from "@hypequery/embed";
import { EMBED_SCRIPT } from "@hypequery/embed/internal/script";
import { describe, expect, it } from "vitest";
import { CUSTOMER_EMBED_SCRIPT_PATH } from "@/lib/endpoints/customer-paths";
import { EMBED_SCRIPT_ETAG, handleEmbedScriptRequest } from "./embed-script";

const url = `https://acme-analytics.hypequery.app${CUSTOMER_EMBED_SCRIPT_PATH}`;

describe("the <script> embed", () => {
  it("is versioned by the bridge protocol it speaks, outside the end-user API", () => {
    expect(CUSTOMER_EMBED_SCRIPT_PATH).toBe(`/sdk/v${BRIDGE_VERSION}/embed.js`);
    expect(CUSTOMER_EMBED_SCRIPT_PATH.startsWith("/embed")).toBe(false);
  });

  it("serves the script as JavaScript, cacheable for an hour and loadable from any page", async () => {
    const response = handleEmbedScriptRequest(new Request(url));
    expect(response.status).toBe(200);
    expect(await response.text()).toBe(EMBED_SCRIPT);
    expect(Object.fromEntries(response.headers)).toMatchObject({
      "content-type": "text/javascript; charset=utf-8",
      "cache-control": "public, max-age=3600, stale-while-revalidate=86400",
      etag: EMBED_SCRIPT_ETAG,
      "x-content-type-options": "nosniff",
      "access-control-allow-origin": "*",
      "cross-origin-resource-policy": "cross-origin",
    });
    expect(EMBED_SCRIPT).toContain("mountEmbed");
  });

  it("tags it with its own hash, which a page can pin with integrity", () => {
    const sha256 = createHash("sha256").update(EMBED_SCRIPT).digest("base64");
    expect(EMBED_SCRIPT_ETAG).toBe(`"sha256-${sha256}"`);
  });

  it("answers a matching If-None-Match with 304 and HEAD with no body", async () => {
    const unchanged = handleEmbedScriptRequest(
      new Request(url, { headers: { "if-none-match": `"other", W/${EMBED_SCRIPT_ETAG}` } }),
    );
    expect(unchanged.status).toBe(304);
    expect(await unchanged.text()).toBe("");
    const stale = handleEmbedScriptRequest(
      new Request(url, { headers: { "if-none-match": '"sha256-old"' } }),
    );
    expect(stale.status).toBe(200);
    const head = handleEmbedScriptRequest(new Request(url, { method: "HEAD" }));
    expect(head.status).toBe(200);
    expect(await head.text()).toBe("");
  });

  it("refuses other methods", () => {
    const response = handleEmbedScriptRequest(new Request(url, { method: "POST", body: "{}" }));
    expect(response.status).toBe(405);
    expect(response.headers.get("allow")).toBe("GET, HEAD");
  });
});
