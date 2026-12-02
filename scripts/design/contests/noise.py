"""Prints how far processes of identical code read apart, per runtime.

Give it reports of contests whose contenders `a` and `b` run identical code, so any gap between them
is process-to-process noise. Two tables:

- **Record 1**: the largest gap between the two processes of a repetition, exp(|ln(b / a)|) - 1;
  the spread of each body's paired log ratio (its standard deviation, in percent of the log), the
  quietest and noisiest body, and their ratio; and the rank correlation between a body's size (the
  median of its processes' medians per call) and its spread, near zero when size does not order
  the spreads.
- **Record 4**: the slowest process against the median of its contender's processes, in percent of
  the log ratio; and the slow-process shape: the share of processes more than `--threshold` robust
  standard deviations (1.4826 × the median absolute deviation of the log medians) slower than
  their contender's median, and their mean excess in those deviations.

Usage: uv run --locked scripts/design/contests/noise.py <report>... [--threshold 3]
"""

import argparse
import math
import statistics
import sys
from collections.abc import Iterable, Iterator, Mapping, Sequence
from dataclasses import dataclass

from scipy import stats

import reports
from reports import Pair

# Scales a median absolute deviation to the standard deviation of a normal distribution.
ROBUST_SD_PER_MAD = 1.4826
SLOW_THRESHOLD = 3.0
# Medians a timer quantizes to one value differ by float error, about 1e-11 in the log; a deviation
# that small is no spread, and dividing by it would swamp the mean excess.
NO_SPREAD = 1e-9
# A rank correlation over fewer bodies orders nothing.
MIN_BODIES_TO_ORDER = 3


@dataclass(frozen=True, slots=True)
class SlowShape:
    """How many processes read slow, and by how much.

    `share` is the share of processes slower than the threshold; `excess` is their mean excess over
    their cell's median in robust standard deviations, NaN when none is slow.
    """

    share: float
    excess: float


def largest_gap(pairs: Iterable[Pair]) -> float:
    """The largest gap between a repetition's two processes.

    Args:
        pairs: The pairs to compare, one or more.

    Returns:
        The largest exp(|ln(b / a)|) - 1 over `pairs`.

    Raises:
        ValueError: `pairs` is empty.
    """
    return max(math.expm1(abs(pair.log_ratio)) for pair in pairs)


def body_spreads(bodies: Mapping[str, Sequence[Pair]]) -> dict[str, float]:
    """The standard deviation of each body's paired log ratio, for bodies of two or more pairs."""
    return {
        body: statistics.stdev(pair.log_ratio for pair in pairs)
        for body, pairs in bodies.items()
        if len(pairs) >= reports.MIN_REPETITIONS
    }


def spread_ratio(spreads: Mapping[str, float]) -> float:
    """The largest spread over the smallest.

    Args:
        spreads: Each body's spread.

    Returns:
        The ratio, infinite when the smallest spread is zero.

    Raises:
        ValueError: `spreads` is empty.
    """
    smallest = min(spreads.values())
    return math.inf if smallest == 0 else max(spreads.values()) / smallest


def size_order(bodies: Mapping[str, Sequence[Pair]]) -> float:
    """The rank correlation between a body's size and its spread.

    Args:
        bodies: Each body's pairs.

    Returns:
        Spearman's rho between each body's median process median and its spread, NaN with fewer than
        three bodies of two or more repetitions.
    """
    spreads = body_spreads(bodies)
    if len(spreads) < MIN_BODIES_TO_ORDER:
        return math.nan
    sizes = [
        statistics.median(m for pair in bodies[body] for m in (pair.a.median, pair.b.median))
        for body in spreads
    ]
    return float(stats.spearmanr(sizes, list(spreads.values())).statistic)


def _log_residuals(medians: Sequence[float]) -> list[float]:
    logs = [math.log(median) for median in medians]
    center = statistics.median(logs)
    return [log - center for log in logs]


def slowest(cells: Iterable[Sequence[float]]) -> float:
    """The largest ln(process median / its cell's median) over every cell's process medians.

    Args:
        cells: Each cell's process medians.

    Returns:
        The largest ln(process median / its cell's median).

    Raises:
        ValueError: `cells` is empty, or a cell holds no medians.
    """
    return max(max(_log_residuals(medians)) for medians in cells)


