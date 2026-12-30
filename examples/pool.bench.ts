// Scenario: give back what a call took, with `teardown`.
//
// A game loop often takes objects from a pool instead of allocating them. This contest compares the
// two. A pool drains as calls take from it, so without `teardown` every later call would find it
// empty and time allocation instead. Here `setup` hands each call empty lists, `fn` fills one, and
// `teardown` returns the vectors `pool` took, off the clock. `allocate` takes none, so after its
// calls `teardown` has nothing to return.
//
// A pool's payoff is the bytes it saves, so measure memory as well as time. repset reads memory on
// Node and in Chromium; Bun and WebKit tables show times alone. `repset.config.ts` here already asks
// for both measures; in a project whose config does not, add the flag:
//
//   npx repset pool.bench.ts --measure time,memory
import { bench } from "repset";

const VECTORS_PER_CALL = 100;

interface Vector {
  x: number;
  y: number;
}

/** The empty lists a call starts from: each contender fills its own. */
interface VectorLists {
  readonly allocated: Vector[];
  readonly taken: Vector[];
}

/** The pool: the vectors no call is using. */
const free: Vector[] = [];

/** A vector set to `(x, y)`, taken from the pool, or allocated when the pool is empty. */
function acquire(x: number, y: number): Vector {
  const vector = free.pop() ?? { x: 0, y: 0 };
  vector.x = x;
  vector.y = y;
  return vector;
}

bench("vectors", {
  setup: (): VectorLists => ({ allocated: [], taken: [] }),
  fn: {
    allocate: ({ allocated }) => {
      for (let index = 0; index < VECTORS_PER_CALL; index++) {
        allocated.push({ x: index, y: -index });
      }
    },
    pool: ({ taken }) => {
      for (let index = 0; index < VECTORS_PER_CALL; index++) {
        taken.push(acquire(index, -index));
      }
    },
  },
  teardown: ({ taken }) => {
    free.push(...taken);
  },
  setupPerCall: true,
});
