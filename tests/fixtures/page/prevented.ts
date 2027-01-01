import { bench } from "repset";

/** The page's `addEventListener`, declared here because the project's types hold no DOM library. */
declare function addEventListener(
  type: string,
  listener: (event: Event) => void,
  options?: { once: boolean },
): void;

/** Prevents the page's next event of `type`, as a page that handles its own errors does. */
function preventNext(type: string): void {
  addEventListener(
    type,
    (event) => {
      event.preventDefault();
    },
    { once: true },
  );
}

/** Throws an error of `message` from a timer, where nothing catches it. */
function throwLater(message: string): void {
  setTimeout(() => {
    throw new Error(message);
  }, 0);
}

bench("rejection", () => {
  preventNext("unhandledrejection");
  void Promise.reject(new Error("melon"));
});

bench("timer", () => {
  preventNext("error");
  throwLater("melon");
});

bench("second", () => {
  preventNext("error");
  throwLater("melon");
  throwLater("lime");
});
