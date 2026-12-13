#!/usr/bin/env node
// The only static import: an old runtime fails to load the other modules, and a failed static
// import would end the process before the check below can say why.
import { unsupportedVersion, versionStanding } from "./supported-versions.js";

/** The code of a run refused for a setup the person can fix, such as a wrong option or config. */
const REFUSED = 2;

/** The code Node exits with on an uncaught error. */
const FAILED = 1;

/** The code a shell reports for a process that `SIGPIPE` ended: 128 plus the signal's number, 13. */
const CLOSED_PIPE = 141;

const runtime = process.versions["bun"] === undefined ? "node" : "bun";
const runtimeVersion = process.versions[runtime] ?? "";
const refused = versionStanding(runtime, runtimeVersion) === "older";
// Exits rather than waits for the process to end by itself: a config file can leave a timer or a
// connection open.
process.exit(refused ? await refuse() : await runCommand());

/**
 * Says on stderr that the runtime is too old. It runs on that runtime, so it holds no syntax or
 * built-in newer than Node 14.8.
 *
 * @returns The code to exit with, once the write is done: 2 when the message is written, 141 when
 *   stderr's reader went away, and 1 when the write failed otherwise.
 */
async function refuse(): Promise<number> {
  const message = unsupportedVersion(runtime, runtimeVersion, process.execPath);
  const failure = await writeToStderr(`repset: ${message}\n`);
  if (failure === undefined) return REFUSED;
  // Windows can report a reader that went away as the end of the file.
  return failure.code === "EPIPE" || failure.code === "EOF" ? CLOSED_PIPE : FAILED;
}

/**
 * Writes to stderr and waits for the write to end.
 *
 * @param text - What to write.
 * @returns The error the write failed with, or `undefined` when all of `text` is written.
 */
function writeToStderr(text: string): Promise<NodeJS.ErrnoException | undefined> {
  return new Promise((done) => {
    // A failed stream emits its error besides passing it to the write's callback, and an error event
    // with no listener crashes the process.
    process.stderr.on("error", done);
    process.stderr.write(text, (error) => {
      done(error ?? undefined);
    });
  });
}

/**
 * Runs the command on this process's arguments, reporting a crash on stderr.
 *
 * @returns The code to exit with, once every write to stdout and stderr is done: the command's own,
 *   or 1 when it crashed, even when the crash report could not be written.
 * @throws {Error} An error loading one of the command's modules.
 */
async function runCommand(): Promise<number> {
  const [{ release }, command, { packageVersion }] = await Promise.all([
    import("node:os"),
    import("./cli/command.js"),
    import("./run.js"),
  ]);
  const args = process.argv.slice(2);
  try {
    return await command.main(args);
  } catch (error) {
    // The crash report names the version as unknown rather than replace the crash with this failure.
    const version = await packageVersion().catch(() => undefined);
    const report = command.crashReport(error, {
      version,
      os: `${process.platform} ${release()} ${process.arch}`,
      runtime: `${runtime} ${runtimeVersion}`,
      color: command.streamColors(args, process.stdout, process.stderr).stderr,
    });
    await writeToStderr(report);
    return FAILED;
  }
}
