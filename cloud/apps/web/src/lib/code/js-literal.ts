/**
 * Generated code the way Prettier prints it (the repo's settings: width 100,
 * double quotes, trailing commas), so every snippet members copy is already
 * formatted. `snippet-format.test.ts` checks each generator against Prettier.
 */

const WIDTH = 100;
const IDENTIFIER = /^[A-Za-z_$][\w$]*$/;

/** Where a literal sits on its line: its start column, the line's indent, and what follows it. */
export interface LiteralPosition {
  readonly column: number;
  readonly indent: number;
  /** Characters after the literal on the same line, e.g. 2 for `),`. */
  readonly tail?: number;
}

const keyOf = (key: string) => (IDENTIFIER.test(key) ? key : JSON.stringify(key));

function inline(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "undefined";
  if (Array.isArray(value)) return `[${value.map(inline).join(", ")}]`;
  const entries = Object.entries(value);
  return entries.length === 0
    ? "{}"
    : `{ ${entries.map(([key, item]) => `${keyOf(key)}: ${inline(item)}`).join(", ")} }`;
}

/**
 * A JSON value as a JavaScript literal: identifier keys unquoted, on one line
 * when it fits, else one entry per line with trailing commas.
 */
export function jsLiteral(value: unknown, position: LiteralPosition): string {
  const flat = inline(value);
  if (
    value === null ||
    typeof value !== "object" ||
    position.column + flat.length + (position.tail ?? 0) <= WIDTH
  )
    return flat;
  const inner = position.indent + 2;
  const pad = " ".repeat(inner);
  const lines = Array.isArray(value)
    ? value.map((item) => `${pad}${jsLiteral(item, { column: inner, indent: inner, tail: 1 })},`)
    : Object.entries(value).map(([key, item]) => {
        const prefix = `${keyOf(key)}: `;
        return `${pad}${prefix}${jsLiteral(item, { column: inner + prefix.length, indent: inner, tail: 1 })},`;
      });
  const [open, close] = Array.isArray(value) ? ["[", "]"] : ["{", "}"];
  return `${open}\n${lines.join("\n")}\n${" ".repeat(position.indent)}${close}`;
}

/** `const name = "value";`, breaking after `=` when the line would be too long. */
export function constString(name: string, value: string, indent = 0) {
  const pad = " ".repeat(indent);
  const line = `${pad}const ${name} = ${JSON.stringify(value)};`;
  return line.length <= WIDTH ? line : `${pad}const ${name} =\n${pad}  ${JSON.stringify(value)};`;
}
