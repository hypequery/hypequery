import { describe, expect, it } from "vitest";
import {
  isAnalyticsLocation,
  redactPathSecrets,
  scrubProperties,
  stripUrlSecrets,
} from "./browser";

describe("browser analytics boundaries", () => {
  it("never runs on the hosted embed or customer gateway hosts", () => {
    expect(isAnalyticsLocation({ hostname: "app.hypequery.com", pathname: "/datasets" })).toBe(
      true,
    );
    expect(isAnalyticsLocation({ hostname: "app.hypequery.com", pathname: "/embedding" })).toBe(
      true,
    );
    expect(isAnalyticsLocation({ hostname: "app.hypequery.com", pathname: "/embed" })).toBe(false);
    expect(isAnalyticsLocation({ hostname: "app.hypequery.com", pathname: "/embed/acme" })).toBe(
      false,
    );
    expect(isAnalyticsLocation({ hostname: "acme.hypequery.app", pathname: "/" })).toBe(false);
    expect(isAnalyticsLocation({ hostname: "HYPEQUERY.APP", pathname: "/" })).toBe(false);
  });

  it("drops query strings and fragments, which carry tokens and codes", () => {
    expect(stripUrlSecrets("https://app.hypequery.com/login?token=secret#frag")).toBe(
      "https://app.hypequery.com/login",
    );
    expect(stripUrlSecrets("https://app.hypequery.com/keys#secret")).toBe(
      "https://app.hypequery.com/keys",
    );
    expect(stripUrlSecrets("/datasets")).toBe("/datasets");
  });

  it("scrubs every URL-valued property and leaves the rest alone", () => {
    const scrubbed = scrubProperties({
      $current_url: "https://app.hypequery.com/accept-invitation?id=secret",
      $referrer: "https://app.hypequery.com/cli/authorize?code=secret",
      $session_entry_url: "https://app.hypequery.com/login?token=secret",
      $pathname: "/accept-invitation",
      utm_source: "newsletter?kept",
      $elements: [{ tag_name: "a", attr__href: "/oauth/authorize?client_id=secret" }],
      $elements_chain: 'a.link:attr__href="/recover-account?token=secret"nth-child="1"',
      $set_once: { $initial_current_url: "https://app.hypequery.com/login?token=secret" },
    });
    expect(JSON.stringify(scrubbed)).not.toContain("secret");
    expect(scrubbed).toMatchObject({
      $current_url: "https://app.hypequery.com/accept-invitation",
      $pathname: "/accept-invitation",
      utm_source: "newsletter?kept",
      $elements: [{ tag_name: "a", attr__href: "/oauth/authorize" }],
      $elements_chain: 'a.link:attr__href="/recover-account"nth-child="1"',
    });
  });

  it("stays off pages whose path is a credential", () => {
    for (const pathname of ["/connect/abc123"]) {
      expect(isAnalyticsLocation({ hostname: "app.hypequery.com", pathname })).toBe(false);
    }
    expect(isAnalyticsLocation({ hostname: "app.hypequery.com", pathname: "/connections" })).toBe(
      true,
    );
  });

  it("redacts path tokens wherever a later event still names them", () => {
    expect(redactPathSecrets("/connect/abc123")).toBe("/connect/:token");
    expect(redactPathSecrets("https://app.hypequery.com/connect/abc123?x=1")).toBe(
      "https://app.hypequery.com/connect/:token?x=1",
    );
    const scrubbed = scrubProperties({
      $pathname: "/connect/secret-token",
      $current_url: "https://app.hypequery.com/connect/secret-token?next=1",
      $referrer: "https://app.hypequery.com/connect/secret-token",
      $prev_pageview_pathname: "/connect/secret-token",
      $elements_chain: 'a.link:attr__href="/connect/secret-token?x=1"nth-child="1"',
    });
    expect(JSON.stringify(scrubbed)).not.toContain("secret-token");
    expect(scrubbed).toMatchObject({
      $pathname: "/connect/:token",
      $current_url: "https://app.hypequery.com/connect/:token",
    });
  });

  it("scrubs the page URLs that key heatmap data", () => {
    const scrubbed = scrubProperties({
      $heatmap_data: {
        "https://app.hypequery.com/login?token=secret#frag": [{ x: 1, y: 2 }],
        "https://app.hypequery.com/login?token=other": [{ x: 3, y: 4 }],
        "https://app.hypequery.com/connect/secret-token": [{ x: 5, y: 6 }],
      },
    });
    expect(JSON.stringify(scrubbed)).not.toContain("secret");
    expect(JSON.stringify(scrubbed)).not.toContain("other");
    expect(scrubbed).toEqual({
      $heatmap_data: {
        "https://app.hypequery.com/login": [
          { x: 1, y: 2 },
          { x: 3, y: 4 },
        ],
        "https://app.hypequery.com/connect/:token": [{ x: 5, y: 6 }],
      },
    });
  });
});
