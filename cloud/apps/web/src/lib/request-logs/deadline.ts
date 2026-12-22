/** Product telemetry must not hold a customer response open indefinitely. */
export const REQUEST_LOG_COMPLETION_TIMEOUT_MS = 1_000;

export async function withRequestLogDeadline(write: Promise<void>): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      write,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error("Request-log completion timed out.")),
          REQUEST_LOG_COMPLETION_TIMEOUT_MS,
        );
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}
