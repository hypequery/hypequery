import { describe, expect, it } from "vitest";

import {
  deploymentRouteProjectsOnly,
  parseDeploymentRoute,
  toCoreDeploymentRequest,
} from "./protocol-route";

describe("deployment protocol routes", () => {
  it("serves submissions unchanged", () => {
    expect(parseDeploymentRoute("/v1/deployments/submissions")).toEqual({ kind: "submissions" });
  });

  it.each(["activation", "activations", "state", "source", "endpoints", "client-contract"])(
    "addresses a project with %s",
    (action) => {
      expect(parseDeploymentRoute(`/v1/deployments/targets/acme%3Aanalytics/${action}`)).toEqual({
        kind: "target",
        encodedProject: "acme%3Aanalytics",
        action,
      });
    },
  );

  it.each(["activation", "activations", "state", "source", "endpoints", "client-contract"])(
    "serves /{project}/production/%s as an exact alias of the project path",
    (action) => {
      expect(
        parseDeploymentRoute(`/v1/deployments/targets/acme%3Aanalytics/production/${action}`),
      ).toEqual(parseDeploymentRoute(`/v1/deployments/targets/acme%3Aanalytics/${action}`));
    },
  );

  it.each(["state", "activation"])(
    "marks a non-production environment segment on %s as projects-only",
    (action) => {
      expect(parseDeploymentRoute(`/v1/deployments/targets/analytics/staging/${action}`)).toEqual({
        kind: "environment",
      });
    },
  );

  it("answers a non-production environment segment with 410 in the error envelope", async () => {
    const response = deploymentRouteProjectsOnly();
    expect(response.status).toBe(410);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({
      error: {
        code: "HQ_CONTROL_PROJECTS_ONLY",
        message:
          "hypequery has projects only. Upgrade @hypequery/cli and run `hypequery login` again.",
      },
    });
  });

  it("addresses nothing for other unknown paths", () => {
    expect(parseDeploymentRoute("/v1/deployments/targets/analytics/unknown")).toBeUndefined();
    expect(
      parseDeploymentRoute("/v1/deployments/targets/analytics/production/unknown"),
    ).toBeUndefined();
    expect(parseDeploymentRoute("/v1/deployments/targets/a/b/c/state")).toBeUndefined();
    expect(parseDeploymentRoute("/v1/deployments/targets/analytics")).toBeUndefined();
    expect(parseDeploymentRoute("/v1/deployments/other")).toBeUndefined();
  });

  it("rewrites a project path to Core's internal target path, keeping the body", async () => {
    const request = new Request(
      "https://cloud.example.test/v1/deployments/targets/acme%3Aanalytics/activation?x=1",
      {
        method: "PUT",
        headers: { authorization: "Bearer hqdp_v1_test" },
        body: JSON.stringify({ kind: "test" }),
      },
    );
    const route = parseDeploymentRoute(new URL(request.url).pathname);
    if (route?.kind !== "target") throw new Error("expected a target route");

    const core = toCoreDeploymentRequest(request, route);

    expect(core.url).toBe(
      "https://cloud.example.test/v1/deployments/targets/acme%3Aanalytics/production/activation?x=1",
    );
    expect(core.method).toBe("PUT");
    expect(core.headers.get("authorization")).toBe("Bearer hqdp_v1_test");
    expect(await core.json()).toEqual({ kind: "test" });
  });

  it("rewrites the production alias to the same internal target path", () => {
    const request = new Request(
      "https://cloud.example.test/v1/deployments/targets/acme%3Aanalytics/production/state",
    );
    const route = parseDeploymentRoute(new URL(request.url).pathname);
    if (route?.kind !== "target") throw new Error("expected a target route");

    expect(toCoreDeploymentRequest(request, route).url).toBe(
      "https://cloud.example.test/v1/deployments/targets/acme%3Aanalytics/production/state",
    );
  });
});
