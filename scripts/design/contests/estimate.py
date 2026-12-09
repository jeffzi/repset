# A script directory on the import path, not a package: it holds no __init__.py.
# ruff: noqa: INP001
"""Prints how often the median of per-repetition ratios points against the signed-rank statistic.

One table, `disagreement`, for record 6. Each body's repetitions on a runtime are cut into
consecutive windows of `--window` repetitions, in repetition order, dropping the repetitions left
over; `--window 0` reads each body whole. Per runtime, the table counts the windows in which the
median of the log ratios ln(b / a) and the signed-rank statistic, the sum of each nonzero log
ratio's sign times the rank of its magnitude, have opposite signs: over every window, and over the
windows whose signed-rank test passes, its two-sided p under 0.05. A last row, `all`, sums the
runtimes.

Usage: uv run --locked scripts/design/contests/estimate.py <report>... [--window 7]
    [--table disagreement]
"""

import statistics
import sys
from dataclasses import dataclass
from typing import TYPE_CHECKING

import numpy as np
import reports
from reports import Pair
from scipy import stats

if TYPE_CHECKING:
    import argparse
    from collections.abc import Callable, Iterable, Iterator, Sequence

    from numpy.typing import NDArray

WINDOW = reports.DEFAULT_REPETITIONS


@dataclass(frozen=True, slots=True)
class Count:
    """How many windows were read, and in how many the median pointed against the signed rank.

    `passing` counts the windows whose signed-rank test passes, and `passing_against` those of them
    where the median pointed against the signed rank.
    """

    windows: int
    against: int
    passing: int
    passing_against: int


def signed_rank_statistic(log_ratios: Sequence[float] | NDArray[np.float64]) -> float:
    """Sums the signs of `log_ratios`, each weighted by the rank of its magnitude.

    Args:
        log_ratios: The log ratios; zeros are dropped.

    Returns:
        The sum of each nonzero log ratio's sign times its magnitude's rank; ties share a rank.
    """
    nonzero = np.array([ratio for ratio in log_ratios if ratio != 0])
    return float(np.sum(np.sign(nonzero) * stats.rankdata(np.abs(nonzero))))


def _passes(log_ratios: Sequence[float]) -> bool:
    nonzero = [ratio for ratio in log_ratios if ratio != 0]
    return bool(nonzero) and float(stats.wilcoxon(nonzero).pvalue) < reports.ALPHA


def count_against(cells: Iterable[Sequence[Pair]], window: int = WINDOW) -> Count:
    """Counts the windows whose median log ratio and signed-rank statistic have opposite signs.

    Args:
        cells: Each body's pairs on one runtime, in repetition order.
        window: Repetitions per window; 0 reads each cell whole.

    Returns:
        The windows read and those pointing against, over every window and over the windows whose
        two-sided signed-rank p is under `reports.ALPHA`.

    Raises:
        ValueError: `window` is 0 and a cell holds no pairs.
    """
    windows = against = passing = passing_against = 0
    for pairs in cells:
        ratios = [pair.log_ratio for pair in pairs]
        size = window or len(ratios)
        for start in range(0, len(ratios) - size + 1, size):
            chunk = ratios[start : start + size]
            points_against = statistics.median(chunk) * signed_rank_statistic(chunk) < 0
            passes = _passes(chunk)
            windows += 1
            against += points_against
            passing += passes
            passing_against += passes and points_against
    return Count(windows, against, passing, passing_against)


def _disagreement_table(options: argparse.Namespace) -> str:
    paired = reports.by_runtime(reports.load_pairs(options.reports))
    counts = {
        runtime: count_against(bodies.values(), options.window)
        for runtime, bodies in sorted(paired.items())
    }
    total = Count(
        sum(count.windows for count in counts.values()),
        sum(count.against for count in counts.values()),
        sum(count.passing for count in counts.values()),
        sum(count.passing_against for count in counts.values()),
    )
    rows = [
        [
            runtime,
            str(count.windows),
            str(count.against),
            str(count.passing),
            str(count.passing_against),
        ]
        for runtime, count in [*counts.items(), ("all", total)]
    ]
    unit = "bodies" if options.window == 0 else f"windows of {options.window}"
    header = ["runtime", unit, "median against signed rank", "test passes", "against, test passes"]
    return reports.table(
        "Record 6: the median of per-repetition ratios against the test", header, rows
    )


TABLES: dict[str, Callable[[argparse.Namespace], str]] = {"disagreement": _disagreement_table}


def _report(options: argparse.Namespace) -> Iterator[str]:
    return reports.build_tables(TABLES, options.table, options)


def main(argv: Sequence[str] | None = None) -> int:
    """Prints the table of record 6 for the reports `argv` names.

    Args:
        argv: The command's arguments, or `None` for the process's own.

    Returns:
        0 on success; 2 when a file cannot be read, is not a repset report or is the report of an
        interrupted run, or when no repetition holds both contenders of a body. The error goes to
        stderr.

    Raises:
        SystemExit: With status 0 after `--help`, and with status 2 when argparse rejects the
            arguments, an unknown `--table` name among them.
    """
    arguments = reports.parser(__doc__, TABLES)
    arguments.add_argument(
        "--window",
        type=reports.count,
        default=WINDOW,
        help="repetitions per window, 0 for each body whole (default: %(default)s)",
    )
    return reports.run(arguments, _report, argv)


if __name__ == "__main__":
    sys.exit(main())
