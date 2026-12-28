import { z } from "zod";

/** Dashboard tags and member groups: shapes and limits the browser may read too. */

/** A tag as shown on a dashboard and in its picker. */
export type DashboardTag = {
  readonly id: string;
  readonly name: string;
  /** Limited to groups: only they, the dashboard's owner, Owners and Admins see what carries it. */
  readonly restricted: boolean;
};

export const MAX_TAG_NAME = 40;
export const MAX_GROUP_NAME = 60;
export const MAX_TAGS_PER_DASHBOARD = 10;
export const MAX_TAGS_PER_ORGANIZATION = 200;
export const MAX_GROUPS_PER_ORGANIZATION = 100;

/** A name on one line; no invisible characters, so two can't look the same and differ. */
const nameSchema = (max: number) =>
  z
    .string()
    .transform((name) => name.normalize("NFC").trim().replace(/\s+/gu, " "))
    .pipe(
      z
        .string()
        .min(1)
        .max(max)
        .regex(/^[^\p{C}]*$/u),
    );

export const tagBodySchema = z.object({ name: nameSchema(MAX_TAG_NAME) }).strict();
export const groupBodySchema = z.object({ name: nameSchema(MAX_GROUP_NAME) }).strict();
