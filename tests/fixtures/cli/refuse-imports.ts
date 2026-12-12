// Fails every import of the built entry but the version check's, as an old runtime fails the
// import of a module that names what it lacks.

import { registerHooks } from "node:module";

registerHooks({
  resolve(specifier, context, nextResolve) {
    const fromEntry = context.parentURL?.endsWith("/dist/cli.js") === true;
    if (fromEntry && specifier !== "./supported-versions.js") {
      throw new Error(`the entry imported ${specifier}`);
    }
    return nextResolve(specifier, context);
  },
});
