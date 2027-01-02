import { bench } from "../../../src/bench.js";

/** The page's `dispatchEvent`, which a test installs on `globalThis` on Node. */
declare function dispatchEvent(event: Event): boolean;

/** The page's `addEventListener`, which a test installs on `globalThis` on Node. */
declare function addEventListener(
  type: string,
  listener: (event: Event) => void,
  options?: { once: boolean },
): void;

/** Dispatches on `globalThis`, from a timer, an event of `type` carrying `fields`, as a page reports what nothing caught. */
function reportLater(type: string, fields: object): void {
  setTimeout(() => {
    dispatchEvent(Object.assign(new Event(type, { cancelable: true }), fields));
  }, 0);
}

bench("error", () => {
  reportLater("error", { error: new Error("melon"), message: "plum" });
});

bench("message", () => {
  reportLater("error", { error: null, message: "ResizeObserver loop" });
});

bench("blank", () => {
  reportLater("error", { error: null, message: "" });
});

bench("rejection", () => {
  reportLater("unhandledrejection", { reason: undefined });
});

bench("fn", () => {
  reportLater("error", { error: new Error("lime") });
  throw new Error("kiwi");
});

bench("prevented", () => {
  addEventListener("error", (event) => {
    event.preventDefault();
  });
  reportLater("error", { error: new Error("melon") });
});

bench("prevented-first", () => {
  addEventListener(
    "error",
    (event) => {
      event.preventDefault();
    },
    { once: true },
  );
  reportLater("error", { error: new Error("melon") });
  reportLater("error", { error: new Error("lime") });
  reportLater("error", { error: new Error("plum") });
});
