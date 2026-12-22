/**
 * The named fields that are set: what a patch passes on, so a field left out
 * keeps its value instead of being sent as `undefined`.
 */
export function definedFields<T extends object, K extends keyof T>(
  input: T,
  names: readonly K[],
): { [P in K]?: Exclude<T[P], undefined> } {
  return Object.fromEntries(
    names.filter((name) => input[name] !== undefined).map((name) => [name, input[name]]),
  ) as { [P in K]?: Exclude<T[P], undefined> };
}
