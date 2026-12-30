// The timing accuracy check's bench file. Each body registers twice: its repset case, which repset's
// side measures, and its baseline case, which the check runs as a `once` request on repset's own
// child entry, `dist/child.js`. A WebKit page takes its baseline reading through `readWhileLoading`
// instead of the baseline case. Both sides' processes load this one file; the check's header,
// `scripts/timing-checks/accuracy.ts`, lists how they differ.
//
// `bench` and the loop's helpers come from the built entry, so a child loads one copy of repset, the
// built one, as a user's child does.
import { bench } from "../../dist/index.js";
import { exposedGc } from "../../dist/measure/measure.js";
import { WARMUP_MIN_MS, WARMUP_MIN_SAMPLES } from "../../dist/measure/sampler.js";
import { summarize } from "../../dist/measure/statistics.js";
import {
  BASELINE_CALLS_VAR,
  BASELINE_SAMPLES_VAR,
  BODIES,
  BODY_NAMES,
  type BodyName,
  baselineName,
  benchName,
  buildState,
  positionSum,
  type State,
} from "./accuracy-bodies.ts";

declare global {
  /** Holds the moved positions after timing, so no engine treats the body's work as dead. */
  var benchSink: number | undefined;
}

/** The part of Bun's `bun:jsc` module the baseline uses. */
interface BunJsc {
  readonly noInline: (fn: (...args: never[]) => unknown) => void;
}

/** Whether `value` holds a `noInline` function, as Bun's `bun:jsc` module does. */
function isBunJsc(value: object | undefined): value is BunJsc {
  return value !== undefined && "noInline" in value && typeof value.noInline === "function";
}

/**
 * Reads one of the baseline's counts from the environment, as repset reads a count: decimal digits
 * only. It keeps its own copy of that rule, since importing repset's command-line module would load
 * it into the baseline's child (timing record 20).
 *
 * @param name - The environment variable that holds the count.
 * @returns The count.
 * @throws Error naming `name` and its value when the variable is missing or not decimal digits
 *   naming a safe integer of 1 or more.
 */
export function countFromEnv(name: string): number {
  const text = process.env[name];
  const count = text !== undefined && /^\d+$/u.test(text) ? Number(text) : Number.NaN;
  if (!Number.isSafeInteger(count) || count < 1) {
    throw new Error(`${name} must be a whole number of 1 or more, got ${JSON.stringify(text)}`);
  }
  return count;
}

/**
 * Runs a minor collection, then a full one, as repset does before its timed samples.
 *
 * The baseline runs its own copy of repset's `collectGarbage`, never the import: the check compares
 * repset with this loop, so a change to how repset collects must move repset's reading alone.
 *
 * @param gc - The engine's exposed collector.
 * @throws Whatever the collector throws, unwrapped.
 */
function collectGarbage(gc: NodeJS.GCFunction): void {
  gc({ type: "minor" });
  gc();
}

/**
 * Times `calls` consecutive calls of `body` on `state` between one pair of clock reads.
 *
 * This is the baseline's own copy of the shape repset's sampler times each sample in, never an
 * import of it: the check compares repset with this loop, so a change to repset's sample function
 * must move repset's reading alone.
 *
 * @param body - The body to time.
 * @param state - The points the body moves.
 * @param calls - Calls in this sample.
 * @returns The span, in milliseconds.
 * @throws Whatever the body throws, unwrapped.
 */
function timeSample(body: (state: State) => void, state: State, calls: number): number {
  const start = performance.now();
  for (let call = 0; call < calls; call++) body(state);
  return performance.now() - start;
}

/**
 * Warms `body` in a page, each batch through one call of `timeSample`, until both repset's warmup
 * time and its warmup batch floor have passed.
 *
 * @param body - The body to warm.
 * @param state - The points the body moves.
 * @param calls - The calls per batch.
 * @throws Whatever the body throws, unwrapped.
 */
function warmInPage(body: (state: State) => void, state: State, calls: number): void {
  const warmEnd = performance.now() + WARMUP_MIN_MS;
  let warmed = 0;
  while (warmed < WARMUP_MIN_SAMPLES || performance.now() < warmEnd) {
    timeSample(body, state, calls);
    warmed += 1;
  }
}

/**
 * Times `body` in a page, each sample through one call of `timeSample`: with both loops in one call,
 * an engine compiles the timed loop apart from repset's.
 *
 * @param body - The body to time.
 * @param state - The points the body moves.
 * @param counts - The calls per sample and the sample count.
 * @returns Each timed sample's span, in milliseconds.
 * @throws Whatever the body throws, unwrapped.
 */
function timedInPage(
  body: (state: State) => void,
  state: State,
  counts: { readonly calls: number; readonly samples: number },
): Float64Array {
  const spans = new Float64Array(counts.samples);
  for (let sample = 0; sample < counts.samples; sample++) {
    spans[sample] = timeSample(body, state, counts.calls);
  }
  return spans;
}

/**
 * Warms `body` in a Chromium page, collects once, then times the samples.
 *
 * @param body - The body to time.
 * @param state - The points the body moves.
 * @param counts - The calls per sample and the sample count.
 * @param gc - The engine's exposed collector.
 * @returns Each timed sample's span, in milliseconds.
 * @throws Whatever the collector or the body throws, unwrapped.
 */
function pageSpans(
  body: (state: State) => void,
  state: State,
  counts: { readonly calls: number; readonly samples: number },
  gc: NodeJS.GCFunction,
): Float64Array {
  warmInPage(body, state, counts.calls);
  collectGarbage(gc);
  return timedInPage(body, state, counts);
}

