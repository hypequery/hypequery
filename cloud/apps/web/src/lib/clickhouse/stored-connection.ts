import type { ClickHouseConnectionInput } from "@hypequery/onboard-engine/connection-input";

/**
 * A saved connection, as the web tier holds it: everything but the password
 * (decision 0021). Queries through it go to the executor, which alone decrypts
 * the stored credential. `stored` is the app project ID the executor
 * resolves; `host`, `database` and `username` are for display and planning.
 */
export type StoredClickHouseConnection = {
  readonly host: string;
  readonly database: string;
  readonly databases: string[];
  readonly username: string;
  readonly stored: { readonly projectId: string };
  readonly password?: never;
  /** An Owner or Admin let checks run although the user's profile sets no limits (item 22). */
  readonly unboundedChecksConsent?: true;
  /** Decision 0023: the project's reader on the hosted upload store (origin `upload`). */
  readonly hostedUpload?: true;
};

/** Either credentials a user just typed (never saved yet), or a saved connection. */
export type ClickHouseConnection = ClickHouseConnectionInput | StoredClickHouseConnection;

export function isStoredClickHouseConnection(
  connection: ClickHouseConnection,
): connection is StoredClickHouseConnection {
  return "stored" in connection && connection.stored !== undefined;
}
