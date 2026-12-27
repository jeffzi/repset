export const fruit = "pear";

setTimeout(() => {
  throw new Error("lime");
}, 0);

throw new Error("pear");
