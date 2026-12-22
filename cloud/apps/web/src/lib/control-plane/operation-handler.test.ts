import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  authenticate: vi.fn(),
  begin: vi.fn(),
  fail: vi.fn(),
  current: vi.fn(),
}));

vi.mock("@/lib/deployment-credentials/store", () => ({
  authenticateDeploymentCredential: mocks.authenticate,
}));
vi.mock("@/lib/control-plane/deployment-operations", () => ({
  beginDeploymentOperation: mocks.begin,
  markDeploymentOperationFailed: mocks.fail,
}));
vi.mock("./deployment-guard-store", () => ({
  readCurrentDeploymentGuardState: mocks.current,
}));

// drafts.ts reaches the database; the handler only needs its request-scoped state.
vi.mock("@/db", () => ({ db: {} }));
vi.mock("./postgres", () => ({ persistRelease: vi.fn() }));

import { currentDraftSubmission } from "./drafts";
import { withDeploymentOperationTracking } from "./operation-handler";
import { recordIntakeWarnings } from "./source-databases";

const releaseIdentity = "a".repeat(64);
const bundleIdentity = "b".repeat(64);

function request(path = "/v1/deployments/submissions", headers: Record<string, string> = {}) {
  return new Request(`https://cloud.hypequery.com${path}`, {
    method: "POST",
    headers: {
      authorization: "Bearer hqdp_v1_test",
      "x-hypequery-release-identity": releaseIdentity,
      "x-hypequery-bundle-identity": bundleIdentity,
      ...headers,
    },
  });
}

