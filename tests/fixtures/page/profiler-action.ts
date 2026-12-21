import { bench } from "repset";

// Asks the heap profiler the parent exposes for an action it does not take, as a page could.
const profiler: unknown = Reflect.get(globalThis, "repsetHeapProfiler");
if (typeof profiler === "function") await Reflect.apply(profiler, globalThis, ["banana"]);

bench("apple", () => 1);
