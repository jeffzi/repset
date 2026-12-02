"""Prints how often the median of per-repetition ratios points against the signed-rank statistic.

One table, for record 6. Each body's repetitions on a runtime are cut into consecutive windows of
`--window` repetitions, in repetition order, dropping the repetitions left over; `--window 0` reads
each body whole. Per runtime, the table counts the windows in which the median of the log ratios
ln(b / a) and the signed-rank statistic, the sum of each nonzero log ratio's sign times the rank of
its magnitude, have opposite signs.

Usage: uv run --locked scripts/design/contests/estimate.py <report>... [--window 7]
"""

import argparse
import statistics
import sys
from collections.abc import Iterable, Iterator, Sequence
from dataclasses import dataclass

import numpy as np
from numpy.typing import NDArray
from scipy import stats

import reports
from reports import Pair

WINDOW = reports.DEFAULT_REPETITIONS


@dataclass(frozen=True, slots=True)
class Count:
    """How many windows were read, and in how many the median pointed against the signed rank."""

    windows: int
    against: int


def signed_rank_statistic(log_ratios: Sequence[float] | NDArray[np.float64]) -> float:
    """Sums the signs of `log_ratios`, each weighted by the rank of its magnitude.

    Args:
        log_ratios: The log ratios; zeros are dropped.

    Returns:
        The sum of each nonzero log ratio's sign times its magnitude's rank; ties share a rank.
    """
    nonzero = np.array([ratio for ratio in log_ratios if ratio != 0])
    return float(np.sum(np.sign(nonzero) * stats.rankdata(np.abs(nonzero))))


def count_against(cells: Iterable[Sequence[Pair]], window: int = WINDOW) -> Count:
    """Counts the windows whose median log ratio and signed-rank statistic have opposite signs.

    Args:
        cells: Each body's pairs on one runtime, in repetition order.
        window: Repetitions per window; 0 reads each cell whole.

    Returns:
        The windows read and those pointing against.
    """
    windows = against = 0
    for pairs in cells:
        ratios = [pair.log_ratio for pair in pairs]
        size = window or len(ratios)
        for start in range(0, len(ratios) - size + 1, size):
            chunk = ratios[start : start + size]
            windows += 1
            against += statistics.median(chunk) * signed_rank_statistic(chunk) < 0
    return Count(windows, against)


def _report(options: argparse.Namespace) -> Iterator[str]:
    paired = reports.by_runtime(reports.load_pairs(options.reports))
    counts = {
        runtime: count_against(bodies.values(), options.window)
        for runtime, bodies in sorted(paired.items())
    }
    rows = [[runtime, str(count.windows), str(count.against)] for runtime, count in counts.items()]
    rows.append(
        [
            "all",
            str(sum(count.windows for count in counts.values())),
            str(sum(count.against for count in counts.values())),
        ]
    )
    unit = "bodies" if options.window == 0 else f"windows of {options.window}"
    header = ["runtime", unit, "median against signed rank"]
    yield reports.table(
        "Record 6: the median of per-repetition ratios against the test", header, rows
    )


def main(argv: Sequence[str] | None = None) -> int:
    """Prints the table of record 6 for the reports `argv` names.

    Args:
        argv: The command's arguments, or `None` for the process's own.

    Returns:
        0 on success, 2 when a file is not a repset report or holds no contest to read.

    Raises:
        SystemExit: With status 2 when argparse rejects the arguments.
    """
    arguments = reports.parser(__doc__)
    arguments.add_argument(
        "--window",
        type=reports.count,
        default=WINDOW,
        help="repetitions per window, 0 for each body whole (default: %(default)s)",
    )
    return reports.run(arguments, _report, argv)


if __name__ == "__main__":
    sys.exit(main())
