/** The `@name` being typed just before the caret, if any. */
export function mentionQuery(text: string, caret: number): { start: number; query: string } | null {
  const match = /(^|\s)@([A-Za-z0-9_]*)$/.exec(text.slice(0, caret));
  if (!match) return null;
  return { start: caret - match[2]!.length - 1, query: match[2]! };
}

/** Names matching what was typed, prefix matches first, without those already picked. */
export function mentionSuggestions(
  options: readonly string[],
  query: string,
  picked: readonly string[],
  limit = 8,
) {
  const needle = query.toLowerCase();
  const open = options.filter((name) => !picked.includes(name));
  const prefix = open.filter((name) => name.toLowerCase().startsWith(needle));
  const inside = open.filter(
    (name) => !name.toLowerCase().startsWith(needle) && name.toLowerCase().includes(needle),
  );
  return [...prefix, ...inside].slice(0, limit);
}

/** The text with the typed `@query` completed to `@name `, and where the caret goes. */
export function withMention(text: string, start: number, caret: number, name: string) {
  const token = `@${name}`;
  const rest = text.slice(caret);
  const insert = rest.startsWith(" ") ? token : `${token} `;
  return { text: text.slice(0, start) + insert + rest, caret: start + insert.length };
}

const TOKEN = /(^|\s)@([A-Za-z_][A-Za-z0-9_]*)(?=$|[\s.,;:!?)])/g;

/** Datasets the text @mentions, in order, once each. */
export function mentionedIn(text: string, options: readonly string[]) {
  const found: string[] = [];
  for (const match of text.matchAll(TOKEN)) {
    const name = match[2]!;
    if (options.includes(name) && !found.includes(name)) found.push(name);
  }
  return found;
}

/** The text without `@name`, and without the space it leaves. */
export function withoutMention(text: string, name: string) {
  return text
    .replace(new RegExp(`(^|\\s)@${name}(?=$|[\\s.,;:!?)])\\s?`, "g"), "$1")
    .replace(/\s+$/, (end) => (text.endsWith(" ") ? end : ""));
}

/** Splits text into plain runs and the @mentions it names, for highlighting. */
export function mentionParts(text: string, names: readonly string[]) {
  const parts: { text: string; mention: boolean }[] = [];
  let at = 0;
  for (const match of text.matchAll(TOKEN)) {
    if (!names.includes(match[2]!)) continue;
    const start = match.index + match[1]!.length;
    if (start > at) parts.push({ text: text.slice(at, start), mention: false });
    parts.push({ text: `@${match[2]}`, mention: true });
    at = start + match[2]!.length + 1;
  }
  if (at < text.length) parts.push({ text: text.slice(at), mention: false });
  return parts;
}
