/** Whether a database error, or the driver error it wraps, is a unique-constraint violation. */
export function isUniqueViolation(error: unknown): boolean {
  const { code, cause } = (error ?? {}) as { code?: string; cause?: { code?: string } };
  return (code ?? cause?.code) === "23505";
}
