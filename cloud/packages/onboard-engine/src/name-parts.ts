// Shared by discovery, sample privacy and the browser-side setup picker: no server imports.

/** Name parts: `api_key`, `apiKey`, `api-key` and `API_KEY` all give ["api", "key"]. */
export function nameParts(name: string): string[] {
  return name
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}
/** `id`, `user_id`, `orderUuid`, `account_key`: a column that identifies rows. */
export function idLike(name: string): boolean {
  const last = nameParts(name).at(-1);
  return last === "id" || last === "uuid" || last === "key" || last === "guid";
}
const SENSITIVE_PARTS = new Set([
  "password",
  "passwd",
  "pwd",
  "passphrase",
  "secret",
  "token",
  "apikey",
  "email",
  "phone",
  "mobile",
  "telephone",
  "ssn",
  "iban",
  "cvv",
  "cvc",
  "address",
  "ip",
  "dob",
  "birthdate",
]);
const KEY_QUALIFIERS = new Set(["api", "access", "private", "secret", "signing", "encryption"]);
const CARD_QUALIFIERS = new Set(["number", "num", "no", "pan"]);

/**
 * Names that suggest personal data or credentials, matched on whole name parts,
 * so `sort_key`, `keyword`, `passenger_count` and `scorecard` are not caught.
 */
export function sensitiveName(name: string): boolean {
  const parts = nameParts(name);
  return parts.some(
    (part, index) =>
      SENSITIVE_PARTS.has(part) ||
      (part === "key" && KEY_QUALIFIERS.has(parts[index - 1] ?? "")) ||
      (part === "card" && CARD_QUALIFIERS.has(parts[index + 1] ?? "")),
  );
}
