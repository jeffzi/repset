import { bench } from "repset";

let asked = false;

// Asks the heap profiler the parent exposes for an action it does not take, as a page could, and
// leaves the refusal uncaught. The profiler is in the page only during the memory pass, so the body
// asks, on its first call.
bench("apple", () => {
  const profiler: unknown = Reflect.get(globalThis, "repsetHeapProfiler");
  if (!asked && typeof profiler === "function") {
    asked = true;
    void Reflect.apply(profiler, globalThis, ["banana"]);
  }
  return 1;
});
