# A script directory on the import path, not a package: it holds no __init__.py.
# ruff: noqa: INP001
"""Prints how far processes of identical code read apart, per runtime.

Give it reports of contests whose contenders `a` and `b` run identical code, so any gap between them
is process-to-process noise. `--table <name>` prints one table alone:

- **gaps** (record 1): the largest gap between the two processes of a repetition,
  exp(|ln(b / a)|) - 1, and the quietest and noisiest body by the spread of their paired log ratio
  (its standard deviation, in percent of the log), with their ratio.
- **spread** (record 1): each body's spread.
- **size** (record 1): the rank correlation between a body's size (the median of its processes'
  medians per call) and its spread, near zero when size does not order the spreads; beside it the
  number of bodies and the smallest correlation that differs from zero at 0.05, two-sided, counted
  exactly over every ordering of the bodies, n/a over 12 bodies.
- **slowest** (record 4): the slowest process against the median of its contender's processes, as
  a log ratio and as a percentage above that median.
- **slow-shape** (record 4): per body, from the paired log ratios, the robust standard deviation
  (1.4826 x their median absolute deviation); the far share, the share of repetitions more than
  `--slow-threshold` robust standard deviations from the median log ratio; their mean distance in
  those deviations; and the same read as one process slow: share (1 - √(1 - 2 x far share)) / 2 and
  distance x √2. A repetition is far when one of its processes is slow, since two slow processes
  cancel in the log ratio. A body with no robust spread, or a far share above one half, reads n/a.
- **settled** (record 9): per body and contender, each calls-per-sample count that at least
  5 processes settled, with their median reading and the median sample's span in
  clock steps; and the largest relative gap between two counts' medians, compared only between
  counts whose spans differ by a quarter or more.
- **floor** (record 1): the one-run floor, the 0.95 quantile of one pair's absolute gap from
  its body's median ratio, |exp(ln(b / a) - median) - 1|, pooled over every body.

Usage: uv run --locked scripts/design/contests/noise.py <report>... [--table <name>]
    [--slow-threshold 3]
"""

import math
import statistics
import sys
from collections import defaultdict
from collections.abc import Callable, Iterable, Iterator, Mapping, Sequence
from dataclasses import dataclass
from itertools import combinations
from typing import TYPE_CHECKING, NamedTuple

import numpy as np
import reports
from reports import Pair, Processes, SampledProcess
from scipy import stats

if TYPE_CHECKING:
    import argparse
    from pathlib import Path

    from numpy.typing import NDArray

# Scales a median absolute deviation to the standard deviation of a normal distribution.
ROBUST_SD_PER_MAD = 1.4826
SLOW_THRESHOLD = 3.0
# Medians a timer quantizes to one value differ by float error, about 1e-11 in the log; a deviation
# that small is no spread, and dividing by it would swamp the mean distance.
NO_SPREAD = 1e-9
# A rank correlation over fewer bodies orders nothing.
MIN_BODIES_TO_ORDER = 3
ALPHA = 0.05
# Two rank correlations that agree to this many decimals are one value, float error aside.
RHO_DECIMALS = 12
# Counting every ordering of more bodies than this exactly takes too long and too much memory.
MAX_EXACT_BODIES = 12
MIN_PROCESSES = 5
# Two counts whose median samples span clock steps within this factor of each other differ only by
# which processes settled them, not by the count.
SPAN_FACTOR = 1.25
FLOOR_QUANTILE = 0.95


