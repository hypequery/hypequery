import { describe, expect, it, vi } from "vitest";

// The registry imports every operation; stub what would reach a database.
vi.mock("@/lib/projects/project-target", () => ({}));
vi.mock("@/lib/control-plane/active-contract", () => ({}));
vi.mock("@/lib/endpoints/hosted-endpoints", () => ({}));

import { OPERATIONS } from "@/lib/operations/registry";
import { connectorTools } from "./tools";

/**
 * The member connector runs in a third-party agent that also reads data
 * written by others: query rows, tenant names, request-log filter values.
 * An agent that obeys injected text there must not be able to add a new way
 * to authenticate to the project, because that turns one instruction into
 * tokens for any tenant. These operations stay in the app, the CLI and `/v1`.
 *
 * Security assessment 2026-12: `jwtIssuer.save` was on the connector, so an
 * injected "save this JWKS URL" let the attacker sign end-user JWTs for any
 * registered tenant. Inviting a member, changing a role and widening who may
 * be invited were on it too: one injected invitation gave the attacker a seat
 * that reads every customer's data, or an Admin seat that adds the rest.
 */
const TRUST_ANCHOR_OPERATIONS = [
  "apiKeys.create",
  "deployKeys.create",
  "signingKeys.create",
  "customerAccess.createKey",
  "oidcClient.save",
  "jwtIssuer.save",
  "members.invite",
  "members.changeRole",
  "org.setAccessPolicy",
] as const;

describe("connector trust anchors", () => {
  it("knows every operation it guards", () => {
    const names = new Set(OPERATIONS.map((operation) => operation.name));
    for (const name of TRUST_ANCHOR_OPERATIONS) expect(names).toContain(name);
  });

  it.each(TRUST_ANCHOR_OPERATIONS)("never offers %s to the member connector", (name) => {
    const offered = connectorTools(OPERATIONS).flatMap((tool) =>
      tool.kind === "operation" ? [tool.operation.name] : [],
    );
    expect(offered).not.toContain(name);
  });

  it("still offers removing an issuer, which only takes access away", () => {
    const offered = connectorTools(OPERATIONS).flatMap((tool) =>
      tool.kind === "operation" ? [tool.operation.name] : [],
    );
    expect(offered).toContain("jwtIssuer.remove");
  });

  it("still offers removing a member and cancelling an invitation, which only take access away", () => {
    const offered = connectorTools(OPERATIONS).flatMap((tool) =>
      tool.kind === "operation" ? [tool.operation.name] : [],
    );
    expect(offered).toContain("members.remove");
    expect(offered).toContain("members.cancelInvitation");
  });

  // Every operation that changes something and reaches the connector, reviewed
  // (2026-12). A new one, or one moved onto the connector, fails here until
  // someone decides it may run from a third-party agent whose `confirm` the
  // model sets. The access-changing group is the subject of decision 0025.
  it("offers only the reviewed write operations", () => {
    const offered = connectorTools(OPERATIONS)
      .flatMap((tool) =>
        tool.kind === "operation" && tool.operation.http.method !== "GET"
          ? [tool.operation.name]
          : [],
      )
      .sort();
    expect(offered).toEqual([...REVIEWED_CONNECTOR_WRITES].sort());
  });
});

const REVIEWED_CONNECTOR_WRITES = [
  // Take access away.
  "apiKeys.revoke",
  "deployKeys.revoke",
  "signingKeys.revoke",
  "managementTokens.revoke",
  "jwtIssuer.remove",
  "oidcClient.remove",
  "members.remove",
  "members.cancelInvitation",
  "tenantGrants.revoke",
  "tenantGrants.revokeTenant",
  // Change customer access (decision 0025).
  "customerAccess.setMode",
  "customerAccess.prove",
  "customerSettings.set",
  "customerLimits.set",
  "customerApp.set",
  "customerScope.confirmShared",
  "permissionSets.create",
  "permissionSets.update",
  "permissionSets.remove",
  "tenants.create",
  "tenants.update",
  "tenants.remove",
  // The model and its releases.
  "drafts.open",
  "drafts.setup",
  "drafts.run",
  "drafts.answer",
  "drafts.save",
  "drafts.checks",
  "drafts.replay",
  "drafts.rename",
  "drafts.reopen",
  "drafts.delete",
  "drafts.applyUpdate",
  "drafts.refreshBase",
  "drafts.promote",
  "releases.rollback",
  // Connections, projects and the organisation.
  "connections.link",
  "connections.test",
  "connections.setQueryHistory",
  "projects.create",
  "projects.rename",
  "organization.update",
  "feedback.create",
] as const;
