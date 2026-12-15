import { bench } from "../../../src/bench.js";

/** The page's `dispatchEvent`, which a test installs on `globalThis` on Node. */
declare function dispatchEvent(event: Event): boolean;

/** Dispatches on `globalThis`, from a timer, an event of `type` carrying `value` under `key`, as a page reports what nothing caught. */
function reportLater(type: string, key: string, value: unknown): void {
  setTimeout(() => {
    dispatchEvent(Object.assign(new Event(type), { [key]: value }));
  }, 0);
}

bench("error", () => {
  reportLater("error", "error", new Error("melon"));
});

bench("rejection", () => {
  reportLater("unhandledrejection", "reason", new Error("fig"));
});

bench("fn", () => {
  reportLater("error", "error", new Error("lime"));
  throw new Error("kiwi");
});
