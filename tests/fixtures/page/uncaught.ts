import { bench } from "repset";

bench("timer", () => {
  setTimeout(() => {
    throw new Error("melon");
  }, 0);
});

bench("rejection", () => {
  void Promise.reject(new Error("fig"));
});
