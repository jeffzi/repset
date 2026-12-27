# A script directory on the import path, not a package: it holds no __init__.py.
# ruff: noqa: INP001
"""Prints how far a contender's bytes per call read apart across processes, per body and runtime.

Memory record 16. Give it reports of contests whose contenders run identical code, each the report
of one run with `--measure time,memory` or `--measure memory`; the report's `options.measure` says
which. A contest reads each contender's memory in its first repetition only, so a report gives one
reading per contender: its result's `memory.median`. `--table <name>` prints one table alone:

- **time-memory**: from the reports of `--measure time,memory` runs, per runtime entry (such as
  `chromium@150`), body and contender: the runs that read its memory (`runs`), the lowest, median
  and highest bytes per call, the number of distinct readings, and the highest over the lowest.
- **memory**: the same, from the reports of `--measure memory` runs.

A contender with no reading, because its runtime has no heap reading (Bun), its case failed, or no
pair of its samples was free of a collection, prints `0` runs and `n/a` for every other figure.
The highest over the lowest is `n/a` too when the lowest reading is not above 0. A result that is
not a contest's contender is left out.

Usage: uv run --locked scripts/design/memory/memory_spread.py <report>... [--table <name>]
"""

import statistics
import sys
from functools import partial
from pathlib import Path
from typing import TYPE_CHECKING, Any

# The contests' report reader lives beside them; the path is resolved here so the script runs from
# any directory.
sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "contests"))

import reports
from reports import Cell

if TYPE_CHECKING:
    import argparse
    from collections.abc import Callable, Iterator, Mapping, Sequence

# Each table's name, by the measures of the runs it reads.
MODES: dict[frozenset[str], str] = {
    frozenset({"time", "memory"}): "time-memory",
    frozenset({"memory"}): "memory",
}

TITLES: dict[str, str] = {
    "time-memory": "Memory record 16: bytes per call across runs of --measure time,memory",
    "memory": "Memory record 16: bytes per call across runs of --measure memory",
}

HEADER = [
    "runtime",
    "body",
    "contender",
    "runs",
    "lowest B",
    "median B",
    "highest B",
    "distinct",
    "high/low",
]

type Readings = dict[Cell, list[float]]


def _mode(path: Path, document: Mapping[str, Any]) -> str:
    with reports.fields_of(path):
        measure = frozenset(document["options"]["measure"])
    mode = MODES.get(measure)
    if mode is None:
        msg = f"{path} measured {','.join(sorted(measure))}, neither time,memory nor memory alone"
        raise reports.ReportError(msg)
    return mode


def _reading(result: Mapping[str, Any]) -> float | None:
    memory = result["memory"]
    if memory is None or memory["median"] is None:
        return None
    return reports.finite(memory["median"], "a memory median")


def load_readings(paths: Sequence[Path]) -> dict[str, Readings]:
    """Reads each contender's bytes per call from `paths`, one reading per report.

    Args:
        paths: The report files; a path ending in `.gz` is read as a gzipped report.

    Returns:
        Per table name, each contender's readings in the order of `paths`; a contender that read
        no memory has an empty list.

    Raises:
        ReportError: A file cannot be read, is not a repset report, is the report of an interrupted
            run, measured neither time and memory nor memory alone, or holds a result that lacks a
            field or a memory median that is not a finite number.
    """
    readings: dict[str, Readings] = {mode: {} for mode in MODES.values()}
    for path in paths:
        document = reports.read_report(path)
        cells = readings[_mode(path, document)]
        with reports.fields_of(path):
            for result in document["results"]:
                if result["contender"] is None:
                    continue
                cell = Cell(result["name"], reports.runtime_entry(result), result["contender"])
                kept = cells.setdefault(cell, [])
                reading = _reading(result)
                if reading is not None:
                    kept.append(reading)
    return readings


def _row(cell: Cell, readings: Sequence[float]) -> list[str]:
    head = [cell.runtime, cell.body, cell.contender, str(len(readings))]
    if not readings:
        return [*head, *[reports.NOT_AVAILABLE] * 5]
    lowest, highest = min(readings), max(readings)
    spread = f"{highest / lowest:.3f}" if lowest > 0 else reports.NOT_AVAILABLE
    return [
        *head,
        f"{lowest:.1f}",
        f"{statistics.median(readings):.1f}",
        f"{highest:.1f}",
        str(len(set(readings))),
        spread,
    ]


def _spread_table(mode: str, loaded: Mapping[str, Readings]) -> str:
    readings = loaded[mode]
    cells = sorted(readings, key=lambda cell: (cell.runtime, cell.body, cell.contender))
    return reports.table(TITLES[mode], HEADER, [_row(cell, readings[cell]) for cell in cells])


TABLES: dict[str, Callable[[Mapping[str, Readings]], str]] = {
    mode: partial(_spread_table, mode) for mode in TITLES
}


def _report(options: argparse.Namespace) -> Iterator[str]:
    return reports.build_tables(TABLES, options.table, load_readings(options.reports))


def main(argv: Sequence[str] | None = None) -> int:
    """Prints memory record 16's tables for the reports `argv` names, or the one `--table` names.

    Args:
        argv: The command's arguments, or `None` for the process's own.

    Returns:
        0 on success; 2 when a file cannot be read, is not a repset report, is the report of an
        interrupted run, measured neither time and memory nor memory alone, or holds a result that
        lacks a field or a memory median that is not a finite number. The error goes to stderr.

    Raises:
        SystemExit: With status 0 after `--help`, and with status 2 when argparse rejects the
            arguments, an unknown `--table` name among them.
    """
    return reports.run(reports.parser(__doc__, TABLES), _report, argv)


if __name__ == "__main__":
    sys.exit(main())
