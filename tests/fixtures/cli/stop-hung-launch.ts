// Makes the browser the command launches hang, prints its process id on stderr as
// `hung browser <pid>`, then stops the command as Ctrl-C does. Windows cannot send a process a
// SIGINT it can handle, so the signal is emitted here.

import { writeSync } from "node:fs";

import { interceptBrowsers } from "../../hung-browser.ts";

interceptBrowsers(
  ({ pid }) => {
    writeSync(process.stderr.fd, `hung browser ${String(pid)}\n`);
    process.emit("SIGINT");
  },
  { hang: true },
);
