interface Pair {
  readonly left: number;
  readonly right: number;
}

type Total = number;

/** The sum of the pair's two sides. */
export function sum(pair: Pair): Total {
  return pair.left + pair.right;
}

const units = ["one"] as const;

export const unit: string = units[0];

export const answer: Total = sum({ left: 1, right: 2 } satisfies Pair);
