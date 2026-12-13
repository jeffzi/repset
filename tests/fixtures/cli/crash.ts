// Crashes the command as it starts, with a timer left open and a message of 300 KB, more than a pipe
// holds.

setInterval(() => undefined, 1000);

process.cwd = () => {
  throw new Error("banana".repeat(50_000));
};