describe("deployment operation handler", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.authenticate.mockResolvedValue({
      credentialId: "credential-id",
      projectId: "project-id",
      createdByUserId: "user-id",
      scope: "deploy:submit",
    });
    mocks.begin.mockResolvedValue(1);
    mocks.fail.mockResolvedValue(undefined);
    mocks.current.mockResolvedValue({
      revision: null,
      releaseIdentity: null,
      restored: false,
    });
  });

  it("starts an upload operation before forwarding a CLI submission", async () => {
    const handler = vi.fn().mockResolvedValue(Response.json({ ok: true }));
    const tracked = withDeploymentOperationTracking(handler, mocks);

    const response = await tracked(request());

    expect(response.status).toBe(200);
    expect(mocks.begin).toHaveBeenCalledWith({
      releaseIdentity,
      bundleIdentity,
      projectId: "project-id",
      createdByUserId: "user-id",
      createdByCredentialId: "credential-id",
    });
    expect(handler).toHaveBeenCalledOnce();
    expect(mocks.fail).not.toHaveBeenCalled();
  });

  it("records the safe control-plane error when submission fails", async () => {
    const handler = vi.fn().mockResolvedValue(
      Response.json(
        {
          error: {
            code: "HQ_INTAKE_BAD_REQUEST",
            message: "The uploaded bundle is invalid.",
          },
        },
        { status: 400 },
      ),
    );
    const tracked = withDeploymentOperationTracking(handler, mocks);

    const response = await tracked(request());

    expect(response.status).toBe(400);
    expect(mocks.fail).toHaveBeenCalledWith(
      releaseIdentity,
      {
        code: "HQ_INTAKE_BAD_REQUEST",
        message: "The uploaded bundle is invalid.",
      },
      1,
    );
  });

  it("fails only the attempt it began, never a concurrent submission's row", async () => {
    const failing = vi
      .fn()
      .mockResolvedValue(
        Response.json({ error: { code: "HQ_INTAKE_CONFLICT", message: "lost" } }, { status: 409 }),
      );
    mocks.begin.mockResolvedValue(3);
    await withDeploymentOperationTracking(failing, mocks)(request());
    expect(mocks.fail).toHaveBeenCalledWith(releaseIdentity, expect.anything(), 3);

    // Another submission of the same identity is in flight and owns the row.
    mocks.fail.mockClear();
    mocks.begin.mockResolvedValue(null);
    const response = await withDeploymentOperationTracking(failing, mocks)(request());
    expect(response.status).toBe(409);
    expect(mocks.fail).not.toHaveBeenCalled();
  });

  it("saves a draft without a guard or an operation and reports its staging URL", async () => {
    vi.stubEnv("BETTER_AUTH_URL", "https://cloud.hypequery.com");
    const draftId = "5f0e6f0e-1a2b-4c3d-8e4f-0123456789ab";
    const handler = vi.fn().mockImplementation(async () => {
      const draft = currentDraftSubmission();
      if (draft) draft.result = { project: "acme:analytics", draftId, name: draft.name };
      return Response.json({ kind: "hypequery-deployment-submission" }, { status: 202 });
    });
    const tracked = withDeploymentOperationTracking(handler, mocks);

    const response = await tracked(
      request("/v1/deployments/submissions", {
        "x-hypequery-draft-name": "checkout-v2",
        // Would conflict with a live revision on a plain deploy.
        "x-hypequery-expected-activation-revision": "c".repeat(64),
      }),
    );

    expect(response.status).toBe(202);
    await expect(response.json()).resolves.toEqual({
      kind: "hypequery-deployment-submission",
      draft: {
        draftId,
        name: "checkout-v2",
        stagingUrl: `https://cloud.hypequery.com/api/gateway/acme%3Aanalytics/draft/${draftId}`,
      },
    });
    expect(mocks.begin).not.toHaveBeenCalled();
    expect(mocks.current).not.toHaveBeenCalled();
    vi.unstubAllEnvs();
  });

  it("adds the store's source-database warnings to an accepted deploy", async () => {
    const warning = "Dataset accounts reads crm.accounts, but the connection lists only analytics.";
    const handler = vi.fn().mockImplementation(async () => {
      recordIntakeWarnings([warning]);
      return Response.json({ kind: "hypequery-deployment-submission" }, { status: 202 });
    });
    const tracked = withDeploymentOperationTracking(handler, mocks);

    const response = await tracked(request());

    expect(response.status).toBe(202);
    await expect(response.json()).resolves.toEqual({
      kind: "hypequery-deployment-submission",
      warnings: [warning],
    });
  });

  it("adds no warnings field when there are none, and none to a refusal", async () => {
    const accepted = withDeploymentOperationTracking(
      vi.fn().mockResolvedValue(Response.json({ ok: true }, { status: 202 })),
      mocks,
    );
    await expect((await accepted(request())).json()).resolves.toEqual({ ok: true });

    const refused = withDeploymentOperationTracking(
      vi.fn().mockImplementation(async () => {
        recordIntakeWarnings(["ignored"]);
        return Response.json({ error: { code: "HQ_INTAKE_CONFLICT" } }, { status: 409 });
      }),
      mocks,
    );
    await expect((await refused(request())).json()).resolves.toEqual({
      error: { code: "HQ_INTAKE_CONFLICT" },
    });
  });

  it("leaves a failed draft save unchanged", async () => {
    const handler = vi
      .fn()
      .mockResolvedValue(
        Response.json({ error: { code: "HQ_INTAKE_CONFLICT", message: "no" } }, { status: 409 }),
      );
    const tracked = withDeploymentOperationTracking(handler, mocks);

    const response = await tracked(
      request("/v1/deployments/submissions", { "x-hypequery-draft-name": "from-chat" }),
    );

    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toEqual({
      error: { code: "HQ_INTAKE_CONFLICT", message: "no" },
    });
    expect(mocks.begin).not.toHaveBeenCalled();
    expect(mocks.fail).not.toHaveBeenCalled();
  });

  it("rejects an invalid draft name before authenticating", async () => {
    const handler = vi.fn();
    const tracked = withDeploymentOperationTracking(handler, mocks);

    for (const name of ["Checkout", "a--b", "x".repeat(65), ""]) {
      const response = await tracked(
        request("/v1/deployments/submissions", { "x-hypequery-draft-name": name }),
      );
      expect(response.status).toBe(400);
    }
    expect(handler).not.toHaveBeenCalled();
    expect(mocks.authenticate).not.toHaveBeenCalled();
  });

  it("does not track unrelated control-plane requests", async () => {
    const handler = vi.fn().mockResolvedValue(Response.json({ ok: true }));
    const tracked = withDeploymentOperationTracking(handler, mocks);

    await tracked(request("/v1/deployments/activations"));

    expect(mocks.authenticate).not.toHaveBeenCalled();
    expect(mocks.begin).not.toHaveBeenCalled();
    expect(handler).toHaveBeenCalledOnce();
  });

  it("fails closed when the operation cannot be persisted", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.begin.mockRejectedValue(new Error("database unavailable"));
    const handler = vi.fn().mockResolvedValue(Response.json({ ok: true }));
    const tracked = withDeploymentOperationTracking(handler, mocks);

    const response = await tracked(request());

    expect(response.status).toBe(500);
    expect(handler).not.toHaveBeenCalled();
    await expect(response.json()).resolves.toMatchObject({
      error: { code: "HQ_CONTROL_INTERNAL" },
    });
    expect(consoleError).toHaveBeenCalledOnce();
    consoleError.mockRestore();
  });

  it("requires a current CLI before replacing a restored release", async () => {
    mocks.current.mockResolvedValue({
      revision: "c".repeat(64),
      releaseIdentity: "d".repeat(64),
      restored: true,
    });
    const handler = vi.fn().mockResolvedValue(Response.json({ ok: true }));
    const tracked = withDeploymentOperationTracking(handler, mocks);

    const response = await tracked(request());

    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toMatchObject({
      error: {
        code: "HQ_INTAKE_CONFLICT",
        message: expect.stringContaining("Update the hypequery CLI"),
      },
    });
    expect(handler).not.toHaveBeenCalled();
  });

  it("requires an explicit replacement after a restore", async () => {
    const revision = "c".repeat(64);
    mocks.current.mockResolvedValue({
      revision,
      releaseIdentity: "d".repeat(64),
      restored: true,
    });
    const handler = vi.fn().mockResolvedValue(Response.json({ ok: true }));
    const tracked = withDeploymentOperationTracking(handler, mocks);

    const response = await tracked(
      request(undefined, {
        "x-hypequery-expected-activation-revision": revision,
      }),
    );

    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toMatchObject({
      error: { message: expect.stringContaining("--replace-restored") },
    });
  });

  it("allows an intentional replacement of the expected restored release", async () => {
    const revision = "c".repeat(64);
    mocks.current.mockResolvedValue({
      revision,
      releaseIdentity: "d".repeat(64),
      restored: true,
    });
    const handler = vi.fn().mockResolvedValue(Response.json({ ok: true }));
    const tracked = withDeploymentOperationTracking(handler, mocks);

    const response = await tracked(
      request(undefined, {
        "x-hypequery-expected-activation-revision": revision,
        "x-hypequery-replace-restored": "true",
      }),
    );

    expect(response.status).toBe(200);
    expect(handler).toHaveBeenCalledOnce();
  });

  it("rejects a deployment when the live revision changed", async () => {
    mocks.current.mockResolvedValue({
      revision: "c".repeat(64),
      releaseIdentity: "d".repeat(64),
      restored: false,
    });
    const handler = vi.fn().mockResolvedValue(Response.json({ ok: true }));
    const tracked = withDeploymentOperationTracking(handler, mocks);

    const response = await tracked(
      request(undefined, {
        "x-hypequery-expected-activation-revision": "e".repeat(64),
      }),
    );

    expect(response.status).toBe(409);
    expect(handler).not.toHaveBeenCalled();
  });

  it("keeps old clients compatible when the live release was not restored", async () => {
    mocks.current.mockResolvedValue({
      revision: "c".repeat(64),
      releaseIdentity: "d".repeat(64),
      restored: false,
    });
    const handler = vi.fn().mockResolvedValue(Response.json({ ok: true }));
    const tracked = withDeploymentOperationTracking(handler, mocks);

    const response = await tracked(request());

    expect(response.status).toBe(200);
    expect(handler).toHaveBeenCalledOnce();
  });
});
