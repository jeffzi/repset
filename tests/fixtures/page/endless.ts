import { bench } from "repset";

let spins = 0;

bench("loop", () => {
  for (;;) spins += 1;
});
