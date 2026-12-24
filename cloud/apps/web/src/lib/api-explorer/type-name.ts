/** An endpoint's name as a TypeScript type's: "orders by day" is OrdersByDay. */
export function typeName(value: string) {
  const result = value
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .map((word) => `${word[0]?.toUpperCase() ?? ""}${word.slice(1)}`)
    .join("");
  return /^[A-Za-z_$]/.test(result) ? result : `Endpoint${result}`;
}
