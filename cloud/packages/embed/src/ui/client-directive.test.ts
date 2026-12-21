/// <reference types="vite/client" />
import { describe, expect, it } from "vitest";

// Server components render shared UI too (e.g. Markdown), so a module with React
// state, effects or event handlers must say "use client" or Next refuses to build.
// apps/web/src/components/ui/client-directive.test.ts checks the app's primitives.
const CLIENT_ONLY =
  /\buse(?:State|Effect|LayoutEffect|Ref|Memo|Callback|Context|EffectEvent|Reducer)\(|\bon[A-Z]\w*=\{/;
const modules = import.meta.glob<string>(["./*.tsx", "!./*.test.tsx"], {
  query: "?raw",
  import: "default",
  eager: true,
});

describe("shared UI modules (packages/embed/src/ui)", () => {
  it('mark every module that needs the browser with "use client"', () => {
    expect(Object.keys(modules).length).toBeGreaterThan(5);
    const missing = Object.entries(modules)
      .filter(([, source]) => CLIENT_ONLY.test(source) && !/^\s*["']use client["']/.test(source))
      .map(([file]) => file);
    expect(missing).toEqual([]);
  });
});
