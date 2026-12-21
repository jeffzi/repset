/** The 1-based line and column of the first `marker` in `code`, as a stack names them; throws when `code` holds none. */
export function positionIn(code: string, marker: string): { line: number; column: number } {
  const index = code.indexOf(marker);
  if (index === -1) throw new Error(`no ${marker} in ${code}`);
  const before = code.slice(0, index).split("\n");
  return { line: before.length, column: (before.at(-1)?.length ?? 0) + 1 };
}
