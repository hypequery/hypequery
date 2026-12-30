import type { ProtocolDeploymentContractAnyVersion } from "@hypequery/protocol";
import {
  contractCustomerScope,
  unsettledCustomerScope,
  type ScannedTables,
  type SharedDatasetChoices,
} from "./contract-customer-scope";

/** A dataset holding customers' rows that a request can read without naming a customer. */
export type UnscopedDataset = {
  readonly dataset: string;
  /** Its own customer column, or its key to the scoped dataset it belongs to. */
  readonly column: string;
  /** The scoped dataset it belongs to, when it has no customer column itself. */
  readonly via: string | null;
};

/** What publishing `contract` leaves readable by every customer that nobody confirmed as shared. */
export const unscopedDatasets = (
  contract: ProtocolDeploymentContractAnyVersion,
  shared: SharedDatasetChoices | null,
  scanned: ScannedTables | null,
): UnscopedDataset[] =>
  unsettledCustomerScope(contractCustomerScope(contract, shared, scanned)).flatMap((scope) =>
    scope.candidate === null
      ? []
      : [{ dataset: scope.dataset, column: scope.candidate, via: scope.via?.dataset ?? null }],
  );
