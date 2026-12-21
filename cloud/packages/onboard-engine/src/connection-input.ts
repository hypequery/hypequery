import { z } from "zod";

/** Databases one connection may discover and draft from (decision 0018); bounds discovery's IN list. */
export const MAX_CONNECTION_DATABASES = 20;
const databaseName = z.string().trim().min(1).max(128);

export const clickHouseConnectionSchema = z.object({
  host: z.string().trim().url().max(2_048),
  /** The default database: bare dataset sources read it. */
  database: databaseName,
  /**
   * Every database the app may discover and draft from, the default included.
   * Absent on connections saved before decision 0018: just the default.
   */
  databases: z.array(databaseName).max(MAX_CONNECTION_DATABASES).optional(),
  username: z.string().trim().min(1).max(128),
  password: z.string().max(1_024),
});

export type ClickHouseConnectionInput = z.infer<typeof clickHouseConnectionSchema>;

/** The default first, then the others once each, in the order given. */
export function allowedDatabases(input: {
  readonly database: string;
  readonly databases?: readonly string[] | null;
}): string[] {
  return [...new Set([input.database, ...(input.databases ?? [])])];
}

/**
 * The part of a connection the engine reads: where it points and which
 * databases it may use. The engine never authenticates. It hands the
 * connection back, unchanged, to the caller's query function, so a caller may
 * carry a password (`ClickHouseConnectionInput`, the CLI) or only a reference
 * to a credential held elsewhere (the app's stored connections).
 */
export type ClickHouseTarget = {
  readonly host: string;
  readonly database: string;
  readonly databases?: readonly string[] | null;
  readonly username: string;
  /**
   * An Owner or Admin agreed that checks may run on this readonly = 1 user
   * although its profile sets no limits. Queries stay as narrow as ever.
   */
  readonly unboundedChecksConsent?: boolean;
  /**
   * Decision 0023: a reader the app provisioned on its hosted upload store
   * (connection origin `upload`). Never set from a name alone.
   */
  readonly hostedUpload?: boolean;
};
