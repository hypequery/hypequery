import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { db } from "@/db";
import { authorizeConnectionLink } from "@/lib/clickhouse/connection-link-access";
import {
  CONNECTION_LINK_LIFETIME_MS,
  consumeConnectionLink,
  releaseConnectionLink,
  createConnectionLink,
  readConnectionLink,
} from "@/lib/clickhouse/connection-links";
import {
  addMember,
  purgeIsolationRows,
  seedOrganisation,
  seedUser,
  type SeededOrganisation,
} from "./fixtures";

/** A one-time link to the connection form, for the member who asked. */

let acme: SeededOrganisation;
let viewerId: string;

beforeAll(async () => {
  await purgeIsolationRows();
  acme = await seedOrganisation("acme");
  viewerId = await seedUser("acme-viewer");
  await addMember(acme.organizationId, viewerId, "viewer");
});

afterAll(async () => {
  await purgeIsolationRows();
});

describe("connection links (real Postgres)", () => {
  it("opens once, for the member who asked, while they may manage connections", async () => {
    const projectId = acme.other.id;
    const link = await createConnectionLink({
      organizationId: acme.organizationId,
      projectId,
      userId: acme.ownerId,
    });
    expect(link.token).toMatch(/^hqcl_/);

    expect(await readConnectionLink(link.token, viewerId)).toBeNull();
    const access = await authorizeConnectionLink(link.token, acme.ownerId);
    expect(access).toMatchObject({ status: "ok", target: { project: { id: projectId } } });

    // A viewer can't use even a link made for them.
    const viewerLink = await createConnectionLink({
      organizationId: acme.organizationId,
      projectId,
      userId: viewerId,
    });
    expect((await authorizeConnectionLink(viewerLink.token, viewerId)).status).toBe("forbidden");

    // Concurrent claims: exactly one wins.
    const claimedAt = new Date();
    const claims = await Promise.all([
      consumeConnectionLink(link.token, acme.ownerId, claimedAt),
      consumeConnectionLink(link.token, acme.ownerId, claimedAt),
    ]);
    expect(claims.filter(Boolean)).toHaveLength(1);

    // A failed save releases the claim; the link works again.
    await releaseConnectionLink(link.token, acme.ownerId, claimedAt);
    expect((await authorizeConnectionLink(link.token, acme.ownerId)).status).toBe("ok");

    expect(await consumeConnectionLink(link.token, acme.ownerId)).toBe(true);
    expect(await consumeConnectionLink(link.token, acme.ownerId)).toBe(false);
    expect((await authorizeConnectionLink(link.token, acme.ownerId)).status).toBe("invalid");
  });

  it("expires, and opens only the sibling project it names", async () => {
    const now = new Date();
    const link = await createConnectionLink({
      organizationId: acme.organizationId,
      projectId: acme.other.id,
      userId: acme.ownerId,
      now,
    });
    const later = new Date(now.getTime() + CONNECTION_LINK_LIFETIME_MS + 1);
    expect(await readConnectionLink(link.token, acme.ownerId, later)).toBeNull();
    expect(await consumeConnectionLink(link.token, acme.ownerId, later)).toBe(false);

    // Two projects split from one: each link opens its own project, never the sibling.
    for (const project of [acme.production, acme.staging]) {
      const sibling = await createConnectionLink({
        organizationId: acme.organizationId,
        projectId: project.id,
        userId: acme.ownerId,
      });
      expect(await authorizeConnectionLink(sibling.token, acme.ownerId)).toMatchObject({
        status: "ok",
        target: { project: { id: project.id, protocolName: project.protocolName } },
      });
    }
  });

  it("stores only the token's hash", async () => {
    const link = await createConnectionLink({
      organizationId: acme.organizationId,
      projectId: acme.other.id,
      userId: acme.ownerId,
    });
    const rows = await db.execute(
      `SELECT token_hash FROM connection_link WHERE token_hash = '${link.token}'`,
    );
    expect(rows.rows).toHaveLength(0);
  });
});
