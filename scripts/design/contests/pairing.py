"""Prints how much pairing a repetition's two processes cuts the variance, per body and runtime.

One table, for record 1. Per body and runtime: the variance of the paired log ratio, ln(b / a) of
one repetition, over the variance of an unpaired one, each process of `b` against `a`'s process of
another repetition; under 1 when a repetition's processes share noise. Beside it, the correlation
of the two contenders' log medians within a repetition.

Usage: uv run --locked scripts/design/contests/pairing.py <report>...
"""

import argparse
import math
import statistics
import sys
from collections.abc import Iterator, Sequence

import reports
from reports import Pair


def _log_medians(pairs: Sequence[Pair]) -> tuple[list[float], list[float]]:
    return (
        [math.log(pair.a.median) for pair in pairs],
        [math.log(pair.b.median) for pair in pairs],
    )


def variance_ratio(pairs: Sequence[Pair]) -> float:
    """The variance of the paired log ratio over that of an unpaired one.

    Args:
        pairs: One body's pairs on one runtime, two or more.

    Returns:
        The ratio, NaN when every unpaired log ratio is the same.

    Raises:
        statistics.StatisticsError: Fewer than two pairs.
    """
    a, b = _log_medians(pairs)
    paired = statistics.variance(y - x for x, y in zip(a, b, strict=True))
    count = len(pairs)
    unpaired = [b[j] - a[i] for i in range(count) for j in range(count) if i != j]
    center = statistics.fmean(unpaired)
    # Dividing by (n - 1)², not by the number of unpaired ratios, makes this estimate
    # var(a) + var(b) without bias when the repetitions share nothing, as the paired variance then
    # does, so the ratio reads 1.
    spread = sum((x - center) ** 2 for x in unpaired) / (count - 1) ** 2
    return paired / spread if spread else math.nan


def within_correlation(pairs: Sequence[Pair]) -> float:
    """The correlation of a repetition's two log medians.

    Args:
        pairs: One body's pairs on one runtime.

    Returns:
        Pearson's correlation between the two contenders' log medians, NaN when either reads
        constant or fewer than two pairs are given.
    """
    a, b = _log_medians(pairs)
    try:
        return statistics.correlation(a, b)
    except statistics.StatisticsError:
        return math.nan


def _report(options: argparse.Namespace) -> Iterator[str]:
    paired = reports.by_runtime(reports.load_pairs(options.reports))
    rows = []
    for runtime, bodies in sorted(paired.items()):
        rows += [
            [
                runtime,
                body,
                str(len(pairs)),
                f"{variance_ratio(pairs):.2f}",
                f"{within_correlation(pairs):+.2f}",
            ]
            for body, pairs in sorted(reports.repeated(runtime, bodies).items())
        ]
    header = [
        "runtime",
        "body",
        "repetitions",
        "paired/unpaired variance",
        "within-repetition corr",
    ]
    yield reports.table("Record 1: pairing a repetition's processes", header, rows)


def main(argv: Sequence[str] | None = None) -> int:
    """Prints the table of record 1 for the reports `argv` names.

    Args:
        argv: The command's arguments, or `None` for the process's own.

    Returns:
        0 on success, 2 when a file is not a repset report or holds no contest to read.

    Raises:
        SystemExit: With status 2 when argparse rejects the arguments.
    """
    return reports.run(reports.parser(__doc__), _report, argv)


if __name__ == "__main__":
    sys.exit(main())
