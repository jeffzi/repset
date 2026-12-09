# A script directory on the import path, not a package: it holds no __init__.py.
# ruff: noqa: INP001
"""Prints how much pairing a repetition's two processes cuts the variance, per body and runtime.

One table, `variance`, for record 1. Per body and runtime: the variance of the paired log ratio,
ln(b / a) of one repetition, over the variance of an unpaired one, each process of `b` against
`a`'s process of another repetition; under 1 when a repetition's processes share noise. Beside it,
the correlation of the two contenders' log medians within a repetition. Each body has one row per
report, numbered in the order given, and one row, `all`, pooling every report's repetitions.

Usage: uv run --locked scripts/design/contests/pairing.py <report>... [--table variance]
"""

import math
import statistics
import sys
from typing import TYPE_CHECKING

import reports
from reports import Pair, Processes

if TYPE_CHECKING:
    import argparse
    from collections.abc import Callable, Iterator, Sequence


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
    paired_variance = statistics.variance(y - x for x, y in zip(a, b, strict=True))
    count = len(pairs)
    unpaired = [b[j] - a[i] for i in range(count) for j in range(count) if i != j]
    center = statistics.fmean(unpaired)
    # Dividing by (n - 1)², not by the number of unpaired ratios, makes this estimate
    # var(a) + var(b) without bias when the repetitions share nothing, as the paired variance then
    # does, so the ratio reads 1.
    unpaired_variance = sum((x - center) ** 2 for x in unpaired) / (count - 1) ** 2
    return paired_variance / unpaired_variance if unpaired_variance else math.nan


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


def _of_report(cells: Processes, index: int) -> Processes:
    return {
        cell: {
            repetition: process
            for repetition, process in processes.items()
            if repetition.report == index
        }
        for cell, processes in cells.items()
    }


def _row(runtime: str, body: str, report: str, pairs: Sequence[Pair]) -> list[str]:
    return [
        runtime,
        body,
        report,
        str(len(pairs)),
        f"{variance_ratio(pairs):.2f}",
        f"{within_correlation(pairs):+.2f}",
    ]


def _variance_table(options: argparse.Namespace) -> str:
    cells = reports.load(options.reports)
    pooled = reports.by_runtime(reports.require_pairs(cells, options.reports))
    runs = [
        reports.by_runtime(reports.require_pairs(_of_report(cells, index), [path]))
        for index, path in enumerate(options.reports)
    ]
    rows: list[list[str]] = []
    for runtime, bodies in sorted(pooled.items()):
        for body, pairs in sorted(reports.repeated(runtime, bodies).items()):
            by_report = [
                (str(number), run.get(runtime, {}).get(body, []))
                for number, run in enumerate(runs, 1)
            ]
            rows += [
                _row(runtime, body, report, kept)
                for report, kept in [*by_report, ("all", pairs)]
                if len(kept) >= reports.MIN_REPETITIONS
            ]
    header = [
        "runtime",
        "body",
        "report",
        "repetitions",
        "paired/unpaired variance",
        "within-repetition corr",
    ]
    return reports.table("Record 1: pairing a repetition's processes", header, rows)


TABLES: dict[str, Callable[[argparse.Namespace], str]] = {"variance": _variance_table}


def _report(options: argparse.Namespace) -> Iterator[str]:
    return reports.build_tables(TABLES, options.table, options)


def main(argv: Sequence[str] | None = None) -> int:
    """Prints the table of record 1 for the reports `argv` names.

    Args:
        argv: The command's arguments, or `None` for the process's own.

    Returns:
        0 on success; 2 when a file cannot be read, is not a repset report or is the report of an
        interrupted run, when a report holds no repetition with both contenders of a body, or when
        no body on a runtime ran two or more repetitions of both contenders. The error goes to
        stderr.

    Raises:
        SystemExit: With status 0 after `--help`, and with status 2 when argparse rejects the
            arguments, an unknown `--table` name among them.
    """
    return reports.run(reports.parser(__doc__, TABLES), _report, argv)


if __name__ == "__main__":
    sys.exit(main())
