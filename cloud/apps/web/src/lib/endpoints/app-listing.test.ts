import { describe, expect, it } from "vitest";

import {
  appLegalLinkProblems,
  appLegalLinks,
  authorizationServerListingMetadata,
  protectedResourceListingMetadata,
  serverInfo,
} from "./app-listing";

describe("the app's listing details", () => {
  it("introduces the app with a title, description, website and the brand icons", () => {
    const info = serverInfo("https://cloud.hypequery.com");
    expect(info).toMatchObject({
      name: "hypequery",
      title: "hypequery",
      websiteUrl: "https://hypequery.com",
    });
    expect(info.description.length).toBeGreaterThan(20);
    expect(info.icons?.map((icon) => icon.src)).toEqual([
      "https://cloud.hypequery.com/hypequery-mark.svg",
      "https://cloud.hypequery.com/icon-512.png",
      "https://cloud.hypequery.com/icon-192.png",
    ]);
    expect(serverInfo(undefined).icons).toBeUndefined();
  });

  it("links the privacy policy and terms only once they are configured, and only over https", () => {
    expect(appLegalLinks({})).toEqual({});
    expect(authorizationServerListingMetadata({})).toEqual({
      service_documentation: "https://hypequery.com/docs",
    });
    expect(protectedResourceListingMetadata({})).toEqual({
      resource_name: "hypequery",
      resource_documentation: "https://hypequery.com/docs",
    });

    const links = appLegalLinks({
      HYPEQUERY_PRIVACY_POLICY_URL: "https://hypequery.com/privacy",
      HYPEQUERY_TERMS_URL: "https://hypequery.com/terms",
    });
    expect(authorizationServerListingMetadata(links)).toMatchObject({
      op_policy_uri: "https://hypequery.com/privacy",
      op_tos_uri: "https://hypequery.com/terms",
    });
    expect(protectedResourceListingMetadata(links)).toMatchObject({
      resource_policy_uri: "https://hypequery.com/privacy",
      resource_tos_uri: "https://hypequery.com/terms",
    });

    const insecure = { HYPEQUERY_PRIVACY_POLICY_URL: "http://hypequery.com/privacy" };
    expect(appLegalLinks(insecure)).toEqual({});
    expect(appLegalLinkProblems(insecure)).toEqual([
      "HYPEQUERY_PRIVACY_POLICY_URL must be an https URL.",
    ]);
  });
});
