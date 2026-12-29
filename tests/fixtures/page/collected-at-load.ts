import { bench } from "repset";

/** References to objects nothing else reaches. */
const refs = Array.from({ length: 100 }, () => new WeakRef({}));

await globalThis.gc?.({ execution: "async" });

const alive = refs.filter((ref) => ref.deref() !== undefined).length;

bench(`alive-${String(alive)}`, () => alive);
