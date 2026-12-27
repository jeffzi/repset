import { bench } from "repset";

bench("sum", {
  setup: () => Array.from({ length: 1000 }, (_, index) => index % 100),
  fn: {
    loop: (numbers) => {
      let total = 0;
      for (const value of numbers) total += value;
      return total;
    },
    reduce: (numbers) => numbers.reduce((total, value) => total + value, 0),
  },
});
