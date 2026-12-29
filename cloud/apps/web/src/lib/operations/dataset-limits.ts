import type { OperationDefinition } from "./define";

/**
 * Project operations a member may run while some of its datasets are closed to
 * them (`lib/dataset-access`): each either leaves those datasets out of what it
 * returns, or says nothing about any dataset. Every other project operation
 * reads or changes the model whole, so it is refused; one added later is
 * refused too until it is listed here.
 */
const OPEN_TO_LIMITED_MEMBERS: ReadonlySet<string> = new Set([
  // Leave closed datasets out.
  "projects.connectInfo",
  "logs.query",
  "logs.get",
  "customerAccess.get",
  // Name no dataset, field or value.
  "projects.get",
  "releases.status",
  "releases.list",
  // Makes a version live that already exists; it reads nothing back.
  "releases.rollback",
  "drafts.list",
  "connections.get",
  "connections.test",
  "tenants.list",
  "customerLimits.get",
  "customerContext.get",
  "customerSettings.get",
  "jwtIssuer.get",
  "oidcClient.get",
  "signingKeys.list",
  "customerApp.get",
]);

export const needsEveryDataset = (operation: Pick<OperationDefinition, "name" | "scope">) =>
  operation.scope === "project" && !OPEN_TO_LIMITED_MEMBERS.has(operation.name);