/**
 * Warms `body` in a page whose collector answers later, as a WebKit page's does, waits until one
 * collection has answered, then times the samples. It asks for no minor collection first: WebKit
 * has none.
 *
 * @param body - The body to time.
 * @param state - The points the body moves.
 * @param counts - The calls per sample and the sample count.
 * @param collect - Asks for a full collection, and returns a promise that resolves once it has run.
 * @returns Each timed sample's span, in milliseconds.
 * @throws Whatever the collection rejects with or the body throws, unwrapped.
 */
export async function awaitedPageSpans(
  body: (state: State) => void,
  state: State,
  counts: { readonly calls: number; readonly samples: number },
  collect: () => unknown,
): Promise<Float64Array> {
  warmInPage(body, state, counts.calls);
  await collect();
  return timedInPage(body, state, counts);
}

/**
 * Keeps the moved positions from being dead, then prints `{"median": <ns per call>}` on stdout.
 *
 * @param spans - Each timed sample's span, in milliseconds.
 * @param calls - Calls in each sample.
 * @param state - The points the body moved.
 * @throws RangeError when `spans` is empty.
 */
function printMedian(spans: Float64Array, calls: number, state: State): void {
  globalThis.benchSink = positionSum(state);
  const { median } = summarize(spans, calls);
  process.stdout.write(`${JSON.stringify({ median })}\n`);
}

/**
 * Times `body` in a bare loop and prints `{"median": <ns per call>}` on stdout.
 *
 * It warms the body with the timed loop's own batches until both repset's warmup time and warmup
 * batch floor have passed, collects once, then times the samples. Under Node and Bun both loops
 * stay inline here, since a helper around the inner loop changes the code the body call runs
 * inside. In a Chromium page each batch and sample instead runs through `timeSample`, called once
 * per sample, as repset's sampler runs it: in one call that held both loops, V8's Maglev OSR code
 * inlined the body into the timed loop and read about 30 % slower than repset (timing record 23).
 * Under Bun it keeps the body out of line with `bun:jsc`'s `noInline`, loaded here and never
 * through repset, so a repset that stops keeping its body out of line moves repset's reading
 * alone; under Node it applies nothing.
 *
 * @param body - The body to time.
 * @param state - The points the body moves.
 * @throws Error naming the variable when a count in the environment is missing or not a positive
 *   integer.
 * @throws Error when Bun is running and `bun:jsc` holds no `noInline` function.
 * @throws MeasureError when the process was started without an exposed collector.
 * @throws Whatever the collector or the body throws, unwrapped.
 */
// fallow-ignore-next-line complexity -- Node and Bun keep both loops inline; a Chromium page times each sample through timeSample instead, since V8's Maglev OSR inlined the body into a single-call timed loop
function timeBare(body: (state: State) => void, state: State): void {
  const calls = countFromEnv(BASELINE_CALLS_VAR);
  const samples = countFromEnv(BASELINE_SAMPLES_VAR);
  const gc = exposedGc();
  if ("document" in globalThis) {
    printMedian(pageSpans(body, state, { calls, samples }, gc), calls, state);
    return;
  }
  if ("Bun" in globalThis) {
    // A case's `fn` returns synchronously, so `bun:jsc` loads here without `await import`.
    const jsc = process.getBuiltinModule("bun:jsc");
    if (!isBunJsc(jsc)) throw new Error("bun:jsc holds no noInline function");
    jsc.noInline(body);
  }
  const warmEnd = performance.now() + WARMUP_MIN_MS;
  let warmed = 0;
  while (warmed < WARMUP_MIN_SAMPLES || performance.now() < warmEnd) {
    for (let call = 0; call < calls; call++) body(state);
    warmed += 1;
  }
  collectGarbage(gc);
  const spans = new Float64Array(samples);
  for (let sample = 0; sample < samples; sample++) {
    const start = performance.now();
    for (let call = 0; call < calls; call++) body(state);
    spans[sample] = performance.now() - start;
  }
  printMedian(spans, calls, state);
}

/**
 * Takes a WebKit page's baseline reading while the page loads its module, and prints it as
 * `timeBare` does. A case's `fn` returns synchronously, so it cannot wait for WebKit's collection.
 *
 * It then registers the case the page's `once` request runs: one that does nothing, so the request
 * answers once the reading is printed.
 *
 * @param name - The body to time.
 * @param caseName - The name of the case the `once` request runs.
 * @throws Error naming the variable when a count in the environment is missing or not a positive
 *   integer.
 * @throws MeasureError when the page has no exposed collector.
 * @throws TypeError when `bench` refuses `caseName`, such as a name the file already registered.
 * @throws Whatever the collection rejects with or the body throws, unwrapped.
 */
export async function readWhileLoading(name: BodyName, caseName: string): Promise<void> {
  const calls = countFromEnv(BASELINE_CALLS_VAR);
  const samples = countFromEnv(BASELINE_SAMPLES_VAR);
  const state = buildState();
  const spans = await awaitedPageSpans(BODIES[name], state, { calls, samples }, exposedGc());
  printMedian(spans, calls, state);
  bench(caseName, () => undefined);
}

for (const name of BODY_NAMES) {
  const body = BODIES[name];
  bench(benchName(name), { setup: buildState, fn: body });
  bench(baselineName(name), {
    setup: buildState,
    fn: (state) => {
      timeBare(body, state);
    },
  });
}
