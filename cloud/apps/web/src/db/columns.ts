import { text, timestamp, type AnyPgColumn } from "drizzle-orm/pg-core";

import { user } from "./auth-schema";

/**
 * Columns most tables spell the same way. Each builds exactly the column it
 * replaces, so `drizzle-kit generate` sees no change. A column that differs
 * (a `createdAt` without a timezone, a nullable reference) stays written out.
 */

/** A text primary key holding a random UUID minted in the app. */
export const uuidPk = () =>
  text("id")
    .primaryKey()
    .$defaultFn(() => crypto.randomUUID());

/** A timestamp with time zone, read as a Date. */
export const tz = (name: string) => timestamp(name, { mode: "date", withTimezone: true });

export const createdAt = () => tz("created_at").notNull().defaultNow();

export const updatedAt = () => tz("updated_at").notNull().defaultNow();

/** The member a row names; it must exist. */
export const userRef = (name: string, onDelete?: "cascade" | "set null") =>
  text(name)
    .notNull()
    .references(() => user.id, onDelete ? { onDelete } : undefined);

/**
 * The project a row belongs to, deleted with it. `projectId` is a thunk to
 * `projects.id`, so this file needn't import the schema that imports it.
 */
export const projectRef = (projectId: () => AnyPgColumn) =>
  text("project_id").notNull().references(projectId, { onDelete: "cascade" });
