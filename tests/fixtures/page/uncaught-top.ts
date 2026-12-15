import { bench } from "repset";

bench("apple", () => 1);

setTimeout(() => {
  throw new Error("grape");
}, 0);
