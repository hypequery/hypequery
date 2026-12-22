import { describe, expect, it } from "vitest";
import { parseEmbedSigningKeys } from "./embed-signing-keys";

const KEY = Buffer.alloc(32, 7).toString("base64");

function parse(environment: Record<string, string>) {
  const errors: string[] = [];
  return { keys: parseEmbedSigningKeys(environment, errors), errors };
}

describe("embed signing keys", () => {
  it("is optional: without either variable embedding is simply off", () => {
    expect(parse({})).toEqual({ keys: null, errors: [] });
  });

  it("reads every key and the one that signs", () => {
    const { keys, errors } = parse({
      EMBED_TOKEN_SIGNING_KEYS: JSON.stringify({ "2026-10": KEY, "2026-11": KEY }),
      EMBED_TOKEN_CURRENT_KEY_ID: "2026-11",
    });
    expect(errors).toEqual([]);
    expect(keys?.currentKeyId).toBe("2026-11");
    expect([...(keys?.keys.keys() ?? [])]).toEqual(["2026-10", "2026-11"]);
  });

  it.each([
    [{ EMBED_TOKEN_SIGNING_KEYS: JSON.stringify({ a: KEY }) }, "configured together"],
    [{ EMBED_TOKEN_SIGNING_KEYS: "{", EMBED_TOKEN_CURRENT_KEY_ID: "a" }, "valid JSON"],
    [
      {
        EMBED_TOKEN_SIGNING_KEYS: JSON.stringify({ a: Buffer.alloc(16).toString("base64") }),
        EMBED_TOKEN_CURRENT_KEY_ID: "a",
      },
      "32-byte",
    ],
    [
      { EMBED_TOKEN_SIGNING_KEYS: JSON.stringify({ a: KEY }), EMBED_TOKEN_CURRENT_KEY_ID: "b" },
      "must name a key",
    ],
  ])("rejects a broken configuration", (environment, message) => {
    const { keys, errors } = parse(environment as Record<string, string>);
    expect(keys).toBeNull();
    expect(errors.join("\n")).toContain(message);
  });
});