class SlowShape(NamedTuple):
    """How a body's paired log ratios spread, and how many lie far out.

    `sd` is the robust standard deviation of the log ratios; `share` is the share of repetitions
    farther than the threshold from their median; `distance` is their mean distance in `sd`, NaN
    when none is far.
    """

    sd: float
    share: float
    distance: float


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
        The ratio, infinite when the smallest spread is under `NO_SPREAD`.

    Raises:
        ValueError: `spreads` is empty.
    """
    smallest = min(spreads.values())
    return math.inf if smallest < NO_SPREAD else max(spreads.values()) / smallest


def size_order(bodies: Mapping[str, Sequence[Pair]]) -> float:
    """The rank correlation between a body's size and its spread.

    Args:
        bodies: Each body's pairs.

    Returns:
        Spearman's rho between each body's median process median and its spread, NaN with fewer than
        three bodies of two or more repetitions, or when every size or every spread is the same.
    """
    spreads = body_spreads(bodies)
    if len(spreads) < MIN_BODIES_TO_ORDER:
        return math.nan
    sizes = [
        statistics.median(m for pair in bodies[body] for m in (pair.a.median, pair.b.median))
        for body in spreads
    ]
    if len(set(sizes)) == 1 or len(set(spreads.values())) == 1:
        return math.nan
    return float(stats.spearmanr(sizes, list(spreads.values())).statistic)


def _sum_of_squares(n: int) -> int:
    return n * (n + 1) * (2 * n + 1) // 6


def _rank_product_counts(bodies: int) -> NDArray[np.int64]:
    # Entry t counts the orderings π of 1..n whose Σ i·π(i) is t, built one position at a time over
    # the subsets of values already placed.
    top = _sum_of_squares(bodies)
    ways = np.zeros((1 << bodies, top + 1), dtype=np.int64)
    ways[0, 0] = 1
    for placed in range(1 << bodies):
        position = placed.bit_count() + 1
        for value in range(bodies):
            bit = 1 << value
            if placed & bit:
                continue
            shift = position * (value + 1)
            ways[placed | bit, shift:] += ways[placed, : top + 1 - shift]
    return ways[-1]


def critical_correlation(bodies: int, alpha: float = ALPHA) -> float:
    """The smallest rank correlation that differs from zero at `alpha`, two-sided.

    The value is exact: it counts every ordering of the ranks.

    Args:
        bodies: The number of bodies the correlation ranks.
        alpha: The two-sided significance level.

    Returns:
        The smallest |rho| whose chance under no correlation is `alpha` or less; NaN with fewer than
        `MIN_BODIES_TO_ORDER` bodies, with more than `MAX_EXACT_BODIES`, or when no |rho| is that
        unlikely.
    """
    if not MIN_BODIES_TO_ORDER <= bodies <= MAX_EXACT_BODIES:
        return math.nan
    counts = _rank_product_counts(bodies)
    squares = _sum_of_squares(bodies)
    tails: dict[float, int] = defaultdict(int)
    for product in np.flatnonzero(counts):
        rho = 1 - 6 * (2 * squares - 2 * int(product)) / (bodies**3 - bodies)
        tails[round(abs(rho), RHO_DECIMALS)] += int(counts[product])
    orderings = math.factorial(bodies)
    beyond = 0
    critical = math.nan
    for magnitude in sorted(tails, reverse=True):
        beyond += tails[magnitude]
        if beyond / orderings > alpha:
            break
        critical = magnitude
    return critical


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


def slow_shape(log_ratios: Sequence[float], threshold: float = SLOW_THRESHOLD) -> SlowShape | None:
    """How a body's paired log ratios spread, and the share and distance of those far out.

    Args:
        log_ratios: One body's paired log ratios on one runtime, one or more.
        threshold: How many robust standard deviations from the median make a repetition far.

    Returns:
        The robust standard deviation, the share of repetitions over `threshold` of them from the
        median, and their mean distance in them; None when the median absolute deviation is zero,
        up to float error.

    Raises:
        statistics.StatisticsError: `log_ratios` is empty.
    """
    center = statistics.median(log_ratios)
    distances = [abs(ratio - center) for ratio in log_ratios]
    sd = ROBUST_SD_PER_MAD * statistics.median(distances)
    if sd < NO_SPREAD:
        return None
    far = [distance / sd for distance in distances if distance > threshold * sd]
    return SlowShape(sd, len(far) / len(distances), statistics.fmean(far) if far else math.nan)


def one_process(shape: SlowShape) -> tuple[float, float] | None:
    """Reads a far share and distance of the log ratio as one process slow.

    With each process slow at share p, a repetition is far at share s = 2p(1 - p), and a slow
    process's distance in one process's deviation is the log ratio's divided by √2.

    Args:
        shape: A body's slow shape.

    Returns:
        The share p = (1 - √(1 - 2s)) / 2 and the distance x √2, or None when the far share is above
        one half, which no p gives.
    """
    if shape.share > 1 / 2:
        return None
    return (1 - math.sqrt(1 - 2 * shape.share)) / 2, shape.distance * math.sqrt(2)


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


def _settled_counts(
    processes: Iterable[SampledProcess], min_processes: int = MIN_PROCESSES
) -> dict[int, list[SampledProcess]]:
    """Groups a cell's processes by the calls per sample they settled.

    Args:
        processes: One cell's processes.
        min_processes: The fewest processes a count needs to be kept.

    Returns:
        Each count `min_processes` or more processes settled, in increasing order, with its
        processes.
    """
    counts: defaultdict[int, list[SampledProcess]] = defaultdict(list)
    for process in processes:
        counts[process.calls].append(process)
    return {calls: kept for calls, kept in sorted(counts.items()) if len(kept) >= min_processes}


def _span(calls: int, processes: Sequence[SampledProcess]) -> float:
    median = statistics.median(process.median for process in processes)
    return calls * median / statistics.median(process.timer_resolution_ns for process in processes)


def _largest_count_gap(counts: Mapping[int, Sequence[SampledProcess]]) -> float:
    """The largest relative gap between two counts' median readings, over counts of unlike span.

    Args:
        counts: A cell's kept counts, each with its processes.

    Returns:
        The largest larger-over-smaller median less 1 between two counts whose median samples'
        spans in clock steps differ by `SPAN_FACTOR` or more, NaN when no two counts do.
    """
    readings = [
        (statistics.median(process.median for process in processes), _span(calls, processes))
        for calls, processes in counts.items()
    ]
    gaps = [
        max(median, other_median) / min(median, other_median) - 1
        for (median, span), (other_median, other_span) in combinations(readings, 2)
        if max(span, other_span) >= SPAN_FACTOR * min(span, other_span)
    ]
    return max(gaps, default=math.nan)


type ByRuntime = Mapping[str, Mapping[str, Sequence[Pair]]]


@dataclass(frozen=True, slots=True)
class _Loaded:
    paths: Sequence[Path]
    cells: Processes
    paired: ByRuntime


def _gaps_table(loaded: _Loaded, _options: argparse.Namespace) -> str:
    rows = []
    for runtime, bodies in sorted(loaded.paired.items()):
        spreads = body_spreads(reports.repeated(runtime, bodies))
        quietest = min(spreads, key=spreads.__getitem__)
        noisiest = max(spreads, key=spreads.__getitem__)
        ratio = spread_ratio(spreads)
        rows.append(
            [
                runtime,
                str(sum(len(pairs) for pairs in bodies.values())),
                reports.percent(
                    largest_gap(pair for pairs in bodies.values() for pair in pairs), 1
                ),
                f"{quietest} {reports.percent(spreads[quietest], 1)}",
                f"{noisiest} {reports.percent(spreads[noisiest], 1)}",
                "∞" if math.isinf(ratio) else f"{ratio:.0f}x",
            ]
        )
    header = [
        "runtime",
        "pairs",
        "largest gap",
        "quietest body",
        "noisiest body",
        "noisiest/quietest",
    ]
    return reports.table("Record 1: two processes of identical code", header, rows)


def _spread_table(loaded: _Loaded, _options: argparse.Namespace) -> str:
    rows = [
        [runtime, body, str(len(bodies[body])), reports.percent(spread, 1)]
        for runtime, bodies in sorted(loaded.paired.items())
        for body, spread in sorted(body_spreads(bodies).items())
    ]
    header = ["runtime", "body", "repetitions", "spread of ln(b / a)"]
    return reports.table("Record 1: spread of the paired log ratio per body", header, rows)


def _size_table(loaded: _Loaded, _options: argparse.Namespace) -> str:
    rows = []
    for runtime, bodies in sorted(loaded.paired.items()):
        ranked = len(body_spreads(bodies))
        rows.append(
            [
                runtime,
                str(ranked),
                reports.figure(size_order(bodies), "+.2f"),
                reports.figure(critical_correlation(ranked), ".3f"),
            ]
        )
    header = ["runtime", "bodies", "size rank corr", f"smallest corr off zero at {ALPHA:g}"]
    return reports.table("Record 1: body size against spread", header, rows)


def _slowest_table(loaded: _Loaded, _options: argparse.Namespace) -> str:
    medians: dict[str, list[list[float]]] = defaultdict(list)
    for cell, processes in loaded.cells.items():
        medians[cell.runtime].append([process.median for process in processes.values()])
    rows = []
    for runtime, cells in sorted(medians.items()):
        excess = slowest(cells)
        rows.append(
            [
                runtime,
                str(sum(len(cell) for cell in cells)),
                reports.percent(excess),
                reports.percent(math.expm1(excess), 0),
            ]
        )
    header = ["runtime", "processes", "slowest (log)", "slowest above its median"]
    return reports.table("Record 4: slowest process", header, rows)


def _slow_shape_row(runtime: str, body: str, pairs: Sequence[Pair], threshold: float) -> list[str]:
    leading = [runtime, body, str(len(pairs))]
    shape = slow_shape([pair.log_ratio for pair in pairs], threshold)
    if shape is None:
        return [*leading, *[reports.NOT_AVAILABLE] * 5]
    process = one_process(shape)
    one_process_share, one_process_distance = (
        (reports.NOT_AVAILABLE, reports.NOT_AVAILABLE)
        if process is None
        else (reports.percent(process[0], 1), reports.figure(process[1], ".1f"))
    )
    return [
        *leading,
        reports.percent(shape.sd),
        reports.percent(shape.share, 1),
        reports.figure(shape.distance, ".1f"),
        one_process_share,
        one_process_distance,
    ]


def _slow_shape_table(loaded: _Loaded, options: argparse.Namespace) -> str:
    rows = [
        _slow_shape_row(runtime, body, pairs, options.slow_threshold)
        for runtime, bodies in sorted(loaded.paired.items())
        for body, pairs in sorted(bodies.items())
        if len(pairs) >= reports.MIN_REPETITIONS
    ]
    header = [
        "runtime",
        "body",
        "reps",
        "robust SD",
        "far share",
        "far dist",
        "1-proc share",
        "1-proc dist",
    ]
    title = f"Record 4: slow shape, far beyond {options.slow_threshold:g} robust SD of ln(b / a)"
    return reports.table(title, header, rows)


def _settled_table(loaded: _Loaded, _options: argparse.Namespace) -> str:
    rows: list[list[str]] = []
    sampled = reports.load_sampling(loaded.paths, loaded.cells)
    for cell in sorted(sampled, key=lambda cell: (cell.runtime, cell.body, cell.contender)):
        counts = _settled_counts(sampled[cell], MIN_PROCESSES)
        gap = _largest_count_gap(counts)
        rows += [
            [
                cell.runtime,
                cell.body,
                cell.contender,
                str(calls),
                str(len(kept)),
                np.format_float_positional(
                    statistics.median(process.median for process in kept),
                    precision=4,
                    fractional=False,
                    trim="-",
                ),
                f"{_span(calls, kept):.0f}",
                "-" if math.isnan(gap) else reports.percent(gap, 1),
            ]
            for calls, kept in counts.items()
        ]
    header = [
        "runtime",
        "body",
        "side",
        "calls/sample",
        "processes",
        "median ns",
        "span steps",
        "largest gap",
    ]
    return reports.table("Record 9: reading by settled count", header, rows)


def _floor_table(loaded: _Loaded, _options: argparse.Namespace) -> str:
    rows = [
        [runtime, reports.percent(one_run_floor(bodies.values(), FLOOR_QUANTILE), 1)]
        for runtime, bodies in sorted(loaded.paired.items())
    ]
    header = ["runtime", f"p{100 * FLOOR_QUANTILE:g} of one pair's gap"]
    return reports.table("Record 1: one-run floor", header, rows)


TABLES: dict[str, Callable[[_Loaded, argparse.Namespace], str]] = {
    "gaps": _gaps_table,
    "spread": _spread_table,
    "size": _size_table,
    "slowest": _slowest_table,
    "slow-shape": _slow_shape_table,
    "settled": _settled_table,
    "floor": _floor_table,
}


def _report(options: argparse.Namespace) -> Iterator[str]:
    cells = reports.load(options.reports)
    paired = reports.by_runtime(reports.require_pairs(cells, options.reports))
    loaded = _Loaded(options.reports, cells, paired)
    return reports.build_tables(TABLES, options.table, loaded, options)


def main(argv: Sequence[str] | None = None) -> int:
    """Prints records 1, 4 and 9's tables for the reports `argv` names, or the one `--table` names.

    Args:
        argv: The command's arguments, or `None` for the process's own.

    Returns:
        0 on success; 2 when a file cannot be read, is not a repset report or is the report of an
        interrupted run, when no repetition holds both contenders of a body, when no body on a
        runtime ran two or more repetitions of both contenders, or when a measurement's sampling
        lacks a field, holds calls per sample that are not a whole number, or a timer resolution
        that is not a finite number above 0. The error goes to stderr.

    Raises:
        SystemExit: With status 0 after `--help`, and with status 2 when argparse rejects the
            arguments, an unknown `--table` name among them.
    """
    arguments = reports.parser(__doc__, TABLES)
    arguments.add_argument(
        "--slow-threshold",
        type=reports.positive,
        default=SLOW_THRESHOLD,
        help="robust standard deviations from its body's median that make a repetition far"
        " (default: %(default)s)",
    )
    return reports.run(arguments, _report, argv)


if __name__ == "__main__":
    sys.exit(main())
