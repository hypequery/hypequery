/**
 * Calls an observer that must never fail the query it observes: a throw or,
 * when it is async, a rejection is logged instead.
 */
export function runCallback(name: string, callback: () => unknown): void {
  const log = (error: unknown) => console.error(`[hypequery] ${name} callback failed`, error);
  try {
    Promise.resolve(callback()).catch(log);
  } catch (error) {
    log(error);
  }
}
