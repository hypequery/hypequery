import { NEEDS_EVERY_DATASET, NEEDS_EVERY_DATASET_TO_PUBLISH } from "@/lib/dataset-access/copy";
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

const PUBLISHES: ReadonlySet<string> = new Set(["drafts.promote", "releases.rollback"]);

export const limitedRefusal = (operation: Pick<OperationDefinition, "name">) =>
  PUBLISHES.has(operation.name) ? NEEDS_EVERY_DATASET_TO_PUBLISH : NEEDS_EVERY_DATASET;
