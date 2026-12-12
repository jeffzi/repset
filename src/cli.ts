#!/usr/bin/env node
// The only static import: an old runtime fails to load the other modules, and a failed static
// import would end the process before the check below can say why.
import { unsupportedVersion, versionStanding } from "./supported-versions.js";

const starting = process.versions["bun"] === undefined ? "node" : "bun";
const startingVersion = process.versions[starting] ?? "";
if (versionStanding(starting, startingVersion) === "older") {
  const message = unsupportedVersion(starting, startingVersion, process.execPath);
  process.stderr.write(`repset: ${message}\n`);
  // The code of every run that ends before a case runs.
  process.exitCode = 2;
} else {
  await runCommand();
}

/** Runs the command on this process's arguments and sets its exit code, reporting a crash on stderr. */
async function runCommand(): Promise<void> {
  const [{ release }, command, { runningRuntime }, { packageVersion }] = await Promise.all([
    import("node:os"),
    import("./cli/command.js"),
    import("./measure/runtime.js"),
    import("./run.js"),
  ]);
  const args = process.argv.slice(2);
  try {
    process.exitCode = await command.main(args);
  } catch (error) {
    // The crash report names the version as unknown rather than replace the crash with this failure.
    const version = await packageVersion().catch(() => undefined);
    const report = command.crashReport(error, {
      version,
      os: `${process.platform} ${release()} ${process.arch}`,
      runtime: command.runtimeLabel(runningRuntime(), process.versions),
      color: command.streamColors(args, process.stdout, process.stderr).stderr,
    });
    process.stderr.write(report);
    // The code Node exits with on an uncaught error.
    process.exitCode = 1;
  }
}
