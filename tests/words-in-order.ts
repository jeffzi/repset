/** Escapes `text` so a RegExp matches it literally. */
export function escapedPattern(text: string): string {
  return text.replaceAll(/[$()*+.?[\\\]^{|}]/gu, String.raw`\$&`);
}

/** Matches a line that inserts each of `pieces` as whole words, in order. */
export function wordsInOrder(...pieces: readonly (number | string)[]): RegExp {
  const words = pieces.map((piece) => escapedPattern(String(piece)));
  return new RegExp(String.raw`\b${words.join(String.raw`\b.*\b`)}\b`, "u");
}