def slow_shape(cells: Iterable[Sequence[float]], threshold: float = SLOW_THRESHOLD) -> SlowShape:
    """The share of processes over `threshold` robust deviations slower than their cell's median.

    A cell whose median absolute deviation is zero, up to float error, has no scale to measure
    against and is left out.

    Args:
        cells: Each cell's process medians.
        threshold: How many robust standard deviations above the median make a process slow.

    Returns:
        The share of slow processes among the cells kept, NaN when none is kept, and their mean
        excess in robust standard deviations.
    """
    counted = 0
    excesses: list[float] = []
    for medians in cells:
        residuals = _log_residuals(medians)
        deviation = ROBUST_SD_PER_MAD * statistics.median(abs(residual) for residual in residuals)
        if deviation < NO_SPREAD:
            continue
        counted += len(residuals)
        excesses += [
            residual / deviation for residual in residuals if residual > threshold * deviation
        ]
    share = len(excesses) / counted if counted else math.nan
    excess = statistics.fmean(excesses) if excesses else math.nan
    return SlowShape(share, excess)


def _figure(value: float, spec: str) -> str:
    return "n/a" if math.isnan(value) else format(value, spec)


def _noise_table(paired: Mapping[str, Mapping[str, Sequence[Pair]]]) -> str:
    rows = []
    for runtime, bodies in sorted(paired.items()):
        spreads = body_spreads(reports.repeated(runtime, bodies))
        quietest = min(spreads, key=spreads.__getitem__)
        noisiest = max(spreads, key=spreads.__getitem__)
        rho = size_order(bodies)
        rows.append(
            [
                runtime,
                str(sum(len(pairs) for pairs in bodies.values())),
                reports.percent(
                    largest_gap(pair for pairs in bodies.values() for pair in pairs), 1
                ),
                f"{quietest} {reports.percent(spreads[quietest], 1)}",
                f"{noisiest} {reports.percent(spreads[noisiest], 1)}",
                f"{spread_ratio(spreads):.0f}x",
                _figure(rho, "+.2f"),
            ]
        )
    header = [
        "runtime",
        "pairs",
        "largest gap",
        "quietest body",
        "noisiest body",
        "noisiest/quietest",
        "size rank corr",
    ]
    return reports.table("Record 1: two processes of identical code", header, rows)


def _spread_table(paired: Mapping[str, Mapping[str, Sequence[Pair]]]) -> str:
    rows = [
        [runtime, body, str(len(bodies[body])), reports.percent(spread, 1)]
        for runtime, bodies in sorted(paired.items())
        for body, spread in sorted(body_spreads(bodies).items())
    ]
    header = ["runtime", "body", "repetitions", "spread of ln(b / a)"]
    return reports.table("Record 1: spread of the paired log ratio per body", header, rows)


def _slow_table(cells: Mapping[str, Sequence[Sequence[float]]], threshold: float) -> str:
    rows = []
    for runtime, medians in sorted(cells.items()):
        shape = slow_shape(medians, threshold)
        rows.append(
            [
                runtime,
                str(sum(len(cell) for cell in medians)),
                reports.percent(slowest(medians)),
                reports.percent(shape.share, 1),
                _figure(shape.excess, ".1f"),
            ]
        )
    header = [
        "runtime",
        "processes",
        "slowest (log)",
        f"share > {threshold:g} robust SD",
        "mean excess (robust SD)",
    ]
    return reports.table("Record 4: slow processes", header, rows)


def _report(options: argparse.Namespace) -> Iterator[str]:
    cells = reports.load(options.reports)
    paired = reports.require_pairs(cells, options.reports)
    medians: dict[str, list[list[float]]] = {}
    for cell, processes in cells.items():
        medians.setdefault(cell.runtime, []).append(
            [process.median for process in processes.values()]
        )
    by_runtime = reports.by_runtime(paired)
    yield _noise_table(by_runtime)
    yield _spread_table(by_runtime)
    yield _slow_table(medians, options.threshold)


def main(argv: Sequence[str] | None = None) -> int:
    """Prints the tables of records 1 and 4 for the reports `argv` names.

    Args:
        argv: The command's arguments, or `None` for the process's own.

    Returns:
        0 on success, 2 when a file is not a repset report or holds no contest to read.

    Raises:
        SystemExit: With status 2 when argparse rejects the arguments.
    """
    arguments = reports.parser(__doc__)
    arguments.add_argument(
        "--threshold",
        type=reports.positive,
        default=SLOW_THRESHOLD,
        help="robust standard deviations above its cell's median that make a process slow"
        " (default: %(default)s)",
    )
    return reports.run(arguments, _report, argv)


if __name__ == "__main__":
    sys.exit(main())
