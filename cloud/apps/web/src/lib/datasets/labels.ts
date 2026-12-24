export function humanizeDatasetName(name: string) {
  const readable = name.replace(/[_-]+/g, " ");
  return readable.replace(/^\p{L}/u, (letter) => letter.toLocaleUpperCase());
}
