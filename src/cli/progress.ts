import { GRAPHEMES } from "../utils.js";
/**
 * What the command shows on stderr as each child starts: a live line on a terminal, one line per
 * child elsewhere.
 */
import type { Output } from "./command.js";
import { paint, visibleWidth } from "./terminal-text.js";

/** The frames of the live line's indicator, one per tick. */
const FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"] as const;

/** How long each indicator frame shows, in milliseconds. */
const FRAME_MS = 80;

/** Moves the cursor to the start of its row and erases the row. */
const CLEAR_ROW = "\r\x1b[2K";

/** What the command shows on stderr as each child starts. */
export interface Progress {
  /** Starts counting the children of a phase that starts `total` of them. */
  planned(total: number): void;
  /** Lowers the phase's total by `count` children that will no longer start, keeping its started count. */
  dropped(count: number): void;
  /** Shows that the phase's next child starts, doing what `text` says. */
  starting(text: string): void;
  /** Prints `text`, whole lines, above the live line, which shows again beneath it. */
  printing(text: string): void;
  /** Stops the indicator and erases the live line; calling it again does nothing. */
  stop(): void;
}

/** Progress as one line per child, with no count, animation or cursor control. */
function linePerChild(stderr: Output): Progress {
  return {
    planned: () => undefined,
    dropped: () => undefined,
    starting: (text) => {
      stderr.write(`${text}\n`);
    },
    printing: (text) => {
      stderr.write(text);
    },
    stop: () => undefined,
  };
}

/**
 * Progress as one live line on a terminal: `[i/n]`, then what the running child does, behind an
 * animated indicator. The line is cut to the terminal's width, so erasing its row erases all of it.
 * On a terminal that reports no width, or 0 columns as some pseudo-terminals do, the line is uncut.
 * The indicator's timer is unreferenced: it never keeps the process alive.
 *
 * @param stderr - The terminal the line shows on.
 * @param color - Whether `stderr` shows color, which colors the indicator.
 * @returns The progress, showing nothing until the first child starts.
 */
function liveLine(stderr: Output, color: boolean): Progress {
  let total = 0;
  let started = 0;
  let doing = "";
  let frame = 0;
  let timer: ReturnType<typeof setInterval> | undefined;
  const draw = (): void => {
    const width = stderr.columns ?? 0;
    // The last column stays empty: a row filled to it wraps on some terminals.
    let room = width > 0 ? width - 1 : Number.POSITIVE_INFINITY;
    const kept: string[] = [];
    for (const { segment } of GRAPHEMES.segment(
      `${FRAMES[frame]} [${started}/${total}] ${doing}`,
    )) {
      room -= visibleWidth(segment);
      if (room < 0) break;
      kept.push(segment);
    }
    const [indicator = "", ...rest] = kept;
    stderr.write(`${CLEAR_ROW}${paint("green", indicator, color)}${rest.join("")}`);
  };
  return {
    planned: (count) => {
      total = count;
      started = 0;
    },
    dropped: (count) => {
      total -= count;
    },
    starting: (text) => {
      started += 1;
      doing = text;
      timer ??= setInterval(() => {
        frame = (frame + 1) % FRAMES.length;
        draw();
      }, FRAME_MS).unref();
      draw();
    },
    printing: (text) => {
      stderr.write(`${CLEAR_ROW}${text}`);
      draw();
    },
    stop: () => {
      if (timer === undefined) return;
      clearInterval(timer);
      timer = undefined;
      stderr.write(CLEAR_ROW);
    },
  };
}

/** A live line on a terminal stderr whose `TERM` is not `dumb`, one line per child elsewhere. */
export function progressOn(stderr: Output, color: boolean): Progress {
  const live = stderr.isTTY === true && process.env["TERM"] !== "dumb";
  return live ? liveLine(stderr, color) : linePerChild(stderr);
}
