/**
 * The package entry.
 *
 * Every benchmark file imports it inside the process that measures, and one that runs in a browser
 * page has no Node built-ins to load. This module and what it imports at run time load none, and
 * {@link Config} is imported as a type only: its module reads config files.
 */

import type { Config } from "./options.js";

export { type Benchmark, bench } from "./bench.js";
export type { Config } from "./options.js";

/**
 * Types a config file's options; the run checks them when it reads the file.
 *
 * @param config - The options the config file stores.
 * @returns `config` unchanged.
 */
export function defineConfig(config: Config): Config {
  return config;
}
