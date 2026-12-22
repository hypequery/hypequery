import { describe, expect, it } from "vitest";
import { parseCspReports } from "./csp-report";

describe("CSP reports", () => {
  it("reads the Reporting API format without query strings or fragments", () => {
    const violations = parseCspReports(
      JSON.stringify([
        {
          type: "csp-violation",
          url: "https://cloud.hypequery.com/login?callbackUrl=/keys",
          body: {
            documentURL: "https://cloud.hypequery.com/login?token=secret#frag",
            effectiveDirective: "script-src-elem",
            blockedURL: "https://evil.example.com/x.js?session=secret",
            sourceFile: "https://cloud.hypequery.com/_next/app.js?v=1",
            lineNumber: 12,
            disposition: "report",
          },
        },
        { type: "deprecation", body: {} },
      ]),
    );
    expect(violations).toEqual([
      {
        directive: "script-src-elem",
        blocked: "https://evil.example.com",
        documentPath: "/login",
        source: "https://cloud.hypequery.com/_next/app.js",
        line: 12,
        disposition: "report",
      },
    ]);
    expect(JSON.stringify(violations)).not.toContain("secret");
  });

  it("reads the older csp-report format, with keywords for inline and eval", () => {
    expect(
      parseCspReports(
        JSON.stringify({
          "csp-report": {
            "document-uri": "https://cloud.hypequery.com/datasets",
            "violated-directive": "script-src",
            "blocked-uri": "inline",
            disposition: "enforce",
          },
        }),
      ),
    ).toEqual([
      {
        directive: "script-src",
        blocked: "inline",
        documentPath: "/datasets",
        disposition: "enforce",
      },
    ]);
  });

  it("gives nothing for malformed input and caps a batch", () => {
    expect(parseCspReports("not json")).toEqual([]);
    expect(parseCspReports(JSON.stringify({ "csp-report": null }))).toEqual([]);
    expect(
      parseCspReports(
        JSON.stringify([{ type: "csp-violation", body: { effectiveDirective: "img-src" } }]),
      ),
    ).toEqual([]);
    const many = Array.from({ length: 50 }, () => ({
      type: "csp-violation",
      body: {
        documentURL: "https://cloud.hypequery.com/",
        effectiveDirective: "img-src",
        blockedURL: "data:image/png;base64,AAAA",
      },
    }));
    const parsed = parseCspReports(JSON.stringify(many));
    expect(parsed).toHaveLength(10);
    expect(parsed[0]!.blocked).toBe("data:");
  });

  it("keeps keywords only for what was blocked, and only known ones", () => {
    const parse = (fields: Record<string, unknown>) =>
      parseCspReports(
        JSON.stringify({
          "csp-report": {
            "document-uri": "https://cloud.hypequery.com/keys",
            "violated-directive": "script-src",
            ...fields,
          },
        }),
      );
    expect(parse({ "blocked-uri": "eval" })[0]!.blocked).toBe("eval");
    expect(parse({ "blocked-uri": "eyJhbGciOi-secretlookingtoken" })[0]!.blocked).toBe("unknown");
    expect(parse({ "document-uri": "eyJhbGciOi-secretlookingtoken" })).toEqual([]);
    expect(parse({ "violated-directive": "script-src\nFAKE log line" })).toEqual([]);
    expect(parse({ "blocked-uri": "https://user:pw@cdn.example.com/a.js" })[0]!.blocked).toBe(
      "https://cdn.example.com",
    );
  });

  it("reports other schemes as just the scheme", () => {
    const [extension] = parseCspReports(
      JSON.stringify([
        {
          type: "csp-violation",
          body: {
            documentURL: "about:srcdoc",
            effectiveDirective: "script-src-elem",
            blockedURL: "chrome-extension://abcdef/inject.js",
            sourceFile: "chrome-extension://abcdef/content.js",
          },
        },
      ]),
    );
    expect(extension).toMatchObject({
      documentPath: "about:",
      blocked: "chrome-extension:",
      source: "chrome-extension:",
    });
  });

  it("skips a malformed entry without losing the rest of the batch", () => {
    const valid = {
      type: "csp-violation",
      body: { documentURL: "https://cloud.hypequery.com/", effectiveDirective: "img-src" },
    };
    expect(
      parseCspReports(JSON.stringify([{ type: "csp-violation", body: null }, null, valid])),
    ).toHaveLength(1);
  });
});
