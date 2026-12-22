import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// Server components render primitives too, so a module with React
// state, effects or event handlers must say "use client" or Next refuses to build.
// packages/embed/src/ui/client-directive.test.ts checks the shared chat UI.
const CLIENT_ONLY =
  /\buse(?:State|Effect|LayoutEffect|Ref|Memo|Callback|Context|EffectEvent|Reducer)\(|\bon[A-Z]\w*=\{/;

describe("UI primitives (components/ui)", () => {
  it('mark every module that needs the browser with "use client"', () => {
    const missing = readdirSync(__dirname)
      .filter((file) => file.endsWith(".tsx") && !file.includes(".test."))
      .filter((file) => {
        const source = readFileSync(`${__dirname}/${file}`, "utf8");
        return CLIENT_ONLY.test(source) && !/^\s*["']use client["']/.test(source);
      });
    expect(missing).toEqual([]);
  });
});
