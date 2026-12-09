# A script directory on the import path, not a package: it holds no __init__.py.
# ruff: noqa: INP001
"""Prints what calibration settled on for each body, per runtime, from repset reports.

One table, `calibration`. Per runtime and body, over the processes that timed it in the reports
passed: how many there are (`n`); the median settled calls per sample (`calls`); the median sample's
span in clock steps (`span`), each process's median per call times its calls per sample over its
own clock step, then the median over processes; the lowest of those spans (`lowest`); the median and
the largest warmup sample count (`warmup`, `max`); and the median timing time in milliseconds
(`ms`). A body whose processes all ran at a calls per sample the user fixed is marked `fixed` in the
`count` column: its span is printed as read, since calibration did not choose its count. A body with
no timed process, because every process of it failed, prints `0` for `n` and `n/a` for every other
figure.

Usage: uv run --locked scripts/design/timing/calibration.py <report>... [--table calibration]
"""

import statistics
import sys
from collections import defaultdict
from dataclasses import dataclass
from pathlib import Path
from typing import TYPE_CHECKING, Any

# The contests' report reader lives beside them; the path is resolved here so the script runs from
# any directory.
sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "contests"))

import reports

if TYPE_CHECKING:
    import argparse
    from collections.abc import Callable, Iterator, Mapping, Sequence


@dataclass(frozen=True, slots=True)
class Calibrated:
    """A timed process's sampling: its count, median sample span in clock steps and warmup."""

    calls: int
    span_steps: float
    warmup_samples: int
    timing_ms: float
    fixed: bool


type Key = tuple[str, str]


def _calibrated(time: Mapping[str, Any]) -> Calibrated:
    sampling = time["sampling"]
    calls = reports.whole(sampling["callsPerSample"], "callsPerSample")
    fixed = sampling["callsPerSampleFixed"]
    if not isinstance(fixed, bool):
        msg = f"callsPerSampleFixed {fixed!r} is not a boolean"
        raise ValueError(msg)  # noqa: TRY004 - a report value of the wrong type is bad data, which callers catch as ValueError
    # The report keeps per-call statistics only; a sample's span is its per-call median times its
    # calls.
    span_ns = reports.above_zero(time["stats"]["median"], "median") * calls
    return Calibrated(
        calls,
        span_ns / reports.above_zero(sampling["timerResolutionNs"], "timerResolutionNs"),
        reports.whole(sampling["warmupSampleCount"], "warmupSampleCount"),
        reports.finite(sampling["timingMs"], "timingMs"),
        fixed,
    )


def load_calibration(paths: Sequence[Path]) -> dict[Key, list[Calibrated]]:
    """Reads the sampling of every timed process of `paths`.

    Args:
        paths: The repset report files; a path ending in `.gz` is read as a gzipped report.

    Returns:
        Per (runtime, body), its timed processes; a body none of whose processes timed it maps to
        an empty list.

    Raises:
        ReportError: A file cannot be read, is not a repset report, is the report of an
            interrupted run, or holds a result that lacks a field or holds a field of the wrong type
            or out of range, the per-call median among them.
    """
    cells: defaultdict[Key, list[Calibrated]] = defaultdict(list)
    for path in paths:
        with reports.fields_of(path):
            for result in reports.read_results(path):
                processes = cells[result["runtime"]["name"], result["name"]]
                processes += [
                    _calibrated(m["time"]) for m in result["measurements"] if m["time"] is not None
                ]
    return dict(cells)


def _count(value: float) -> str:
    return f"{value:.10g}"


def _row(runtime: str, body: str, processes: Sequence[Calibrated]) -> list[str]:
    if not processes:
        return [runtime, body, "0", *[reports.NOT_AVAILABLE] * 6, ""]
    spans = [process.span_steps for process in processes]
    warmups = [process.warmup_samples for process in processes]
    mark = "fixed" if all(process.fixed for process in processes) else ""
    return [
        runtime,
        body,
        str(len(processes)),
        _count(statistics.median(process.calls for process in processes)),
        f"{statistics.median(spans):.4g}",
        f"{min(spans):.4g}",
        _count(statistics.median(warmups)),
        _count(max(warmups)),
        f"{statistics.median(process.timing_ms for process in processes):.0f}",
        mark,
    ]


def _calibration_table(options: argparse.Namespace) -> str:
    rows = [
        _row(runtime, body, processes)
        for (runtime, body), processes in sorted(load_calibration(options.reports).items())
    ]
    header = ["runtime", "body", "n", "calls", "span", "lowest", "warmup", "max", "ms", "count"]
    return reports.table(
        "Calibration: calls per sample, median sample's span in clock steps, warmup, timing",
        header,
        rows,
    )


TABLES: dict[str, Callable[[argparse.Namespace], str]] = {"calibration": _calibration_table}


def _report(options: argparse.Namespace) -> Iterator[str]:
    return reports.build_tables(TABLES, options.table, options)


def main(argv: Sequence[str] | None = None) -> int:
    """Prints the calibration table for the reports `argv` names.

    Args:
        argv: The command's arguments, or `None` for the process's own.

    Returns:
        0 on success; 2 when a file cannot be read, is not a repset report, is the report of an
        interrupted run, or holds a result that lacks a field or holds a field of the wrong type or
        out of range, the per-call median among them. The error goes to stderr.

    Raises:
        SystemExit: With status 0 after `--help`, and with status 2 when argparse rejects the
            arguments, an unknown `--table` name among them.
    """
    return reports.run(reports.parser(__doc__, TABLES), _report, argv)


if __name__ == "__main__":
    sys.exit(main())
