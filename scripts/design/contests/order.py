"""Prints the effect of a process's position in its repetition, and the one-run floor.

Two tables:

- **Record 1**: the one-run floor per runtime, the `--quantile` quantile of one pair's absolute gap
  from its cell's median ratio, |exp(ln(b / a) - median) - 1|, pooled over every body.
- **Record 2**: the second-over-first position effect per body and runtime, the mean of
  ln(second / first) over the repetitions, in percent of the log, with its `--level` t interval;
  and per runtime, the mean of the bodies' effects with its t interval across bodies.

Usage: uv run --locked scripts/design/contests/order.py <report>... [--level 0.95] [--quantile 0.95]
"""

import argparse
import math
import statistics
import sys
from collections.abc import Iterable, Iterator, Sequence
from dataclasses import dataclass

import numpy as np
from scipy import stats

import reports
from reports import Pair

LEVEL = 0.95
FLOOR_QUANTILE = 0.95
# A t interval across bodies needs two or more of them.
MIN_BODIES_FOR_INTERVAL = 2


@dataclass(frozen=True, slots=True)
class Effect:
    """A mean and the bounds of its interval."""

    mean: float
    low: float
    high: float


def mean_interval(values: Sequence[float], level: float = LEVEL) -> Effect:
    """The mean of `values` with its t interval.

    Args:
        values: The sample, two or more values.
        level: The confidence level of the interval.

    Returns:
        The mean and the bounds of its t interval at `level`.

    Raises:
        statistics.StatisticsError: Fewer than two values.
    """
    mean = statistics.fmean(values)
    half = (
        stats.t.ppf((1 + level) / 2, len(values) - 1)
        * statistics.stdev(values)
        / math.sqrt(len(values))
    )
    return Effect(mean, mean - half, mean + half)


def position_effect(pairs: Sequence[Pair], level: float = LEVEL) -> Effect:
    """The mean of ln(second / first) over `pairs`, with its t interval.

    Args:
        pairs: One body's pairs on one runtime, two or more.
        level: The confidence level of the interval.

    Returns:
        The mean and the bounds of its t interval at `level`.

    Raises:
        statistics.StatisticsError: Fewer than two pairs.
    """
    return mean_interval([pair.second_over_first for pair in pairs], level)


def one_run_floor(cells: Iterable[Sequence[Pair]], quantile: float = FLOOR_QUANTILE) -> float:
    """The `quantile` of one pair's absolute gap from its cell's median ratio, over all `cells`.

    Args:
        cells: Each cell's pairs.
        quantile: The quantile of the gaps to return.

    Returns:
        The quantile of |exp(ln(b / a) - median) - 1| over every pair of every cell.

    Raises:
        statistics.StatisticsError: A cell holds no pairs.
        IndexError: `cells` holds no pair at all.
    """
    gaps: list[float] = []
    for pairs in cells:
        ratios = [pair.log_ratio for pair in pairs]
        center = statistics.median(ratios)
        gaps += [abs(math.expm1(ratio - center)) for ratio in ratios]
    return float(np.quantile(gaps, quantile))


def _interval(effect: Effect) -> str:
    return f"{100 * effect.mean:+.3f} % ({100 * effect.low:+.3f} .. {100 * effect.high:+.3f} %)"


def _report(options: argparse.Namespace) -> Iterator[str]:
    paired = reports.by_runtime(reports.load_pairs(options.reports))
    floors = [
        [runtime, reports.percent(one_run_floor(bodies.values(), options.quantile), 1)]
        for runtime, bodies in sorted(paired.items())
    ]
    yield reports.table(
        "Record 1: one-run floor",
        ["runtime", f"p{100 * options.quantile:g} of one pair's gap"],
        floors,
    )
    rows = []
    for runtime, bodies in sorted(paired.items()):
        effects = {
            body: position_effect(pairs, options.level)
            for body, pairs in sorted(reports.repeated(runtime, bodies).items())
        }
        rows += [
            [runtime, body, str(len(bodies[body])), _interval(effect)]
            for body, effect in effects.items()
        ]
        if len(effects) >= MIN_BODIES_FOR_INTERVAL:
            across = mean_interval([effect.mean for effect in effects.values()], options.level)
            rows.append([runtime, f"all {len(effects)} bodies", "", _interval(across)])
    header = [
        "runtime",
        "body",
        "repetitions",
        f"second / first, {100 * options.level:g} % interval",
    ]
    yield reports.table("Record 2: position in the repetition", header, rows)


def main(argv: Sequence[str] | None = None) -> int:
    """Prints the tables of records 1 and 2 for the reports `argv` names.

    Args:
        argv: The command's arguments, or `None` for the process's own.

    Returns:
        0 on success, 2 when a file is not a repset report or holds no contest to read.

    Raises:
        SystemExit: With status 2 when argparse rejects the arguments.
    """
    arguments = reports.parser(__doc__)
    arguments.add_argument(
        "--level",
        type=reports.fraction,
        default=LEVEL,
        help="confidence level of the intervals (default: %(default)s)",
    )
    arguments.add_argument(
        "--quantile",
        type=reports.fraction,
        default=FLOOR_QUANTILE,
        help="quantile of the one-run floor (default: %(default)s)",
    )
    return reports.run(arguments, _report, argv)


if __name__ == "__main__":
    sys.exit(main())
