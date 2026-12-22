/**
 * Copies a validated protocol value through JSON so framework and database
 * boundaries receive ordinary objects instead of frozen null-prototype maps.
 */
export function toPlainJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}
