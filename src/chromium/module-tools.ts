import type { parse } from "es-module-lexer";
import type { moduleResolve } from "import-meta-resolve";

/** What the page server reads and rewrites a module with. */
export interface ModuleTools {
  readonly parse: typeof parse;
  readonly moduleResolve: typeof moduleResolve;
  readonly strip: (code: string) => string;
}

let loadedTools: Promise<ModuleTools> | undefined;

/** The lexer, the resolver and the type stripper, loaded once, on the first server a run starts. */
export async function moduleTools(): Promise<ModuleTools> {
  loadedTools ??= loadTools();
  return loadedTools;
}

async function loadTools(): Promise<ModuleTools> {
  const [lexer, resolver, nodeModule] = await Promise.all([
    import("es-module-lexer"),
    import("import-meta-resolve"),
    import("node:module"),
  ]);
  await lexer.init();
  const strip = (code: string): string => nodeModule.stripTypeScriptTypes(code);
  withoutStripWarning(() => strip(""));
  return { parse: lexer.parse, moduleResolve: resolver.moduleResolve, strip };
}

/**
 * Runs `run` with the experimental warning of `stripTypeScriptTypes` dropped, every other warning
 * passed on. Node prints that warning on the first call in a process, so a first call made here keeps
 * it off repset's stderr for good.
 *
 * @param run - The function to run while the warning is dropped.
 * @throws Whatever `run` throws, once `process.emitWarning` is restored.
 */
function withoutStripWarning(run: () => void): void {
  const emitWarning = process.emitWarning.bind(process);
  process.emitWarning = (warning: string | Error, ...rest: unknown[]): void => {
    const isStripWarning =
      typeof warning === "string" &&
      warning.startsWith("stripTypeScriptTypes ") &&
      rest[0] === "ExperimentalWarning";
    if (!isStripWarning) Reflect.apply(emitWarning, process, [warning, ...rest]);
  };
  try {
    run();
  } finally {
    process.emitWarning = emitWarning;
  }
}
