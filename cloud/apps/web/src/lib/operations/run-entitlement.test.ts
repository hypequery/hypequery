import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

const { organizationHasEntitlement } = vi.hoisted(() => ({ organizationHasEntitlement: vi.fn() }));
vi.mock("@/lib/billing/organization-entitlements", () => ({ organizationHasEntitlement }));
vi.mock("@/lib/projects/project-target", () => ({ resolveProjectTarget: vi.fn() }));

import { defineOperation, type OperationActor } from "./define";
import { operationFailure, runOperation } from "./run";

const handler = vi.fn(async () => ({ ok: true }));
const definition = {
  name: "audit.list",
  summary: "List the audit log.",
  scope: "organization",
  capability: "audit:read",
  destructive: false,
  http: { method: "GET", path: "/org/audit" },
  input: z.object({}),
  output: z.object({ ok: z.boolean() }),
  errors: [],
  handler,
} as const;
const paid = defineOperation({ ...definition, entitlement: "audit-log-viewer" });
const actor = {
  userId: "user-1",
  organizationId: "org-1",
  organizationSlug: "acme",
  role: "owner",
  via: "cookie",
} satisfies OperationActor;
const call = { requestId: "req_1", origin: "https://app.example" };

beforeEach(() => {
  handler.mockClear();
  organizationHasEntitlement.mockReset();
});

describe("an operation that is part of a paid feature", () => {
  it("runs for an organisation whose plan includes it", async () => {
    organizationHasEntitlement.mockResolvedValue(true);
    await expect(runOperation(paid, actor, {}, call)).resolves.toEqual({ ok: true });
    expect(organizationHasEntitlement).toHaveBeenCalledWith("org-1", "audit-log-viewer");
  });

  it("is refused before its handler runs when the plan doesn't", async () => {
    organizationHasEntitlement.mockResolvedValue(false);
    const error = await runOperation(paid, actor, {}, call).catch((reason: unknown) => reason);
    expect(operationFailure(error, "req_1")).toMatchObject({
      status: 402,
      envelope: { error: { code: "PLAN_FEATURE_REQUIRED", retryable: false } },
    });
    expect(handler).not.toHaveBeenCalled();
  });

  it("tells a member without the role about the role, not the plan", async () => {
    organizationHasEntitlement.mockResolvedValue(false);
    await expect(runOperation(paid, { ...actor, role: "viewer" }, {}, call)).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect(organizationHasEntitlement).not.toHaveBeenCalled();
  });

  it("asks nothing for an operation every plan has", async () => {
    await expect(runOperation(defineOperation(definition), actor, {}, call)).resolves.toEqual({
      ok: true,
    });
    expect(organizationHasEntitlement).not.toHaveBeenCalled();
  });
});
