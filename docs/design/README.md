# Design

Why repset measures the way it does. Each document walks through one part of repset, one decision at
a time: what the code does and why. Where they apply, it also says what was tried instead and when
to measure again.

| Document                | What it covers                                                                       |
| ----------------------- | ------------------------------------------------------------------------------------ |
| [Timing](timing.md)     | How a child times one case, from the clock probe to the checks that keep it honest   |
| [Contests](contests.md) | How repset tells contenders apart: repetitions, the test, the floor, the defaults    |
| [Memory](memory.md)     | How `--measure memory` reads the heap bytes one call allocates, and what it promises |

When you change the code a decision describes, update the decision in the same commit, with the
measurement behind the change.

## Why repset exists

No JavaScript benchmark library met the requirements repset was built for. Most wrap the body in
code that changes how the engine compiles it, and in-process tools read each benchmark after
whatever ran before it. The [vision](../../VISION.md#problem) shows the numbers. These documents
explain how repset avoids both, and what that costs.

## Where the numbers come from

The figures come from measurements run while repset was built, mostly on one Apple M2 Max with Node
26 and Bun 1.4. Contests were also checked on a GitHub-hosted runner, and the timing gate was
calibrated on GitHub's AMD EPYC runners. Each measurement ran one process at a time. Comparisons ran
in alternating back-to-back pairs, or with the order of the variants rotated each round. Apart from
the runs meant to test noise, on a shared runner or under deliberate load, nothing else CPU-heavy
ran alongside.

Two limits apply throughout:

- **One machine.** Another CPU can move a figure, as the timing gate's calibration shows across
  runner models. A decision's reasoning holds; its exact numbers may not.
- **Memory figures belong to one V8.** Page sizes, the pass's own bytes and the small-integer range
  are Node 26's. A Node release that changes them can move every memory figure.

## Not yet measured

These figures and rules appear in a record with no measurement behind them. Each keeps its record
until a measurement backs it or replaces it.

- [Timing #4](timing.md#4-a-sample-spans-at-least-200-clock-steps): the count of 200 clock steps was
  never swept.
- [Timing #10](timing.md#10-the-collection-is-a-minor-one-then-a-full-one): no recorded measurement
  shows a body reading 2.3 times slower after a full collection alone.
- [Timing #12](timing.md#12-the-body-runs-first-and-the-empty-run-has-loops-of-its-own): no recorded
  measurement shows the 78 % slowdown or the empty body reading six times slow.
- [Contests #4](contests.md#4-an-exact-signed-rank-test): no recorded measurement backs the judging
  times of 0.1 s at 200 repetitions and 7 s at 800.
- [Memory #4](memory.md#4-a-forced-collection-before-every-sample): no recorded measurement shows
  the pass halving its calls from 64 to 16 without the collection.
- [Memory #5](memory.md#5-64-calls-per-sample-with-no-warmup-calls): no sweep has started the pass
  under 64 calls since the empty-body subtraction was added.
- [Memory #12](memory.md#12-within-8-bytes-per-call-or-02--of-the-bodys-size): no test pins the 0.2
  % fraction.
