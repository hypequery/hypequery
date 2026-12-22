import { describe, expect, it } from "vitest";

import {
  appMcpOrigin,
  appMcpOriginProblem,
  connectorOrigins,
  connectorResource,
  connectorResourceFor,
  connectorResources,
  isAppMcpHost,
} from "./app-origin";

const ISSUER = "https://cloud.hypequery.com";
const APP = "https://mcp.hypequery.com";

function at(url: string, host?: string) {
  return new Request(url, host ? { headers: { host } } : {});
}

describe("the app's MCP origin", () => {
  it("accepts only a bare https origin, or http on a loopback host", () => {
    expect(appMcpOrigin(undefined)).toBeUndefined();
    expect(appMcpOrigin("  ")).toBeUndefined();
    expect(appMcpOrigin("https://mcp.hypequery.com")).toBe(APP);
    expect(appMcpOrigin("https://mcp.hypequery.com/")).toBe(APP);
    expect(appMcpOrigin("http://mcp.localhost:3000")).toBe("http://mcp.localhost:3000");
    expect(appMcpOrigin("http://mcp.hypequery.com")).toBeUndefined();
    expect(appMcpOrigin("https://mcp.hypequery.com/mcp")).toBeUndefined();
    expect(appMcpOrigin("https://mcp.hypequery.com?x=1")).toBeUndefined();
    expect(appMcpOrigin("https://user:pw@mcp.hypequery.com")).toBeUndefined();
    expect(appMcpOrigin("not a url")).toBeUndefined();
    expect(appMcpOriginProblem("https://mcp.hypequery.com/mcp")).toContain("bare https origin");
    expect(appMcpOriginProblem(undefined)).toBeUndefined();
    expect(appMcpOriginProblem(APP)).toBeUndefined();
  });

  it("refuses the app origin: the app origin is a host of its own", () => {
    expect(appMcpOriginProblem(APP, ISSUER)).toBeUndefined();
    expect(appMcpOriginProblem(ISSUER, ISSUER)).toContain("different origin from BETTER_AUTH_URL");
    // The same origin however it is written.
    expect(appMcpOriginProblem("https://CLOUD.hypequery.com:443/", `${ISSUER}/`)).toContain(
      "different origin from BETTER_AUTH_URL",
    );
    expect(appMcpOriginProblem(APP, "not a url")).toBeUndefined();
  });

  it("is today's single app origin when unset", () => {
    expect(connectorOrigins(ISSUER, undefined)).toEqual([ISSUER]);
    expect(connectorResource(ISSUER, undefined)).toBe(`${ISSUER}/mcp`);
    expect(connectorResources(ISSUER, undefined)).toEqual([`${ISSUER}/mcp`]);
    expect(connectorResourceFor(at(`${APP}/mcp`, "mcp.hypequery.com"), ISSUER, undefined)).toBe(
      `${ISSUER}/mcp`,
    );
  });

  it("makes the app origin canonical when set, and keeps the app origin's /mcp", () => {
    expect(connectorResource(ISSUER, APP)).toBe(`${APP}/mcp`);
    expect(connectorResources(ISSUER, APP)).toEqual([`${APP}/mcp`, `${ISSUER}/mcp`]);
    expect(connectorOrigins(ISSUER, ISSUER)).toEqual([ISSUER]);
  });

  it("chooses between the two by Host, and never takes another origin from it", () => {
    expect(connectorResourceFor(at(`${APP}/mcp`, "MCP.hypequery.com."), ISSUER, APP)).toBe(
      `${APP}/mcp`,
    );
    expect(connectorResourceFor(at(`${APP}/mcp`), ISSUER, APP)).toBe(`${APP}/mcp`);
    expect(connectorResourceFor(at(`${ISSUER}/mcp`), ISSUER, APP)).toBe(`${ISSUER}/mcp`);
    expect(connectorResourceFor(at(`${ISSUER}/mcp`, "evil.example"), ISSUER, APP)).toBe(
      `${ISSUER}/mcp`,
    );
    // The default port, written out, is the same host: it never reads as the app's.
    expect(isAppMcpHost("mcp.hypequery.com:443", APP)).toBe(true);
    expect(isAppMcpHost("MCP.hypequery.com.:443", APP)).toBe(true);
    expect(isAppMcpHost("mcp.hypequery.com:8443", APP)).toBe(false);
    expect(isAppMcpHost("mcp.hypequery.com:80", APP)).toBe(false);
    expect(isAppMcpHost("xmcp.hypequery.com", APP)).toBe(false);
    expect(isAppMcpHost("mcp.hypequery.com.evil.example", APP)).toBe(false);
    expect(isAppMcpHost("mcp.localhost:3000", "http://mcp.localhost:3000")).toBe(true);
    expect(isAppMcpHost("mcp.localhost", "http://mcp.localhost:3000")).toBe(false);
    expect(isAppMcpHost("localhost:80", "http://localhost")).toBe(true);
    expect(isAppMcpHost("[::1]:3000", "http://[::1]:3000")).toBe(true);
    expect(isAppMcpHost(null, APP)).toBe(false);
    expect(isAppMcpHost("mcp.hypequery.com", undefined)).toBe(false);
  });
});
