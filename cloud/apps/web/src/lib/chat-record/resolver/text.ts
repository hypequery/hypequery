/**
 * Word handling for the resolver: tokens, a small built-in stemmer
 * (plurals and the common -ing/-ed endings, no dependency) and stopwords.
 * Lexical on purpose: a match can be explained ("matched the synonym ARR").
 */

/** Words that carry no meaning of their own in a data question. */
export const STOPWORDS: ReadonlySet<string> = new Set(
  (
    "a an and are as at be by can could did do does for from give get had has have how i in is " +
    "it its me my of on or our over per please show so than that the their them then there these " +
    "they this those to us was we were what when where which who why will with would you your " +
    "all any each every much many tell list find see vs versus between across against into"
  ).split(" "),
);

export type Token = { readonly word: string; readonly start: number; readonly end: number };

/** Lowercase words and numbers with their character spans in the original text. */
export function tokenize(text: string): Token[] {
  const tokens: Token[] = [];
  for (const match of text.matchAll(/[\p{L}\p{N}]+(?:['’][\p{L}]+)?/gu)) {
    const start = match.index ?? 0;
    tokens.push({ word: match[0].toLocaleLowerCase(), start, end: start + match[0].length });
  }
  return tokens;
}

/** A name as the index keys it: lowercase, `_`, `-` and `.` as spaces, single-spaced. */
export const normalName = (name: string) =>
  name
    .toLocaleLowerCase()
    .replace(/[_\-.]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();

/** One word's stem: enough to make "orders" meet "order" and "refunded" meet "refund". */
export function stem(word: string): string {
  let w = word.toLocaleLowerCase().replace(/['’]s$/, "");
  if (w.length <= 3) return w;
  if (w.endsWith("ies") && w.length > 4) return `${w.slice(0, -3)}y`;
  if (w.endsWith("sses")) return w.slice(0, -2);
  if (w.endsWith("ing") && w.length > 5) w = w.slice(0, -3);
  else if (w.endsWith("ed") && w.length > 4) w = w.slice(0, -2);
  else if (w.endsWith("es") && /(?:ch|sh|x|z|ss)es$/.test(w)) w = w.slice(0, -2);
  else if (w.endsWith("s") && !w.endsWith("ss") && !w.endsWith("us") && !w.endsWith("is"))
    w = w.slice(0, -1);
  // "shipping" → "shipp" → "ship"; "refunded" → "refund".
  if (/([b-df-hj-np-tv-z])\1$/.test(w) && !/(ll|ss|zz)$/.test(w)) w = w.slice(0, -1);
  return w;
}

/** A phrase's stemmed form, word order kept. */
export const stemmed = (text: string) =>
  normalName(text).split(" ").filter(Boolean).map(stem).join(" ");

/** The content words of a text, stemmed, for word-overlap matching. */
export const contentStems = (text: string): Set<string> =>
  new Set(
    tokenize(text)
      .map((token) => token.word)
      .filter((word) => !STOPWORDS.has(word) && word.length > 1)
      .map(stem),
  );

/** Share of `a`'s words also in `b`, 0–1. */
export function overlap(a: ReadonlySet<string>, b: ReadonlySet<string>) {
  if (a.size === 0) return 0;
  let shared = 0;
  for (const word of a) if (b.has(word)) shared += 1;
  return shared / a.size;
}

/** Words both sets hold over words either holds (Jaccard), 0–1. */
export function similarity(a: ReadonlySet<string>, b: ReadonlySet<string>) {
  const union = new Set([...a, ...b]);
  if (union.size === 0) return 0;
  let shared = 0;
  for (const word of a) if (b.has(word)) shared += 1;
  return shared / union.size;
}
