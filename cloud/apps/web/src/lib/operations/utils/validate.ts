import type { z } from "zod";

import { invalidInput } from "../errors";

/** The value through a schema, or INVALID_INPUT naming each field that failed. */
export function validated<T extends z.ZodType>(
  schema: T,
  value: unknown,
  message?: string,
): z.output<T> {
  const parsed = schema.safeParse(value);
  if (parsed.success) return parsed.data;
  throw invalidInput(parsed.error.issues, message);
}
