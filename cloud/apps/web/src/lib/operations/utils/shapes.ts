import { z } from "zod";

import { SHA256_HEX } from "@/lib/id-patterns";

/** Shapes many operations share. Each is the schema the files used to spell out. */

/** A view the operation passes on as it is (a store row, a review). */
export const record = z.record(z.string(), z.unknown());

export const uuid = z.string().uuid();

/** A release, revision or bundle identity. */
export const sha256Hex = z.string().regex(SHA256_HEX);

export const removed = z.object({ removed: z.literal(true) });

export const revoked = z.object({ revoked: z.literal(true) });
