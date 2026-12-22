/** A request's time budget, started once and spent across every step that serves it. */
export function startDeadline(budgetMs: number, clock: () => number = () => performance.now()) {
  const endsAt = clock() + budgetMs;
  return {
    /** Milliseconds left, never below zero. */
    remainingMs: () => Math.max(0, endsAt - clock()),
  };
}

export type Deadline = ReturnType<typeof startDeadline>;

export const TIMED_OUT: unique symbol = Symbol("timed out");

/**
 * `work`'s result, or `TIMED_OUT` once `ms` pass first. The work isn't
 * cancelled, only no longer waited for; `onLate` gets its result if it lands
 * after all, so whatever it holds can be released.
 */
export function within<T>(
  work: Promise<T>,
  ms: number,
  onLate?: (value: T) => void,
): Promise<T | typeof TIMED_OUT> {
  if (ms <= 0) {
    work.then(onLate, () => {});
    return Promise.resolve(TIMED_OUT);
  }
  return new Promise((resolve, reject) => {
    let late = false;
    const timer = setTimeout(() => {
      late = true;
      resolve(TIMED_OUT);
    }, ms);
    work.then(
      (value) => {
        if (late) return onLate?.(value);
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        if (late) return;
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}
