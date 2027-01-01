import { bench } from "repset";

bench("timer", () => {
  setTimeout(() => {
    throw new Error("melon");
  }, 0);
});
