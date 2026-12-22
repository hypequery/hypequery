import { describe, expect, it } from "vitest";

import {
  assertDeploymentSubmissionGuard,
  parseDeploymentSubmissionGuard,
  TAKE_OWNERSHIP_MESSAGE,
} from "./deployment-guard";

const live = "a".repeat(64);
const incoming = "b".repeat(64);
const cloudLive = {
  revision: "c".repeat(64),
  releaseIdentity: live,
  restored: false,
  cloudAuthored: true,
};
const guard = (takeOwnership: boolean | undefined) => ({
  expectedRevision: cloudLive.revision,
  replaceRestored: false,
  takeOwnership,
});
const request = (headers: Record<string, string>) =>
  new Request("https://cloud.hypequery.com/api/deployments", { method: "POST", headers });

describe("taking ownership from an app model (decision 0020 §5)", () => {
  it("reads the header as true, false, or absent for CLIs that predate it", () => {
    expect(
      parseDeploymentSubmissionGuard(request({ "x-hypequery-take-ownership": "true" }))
        .takeOwnership,
    ).toBe(true);
    expect(
      parseDeploymentSubmissionGuard(request({ "x-hypequery-take-ownership": "false" }))
        .takeOwnership,
    ).toBe(false);
    expect(parseDeploymentSubmissionGuard(request({})).takeOwnership).toBeUndefined();
    expect(() =>
      parseDeploymentSubmissionGuard(request({ "x-hypequery-take-ownership": "yes" })),
    ).toThrow("invalid");
  });

  it("refuses a code deploy over a live app model until the user agrees", () => {
    expect(() => assertDeploymentSubmissionGuard(guard(false), cloudLive, incoming)).toThrow(
      TAKE_OWNERSHIP_MESSAGE,
    );
    expect(() => assertDeploymentSubmissionGuard(guard(undefined), cloudLive, incoming)).toThrow(
      "Update the hypequery CLI",
    );
    expect(() => assertDeploymentSubmissionGuard(guard(true), cloudLive, incoming)).not.toThrow();
  });

  it("asks nothing when the live model came from code, is the same release, or the publish is from the app", () => {
    expect(() =>
      assertDeploymentSubmissionGuard(
        guard(false),
        { ...cloudLive, cloudAuthored: false },
        incoming,
      ),
    ).not.toThrow();
    expect(() => assertDeploymentSubmissionGuard(guard(false), cloudLive, live)).not.toThrow();
    expect(() =>
      assertDeploymentSubmissionGuard(guard(undefined), cloudLive, incoming, "chat"),
    ).not.toThrow();
  });
});
