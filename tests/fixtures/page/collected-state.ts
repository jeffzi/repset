import { bench } from "repset";

/** Numbers the body sums, so it costs well above an empty body while allocating nothing. */
const VALUES: readonly number[] = Array.from({ length: 512 }, (_, index) => index);

// The state is references to objects nothing else reaches: the teardown counts the ones no
// collection has taken since the setup.
bench("apple", {
  setup: () => Array.from({ length: 100 }, () => new WeakRef({})),
  fn: () => {
    let total = 0;
    for (const value of VALUES) total += value;
    return total;
  },
  teardown: (refs) => {
    const alive = refs.filter((ref) => ref.deref() !== undefined).length;
    // oxlint-disable-next-line no-console -- printing is what the test checks
    console.log(`alive ${String(alive)}`);
  },
});
