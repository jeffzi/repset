// The calls per sample the memory pass starts at. `REPSET_START` must stay equal to `PASS_CALLS` in
// `src/child.ts`, or the `repset` variant no longer runs repset's own pass.

/** The calls per sample repset's own pass starts at, which `collection` starts both variants at. */
export const REPSET_START = 64;

/** A start `start` takes: a whole number of 1 or more, without a leading zero. */
export const START = /^[1-9]\d*$/u;
