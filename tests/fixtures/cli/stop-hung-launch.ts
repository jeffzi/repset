// Makes the browser the command launches hang, then stops the command as Ctrl-C does. Windows cannot
// send a process a SIGINT it can handle, so the signal is emitted here.

import { interceptBrowsers } from "../../hung-browser.ts";

interceptBrowsers(
  () => {
    process.emit("SIGINT", "SIGINT");
  },
  { hang: true },
);
