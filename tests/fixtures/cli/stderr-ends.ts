// Fails every write to stderr with the code Windows can report once the stream's reader is gone.

Object.defineProperty(process.stderr, "write", {
  value: (_text: string, done: (error: Error) => void) => {
    done(Object.assign(new Error("write EOF"), { code: "EOF" }));
  },
});
