import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  inserted: [] as unknown[][],
  polled: [] as unknown[][],
  claimed: [] as unknown[][],
  selected: [] as (unknown[] | Error)[],
  insertValues: vi.fn(),
  updateSet: vi.fn(),
  deleteWhere: vi.fn(async () => undefined),
}));

vi.mock("@/db", () => ({
  db: {
    delete: () => ({ where: mocks.deleteWhere }),
    insert: () => ({
      values: (values: unknown) => {
        mocks.insertValues(values);
        return {
          onConflictDoNothing: () => ({ returning: async () => mocks.inserted.shift() ?? [] }),
        };
      },
    }),
    execute: async () => ({ rows: mocks.polled.shift() ?? [] }),
    update: () => ({
      set: (values: unknown) => {
        mocks.updateSet(values);
        return { where: () => ({ returning: async () => mocks.claimed.shift() ?? [] }) };
      },
    }),
    select: () => ({
      from: () => ({
        where: () => ({
          limit: async () => {
            const next = mocks.selected.shift() ?? [];
            if (next instanceof Error) throw next;
            return next;
          },
        }),
      }),
    }),
  },
}));

import {
  createDeviceAuthorization,
  pollDeviceAuthorization,
  restoreDeviceApproval,
} from "./device-store";

const now = new Date("2026-11-13T12:00:00.000Z");
const later = new Date("2026-11-13T12:10:00.000Z");
const deviceCode = `hqdc_v1_${"d".repeat(43)}`;

function polledRow(status: string, extra: Record<string, unknown> = {}) {
  return [
    { id: "device-1", status, expires_at: later, interval_seconds: 5, too_fast: false, ...extra },
  ];
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.inserted.length = 0;
  mocks.polled.length = 0;
  mocks.claimed.length = 0;
  mocks.selected.length = 0;
});

describe("createDeviceAuthorization", () => {
  it("stores digests only, with a ten-minute expiry, and sweeps expired rows first", async () => {
    mocks.inserted.push([{ id: "device-1" }]);
    const started = await createDeviceAuthorization({ requestedProject: "billing", now });

    expect(mocks.deleteWhere).toHaveBeenCalledTimes(1);
    expect(started).toMatchObject({ id: "device-1", interval: 5, expiresAt: later });
    const values = mocks.insertValues.mock.calls[0]![0] as Record<string, unknown>;
    expect(values).toMatchObject({ requestedProject: "billing", requestedCapabilities: null });
    expect(JSON.stringify(values)).not.toContain(started.deviceCode);
    expect(JSON.stringify(values)).not.toContain(started.userCode);
  });

  it("draws a new user code when one collides", async () => {
    mocks.inserted.push([], [{ id: "device-2" }]);
    const started = await createDeviceAuthorization({ now });
    expect(started.id).toBe("device-2");
    expect(mocks.insertValues).toHaveBeenCalledTimes(2);
  });
});

describe("pollDeviceAuthorization", () => {
  it.each([
    [[], { kind: "invalid_grant" }],
    [polledRow("pending"), { kind: "authorization_pending", interval: 5 }],
    [
      polledRow("pending", { too_fast: true, interval_seconds: 10 }),
      { kind: "slow_down", interval: 10 },
    ],
    [polledRow("denied"), { kind: "access_denied" }],
    [polledRow("consumed"), { kind: "invalid_grant" }],
    [polledRow("approved", { expires_at: now }), { kind: "expired_token" }],
    [polledRow("pending", { expires_at: now }), { kind: "expired_token" }],
  ])("maps %o to %o", async (rows, expected) => {
    mocks.polled.push(rows);
    expect(await pollDeviceAuthorization({ deviceCode, now })).toEqual(expected);
    expect(mocks.updateSet).not.toHaveBeenCalled();
  });

  it("claims an approval once, with its project", async () => {
    mocks.polled.push(polledRow("approved"));
    mocks.claimed.push([
      {
        id: "device-1",
        userId: "user-1",
        organizationId: "org-1",
        projectId: "project-1",
        projectLimited: true,
        requestedCapabilities: ["workspace:view"],
      },
    ]);
    mocks.selected.push([{ id: "project-1", slug: "billing" }]);

    expect(await pollDeviceAuthorization({ deviceCode, now })).toEqual({
      kind: "approved",
      authorization: {
        id: "device-1",
        userId: "user-1",
        organizationId: "org-1",
        project: { id: "project-1", slug: "billing" },
        projectLimited: true,
        requestedCapabilities: ["workspace:view"],
      },
    });
    expect(mocks.updateSet).toHaveBeenCalledWith({ status: "consumed", consumedAt: now });
  });

  it("gives nothing when a concurrent poll claimed it first", async () => {
    mocks.polled.push(polledRow("approved"));
    mocks.claimed.push([]);
    expect(await pollDeviceAuthorization({ deviceCode, now })).toEqual({ kind: "invalid_grant" });
  });

  it("never widens a project-limited approval whose project is gone", async () => {
    mocks.polled.push(polledRow("approved"));
    mocks.claimed.push([
      {
        id: "device-1",
        userId: "user-1",
        organizationId: "org-1",
        projectId: "project-1",
        projectLimited: true,
        requestedCapabilities: null,
      },
    ]);
    mocks.selected.push([]);
    expect(await pollDeviceAuthorization({ deviceCode, now })).toEqual({ kind: "invalid_grant" });
  });

  it("hands a claim back when reading its project fails, so it isn't stranded", async () => {
    mocks.polled.push(polledRow("approved"));
    mocks.claimed.push(
      [
        {
          id: "device-1",
          userId: "user-1",
          organizationId: "org-1",
          projectId: "project-1",
          projectLimited: true,
          requestedCapabilities: null,
        },
      ],
      [{ id: "device-1" }],
    );
    mocks.selected.push(new Error("connection reset"));

    await expect(pollDeviceAuthorization({ deviceCode, now })).rejects.toThrow("connection reset");
    expect(mocks.updateSet).toHaveBeenLastCalledWith({ status: "approved", consumedAt: null });
  });
});

describe("restoreDeviceApproval", () => {
  it("puts a claimed approval back to approved", async () => {
    mocks.claimed.push([{ id: "device-1" }]);
    expect(await restoreDeviceApproval({ id: "device-1", now })).toBe(true);
    expect(mocks.updateSet).toHaveBeenCalledWith({ status: "approved", consumedAt: null });
  });

  it("moves nothing when the row is not a live claim", async () => {
    mocks.claimed.push([]);
    expect(await restoreDeviceApproval({ id: "device-1", now })).toBe(false);
  });
});
