import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

// Exercise the actual patched dependency used by Next's ESLint plugin.
const rootRequire = createRequire(new URL("../../../package.json", import.meta.url));
const nextRequire = createRequire(rootRequire.resolve("@next/eslint-plugin-next"));
const globRequire = createRequire(nextRequire.resolve("fast-glob"));
const micromatchRequire = createRequire(globRequire.resolve("micromatch"));
const braces = micromatchRequire("braces");

describe("braces security patch (GHSA-vfj7-8cjw-p6xm)", () => {
  it.each(["compile", "expand", "stringify", "parse"])(
    "rejects excessive nesting before %s can exhaust the call stack",
    (method) => {
      for (const [open, close] of [
        ["{", "}"],
        ["(", ")"],
      ] as const) {
        const input = open.repeat(4_000) + "a,b" + close.repeat(4_000);
        expect(() => braces[method](input)).toThrow(
          new SyntaxError("Brace pattern exceeds maximum nesting depth (128)"),
        );
      }
    },
  );

  it("preserves ordinary expansions and escaped or quoted literal braces", () => {
    expect(braces.expand("src/{app,lib}/**/*.{ts,tsx}")).toEqual([
      "src/app/**/*.ts",
      "src/app/**/*.tsx",
      "src/lib/**/*.ts",
      "src/lib/**/*.tsx",
    ]);
    expect(braces.compile("src/{app,lib}/**/*.{ts,tsx}")).toBe("src/(app|lib)/**/*.(ts|tsx)");
    expect(braces.expand('"' + "{".repeat(1000) + '"')).toEqual(["{".repeat(1000)]);
    expect(braces.expand("\\{".repeat(1000))).toEqual(["{".repeat(1000)]);
  });
});
