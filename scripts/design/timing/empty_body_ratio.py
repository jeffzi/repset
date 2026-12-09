# A script directory on the import path, not a package: it holds no __init__.py.
# ruff: noqa: INP001
"""Prints how each body reads against the empty body of its kind, per runtime.

Give it the `--out` directories of `measure-empty-body-ratio.ts`: each holds, per runtime and body,
`<runtime>-<body>.jsonl`, one line per process with its body's reading (`measured`) and the empty
body's (`empty`), or the process's `error`. Each directory holds one CPU and load, so a body on one
runtime in one directory is a cell, never pooled with another directory's; a row names its
directory by its last path component. A line counts only when its round keeps a `round-NN.json` in
that directory, as the probe counts it. The header and the `rejected/` folder are not read.
`--table <name>` prints one table alone; with no `--table`, every table prints, the confirmation
only when `--decision` is given:

- **cells**: per directory (`dir`), runtime and body, the processes (`n`) and how many failed; for
  the ratio of medians (measured median / empty median, per process) its lowest value, the 95 %
  lower bound of its 1st percentile, its median, the 95 % upper bound of its 99th percentile and
  its highest value; the
  same five for the ratio of means; the median over processes of the body's and the empty body's
  medians, in nanoseconds; and the lowest and highest difference of the two medians over the larger
  of the two sides' sample standard deviations. The bounds are exact distribution-free order
  statistics: the upper bound of the 99th percentile is the smallest X(k) with
  P(Binomial(n, 0.99) < k) ≥ 0.95, the lower bound of the 1st percentile symmetric. Under 299
  processes no order statistic gives them and they print n/a.
- **checks**: from the repset reports `--reports` names, of the same bench, per runtime and body
  the lowest and median `checks.ratioToEmptyBody`, and how many processes failed in
  `optimized-away` as `k of n`, with the exact one-sided 95 % upper bound on that share
  (Clopper-Pearson).
- **placement**: the threshold the record's fixed procedure places from every cell passed, once for
  shared-state cases on each runtime, from that runtime's cells alone, and once for per-call cases
  (a body named `per-call-…`) from every runtime's. The removed side is
  the kind's do-nothing body and, for shared-state cases, the pure body `roots-4-unused` in each
  directory and runtime where 299 or more of its processes count as removed: nearer, on the log
  scale, to the median ratio of medians of the do-nothing body in that directory and runtime than
  to that of `roots-4` there. N is the highest upper bound of the
  99th percentile of the ratio of medians over the removed side's cells; L is the lowest lower bound
  of the 1st percentile of the placing body's (`object-2`, `per-call-sort`) over its cells. The
  placing body qualifies when a two-decimal t with N < t ≤ L exists. The outcome is `keeps 1.42`
  when 1.42 is such a t; `threshold <t>` for another, the one nearest the geometric mean of N and L
  for shared-state cases and the lowest for per-call cases; otherwise `keeps today's check` for
  per-call cases, and for shared-state cases `separates by the difference only` or `nothing
  separates` as the same placement on the difference statistic qualifies or not. It prints the pure
  body's cells (`not removed here`, `k of n removed` with how many read at or above the threshold,
  or `removed`), N and L on each statistic, the outcome, and whether each other real body's 1st
  percentile lower bound passes the threshold. A do-nothing or placing cell under 299 processes
  gives no placement and is named instead.
- **confirmation**: places the threshold from the `--decision` directories' cells, then counts, per
  cell of the directories passed, the removed side's processes at or above it and the placing
  body's under it; of the pure body only processes classed as removed, in cells on the removed side
  whose runtime has the pure body on the removed side in every decision directory. A count
  contradicts at k or more, k the smallest count whose exact
  binomial chance P(X ≥ k) at a true share of 1 % and the cell's processes is at most 0.05 over the
  number of counts read. A kind the decision gave no threshold gets both sets' placements instead.

Usage: uv run --locked scripts/design/timing/empty_body_ratio.py <dir>... [--table <name>]
    [--reports <report>...] [--decision <dir>...]
"""

import statistics
import sys
from collections import defaultdict
from dataclasses import dataclass, field
from pathlib import Path
from typing import TYPE_CHECKING, Any

from scipy import stats

# The contests' report reader lives beside them; the path is resolved here so the script runs from
# any directory.
sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "contests"))

import reports
from kept_files import KeptCell, load_kept
from thresholds import (
    CONFIDENCE,
    CONFIRMATION_LEVEL,
    KINDS,
    TAIL_SHARE,
    Kind,
    Placement,
    PureCell,
    Range,
    bound,
    bounded,
    cell_locations,
    difference_of,
    divided,
    place,
    ratio_of,
    spread,
)

if TYPE_CHECKING:
    import argparse
    from collections.abc import Callable, Iterable, Iterator, Mapping, Sequence

OPTIMIZED_AWAY = "optimized-away"


@dataclass(slots=True)
class CheckedCell:
    """The processes of one runtime and body in repset reports."""

    processes: int = 0
    optimized_away: int = 0
    ratios: list[float] = field(default_factory=list)


type Key = tuple[str, str]


def _spread_columns(values: Sequence[float]) -> list[str]:
    found = spread(values)
    if found is None:
        return [reports.NOT_AVAILABLE] * 5
    figures = (found.lowest, found.low_bound, found.median, found.high_bound, found.highest)
    return [reports.figure(value, ".3f") for value in figures]


RATIO_HEADER = ["lowest", "p1 bound", "median", "p99 bound", "highest"]
CELL_HEADER = ["dir", "runtime", "body"]


@dataclass(frozen=True, slots=True)
class Inputs:
    """What the tables read: probe directories, repset reports, decision set directories."""

    directories: Sequence[Path]
    reports: Sequence[Path]
    decision: Sequence[Path]


def _cells_table(inputs: Inputs) -> str:
    cells = sorted(load_kept(inputs.directories).items())
    medians = [
        [
            *key,
            str(cell.processes),
            str(cell.failures),
            *_spread_columns([divided(r.measured.median, r.empty.median) for r in cell.readings]),
        ]
        for key, cell in cells
    ]
    means = [
        [*key, *_spread_columns([divided(r.measured.mean, r.empty.mean) for r in cell.readings])]
        for key, cell in cells
    ]
    readings = []
    for key, cell in cells:
        if not cell.readings:
            readings.append([*key, *[reports.NOT_AVAILABLE] * 4])
            continue
        differences = [difference_of(reading) for reading in cell.readings]
        readings.append(
            [
                *key,
                f"{statistics.median(r.measured.median for r in cell.readings):.1f}",
                f"{statistics.median(r.empty.median for r in cell.readings):.1f}",
                f"{min(differences):.2f}",
                f"{max(differences):.2f}",
            ]
        )
    return "\n\n".join(
        [
            reports.table(
                "Ratio of medians, measured median / empty median per process; bounds at 95 %",
                [*CELL_HEADER, "n", "failed", *RATIO_HEADER],
                medians,
            ),
            reports.table(
                "Ratio of means, measured mean / empty mean per process; bounds at 95 %",
                [*CELL_HEADER, *RATIO_HEADER],
                means,
            ),
            reports.table(
                "Medians over processes in ns, and"
                " d = (body median - empty median) / larger sample SD",
                [*CELL_HEADER, "body ns", "empty ns", "lowest d", "highest d"],
                readings,
            ),
        ]
    )


def _checked(result: Mapping[str, Any], cell: CheckedCell) -> None:
    for measurement in result["measurements"]:
        cell.processes += 1
        time = measurement["time"]
        if time is not None:
            cell.ratios.append(
                reports.finite(time["checks"]["ratioToEmptyBody"], "ratioToEmptyBody")
            )
    if result["status"] == "failed" and result["error"]["phase"] == OPTIMIZED_AWAY:
        cell.optimized_away += 1


def load_checks(paths: Sequence[Path]) -> dict[Key, CheckedCell]:
    """Reads each process's ratio to the empty body, and whether it failed in `optimized-away`.

    Args:
        paths: The repset report files; a path ending in `.gz` is read as a gzipped report.

    Returns:
        Per (runtime, body), its processes.

    Raises:
        ReportError: A file cannot be read, is not a repset report, is the report of an
            interrupted run, or holds a result that lacks a field or holds a field of the wrong type
            or out of range, a ratio that is not a finite number among them.
    """
    cells: defaultdict[Key, CheckedCell] = defaultdict(CheckedCell)
    for path in paths:
        with reports.fields_of(path):
            for result in reports.read_results(path):
                _checked(result, cells[result["runtime"]["name"], result["name"]])
    return dict(cells)


def upper_share_bound(failures: int, processes: int) -> float:
    """The exact one-sided 95 % upper bound on a share seen as `failures` of `processes`.

    The bound is Clopper-Pearson's.

    Args:
        failures: How many processes failed.
        processes: How many processes ran, 1 or more.

    Returns:
        The bound, between 0 and 1.
    """
    if failures == processes:
        return 1.0
    return float(stats.beta.ppf(CONFIDENCE, failures + 1, processes - failures))


def _checks_table(inputs: Inputs) -> str:
    rows = []
    for (runtime, body), cell in sorted(load_checks(inputs.reports).items()):
        lowest, median = (
            (f"{min(cell.ratios):.3f}", f"{statistics.median(cell.ratios):.3f}")
            if cell.ratios
            else (reports.NOT_AVAILABLE, reports.NOT_AVAILABLE)
        )
        rows.append(
            [
                runtime,
                body,
                lowest,
                median,
                f"{cell.optimized_away} of {cell.processes}",
                reports.percent(upper_share_bound(cell.optimized_away, cell.processes), 1),
            ]
        )
    header = ["runtime", "body", "lowest", "median", OPTIMIZED_AWAY, "share high 95%"]
    return reports.table(
        "repset's checks.ratioToEmptyBody, and processes failed in optimized-away", header, rows
    )


def _pure_status(cell: PureCell, threshold: float | None) -> list[str]:
    if not cell.removed:
        return ["not removed here"]
    if cell.on_removed_side:
        return ["removed"]
    status = [f"{len(cell.removed)} of {cell.processes} removed"]
    if threshold is not None:
        status.append(f"{sum(ratio_of(r) >= threshold for r in cell.removed)} at or above")
    return status


def _range_rows(kind: Kind, statistic: str, found: Range) -> list[list[str]]:
    verdict = "qualifies" if found.qualifies else "does not qualify"
    return [
        [kind.name, statistic, "N", f"{found.n:.3f}"],
        [kind.name, statistic, "L", kind.placing, f"{found.l:.3f}", verdict],
    ]


def _passes(cell: KeptCell, threshold: float) -> str:
    ratios = list(map(ratio_of, cell.readings))
    if not bounded(len(ratios)):
        return reports.NOT_AVAILABLE
    return "passes" if bound(ratios, high=False) >= threshold else "fails"


def _placement_rows(placement: Placement) -> list[list[str]]:
    kind = placement.kind
    if placement.unplaced:
        return [
            [kind.name, "no placement", *key, f"{count} processes"]
            for key, count in placement.unplaced
        ]
    if placement.ratio is None or placement.outcome is None:
        return [[kind.name, "no placement", "no cell read"]]
    rows = [
        [kind.name, "pure body", *location, *_pure_status(cell, placement.threshold)]
        for location, cell in sorted(placement.pure.items())
    ]
    rows += _range_rows(kind, "ratio", placement.ratio)
    if placement.difference is not None:
        rows += _range_rows(kind, "difference", placement.difference)
    rows.append([kind.name, "outcome", placement.outcome])
    if placement.threshold is not None:
        placing = {kind.nothing, kind.placing, kind.pure}
        rows += [
            [kind.name, *key, _passes(cell, placement.threshold)]
            for key, cell in sorted(placement.cells.items())
            if kind.covers(key) and key[2] not in placing
        ]
    return rows


def _lines(rows: Iterable[Sequence[str]]) -> list[str]:
    return ["  ".join(row) for row in rows]


def _placement_table(inputs: Inputs) -> str:
    cells = load_kept(inputs.directories)
    rows = [row for kind in KINDS for row in _placement_rows(place(kind, cells))]
    title = (
        "Placement per kind: the pure body's cells, N and L per statistic, the outcome,"
        " each body at it"
    )
    return "\n".join([title, *_lines(rows)])


def contradicting_count(processes: int, counts: int) -> int:
    """The smallest count k whose exact binomial chance P(X ≥ k) is at most 0.05 / counts.

    The chance is taken at a true share of 1 %.

    Args:
        processes: The cell's processes read.
        counts: The number of counts read together, over which the 0.05 is shared.

    Returns:
        k, from 1 to `processes` + 1.
    """
    level = CONFIRMATION_LEVEL / counts
    return next(
        k for k in range(processes + 2) if stats.binom.sf(k - 1, processes, TAIL_SHARE) <= level
    )


def _removed_runtimes(placement: Placement) -> set[str]:
    """The runtimes whose pure body is on the removed side in every directory that classed it."""
    return {
        runtime
        for _, runtime in placement.pure
        if all(
            cell.on_removed_side
            for (_, classed), cell in placement.pure.items()
            if classed == runtime
        )
    }


def _counts(
    decided: Placement, other: Placement, threshold: float
) -> list[tuple[str, str, str, int, int]]:
    """Per cell of the other set, the processes on the wrong side of `threshold`.

    The removed side's processes count at or above it, the placing body's under it.

    The decision set's directories need not be named as the other set's, so a pure cell is matched
    to the decision by its runtime: it is counted only when the pure body is on the removed side in
    every decision directory of that runtime, which holds whichever of them read the same CPU and
    load.

    Args:
        decided: The decision set's placement.
        other: The other set's placement, whose cells are counted.
        threshold: The threshold the decision placed.

    Returns:
        Per counted cell, its directory, runtime and body, its readings on the wrong side of
        `threshold`, and its readings in all.
    """
    kind = decided.kind
    decided_runtimes = _removed_runtimes(decided)
    counted = []
    for directory, runtime in cell_locations(other.cells):
        nothing = other.cells.get((directory, runtime, kind.nothing))
        if nothing is not None and nothing.readings:
            ratios = list(map(ratio_of, nothing.readings))
            counted.append(
                (
                    directory,
                    runtime,
                    kind.nothing,
                    sum(ratio >= threshold for ratio in ratios),
                    len(ratios),
                )
            )
        other_pure = other.pure.get((directory, runtime))
        if kind.pure and other_pure and other_pure.on_removed_side and runtime in decided_runtimes:
            ratios = list(map(ratio_of, other_pure.removed))
            counted.append(
                (
                    directory,
                    runtime,
                    kind.pure,
                    sum(ratio >= threshold for ratio in ratios),
                    len(ratios),
                )
            )
        placing = other.cells.get((directory, runtime, kind.placing))
        if placing is not None and placing.readings:
            ratios = list(map(ratio_of, placing.readings))
            counted.append(
                (
                    directory,
                    runtime,
                    kind.placing,
                    sum(ratio < threshold for ratio in ratios),
                    len(ratios),
                )
            )
    return counted


def _confirmation_table(inputs: Inputs) -> str:
    decision_cells, other_cells = load_kept(inputs.decision), load_kept(inputs.directories)
    counted: list[tuple[str, str, str, str, int, int]] = []
    unconfirmed: list[list[str]] = []
    for kind in KINDS:
        decided, other = place(kind, decision_cells), place(kind, other_cells)
        if decided.threshold is None:
            unconfirmed += [["decision", *row] for row in _placement_rows(decided)]
            unconfirmed += [["other", *row] for row in _placement_rows(other)]
            continue
        counted += [(kind.name, *count) for count in _counts(decided, other, decided.threshold)]
    rows = []
    for kind_name, directory, runtime, body, count, processes in counted:
        k = contradicting_count(processes, len(counted))
        verdict = "contradicts" if count >= k else "confirms"
        row = [
            kind_name,
            directory,
            runtime,
            body,
            str(count),
            str(processes),
            str(k),
            str(len(counted)),
            verdict,
        ]
        rows.append(row)
    header = ["kind", *CELL_HEADER, "count", "processes", "k", "counts", "verdict"]
    title = "Counts at the decision's threshold: removed side at or above it, placing body under it"
    tables = [reports.table(title, header, rows)]
    if unconfirmed:
        tables.append(
            "\n".join(
                ["Kinds the decision gave no threshold: both placements", *_lines(unconfirmed)]
            )
        )
    return "\n\n".join(tables)


CONFIRMATION = "confirmation"
TABLES: dict[str, Callable[[Inputs], str]] = {
    "cells": _cells_table,
    "checks": _checks_table,
    "placement": _placement_table,
    CONFIRMATION: _confirmation_table,
}


def _report(options: argparse.Namespace) -> Iterator[str]:
    inputs = Inputs(options.directories, options.reports, options.decision)
    if options.table == CONFIRMATION and not inputs.decision:
        msg = "the confirmation table needs --decision"
        raise reports.ReportError(msg)
    names = (
        [options.table]
        if options.table
        else [name for name in TABLES if name != CONFIRMATION or inputs.decision]
    )
    for name in names:
        yield TABLES[name](inputs)


def main(argv: Sequence[str] | None = None) -> int:
    """Prints every table for the directories and reports `argv` names, or the one `--table` names.

    Args:
        argv: The command's arguments, or `None` for the process's own.

    Returns:
        0 on success; 2 when a directory, kept file or report cannot be read, when a kept file is
        not valid JSON lines or has a line that lacks a field or holds a value of the wrong type, or
        when a file passed with `--reports` is not a repset report, is the report of an interrupted
        run or holds a result with a field of the wrong type, or when the confirmation table is
        named without `--decision`. The error goes to stderr.

    Raises:
        SystemExit: With status 0 after `--help`, and with status 2 when argparse rejects the
            arguments, an unknown `--table` name among them.
    """
    arguments = reports.described(__doc__)
    arguments.add_argument(
        "directories", nargs="+", type=Path, metavar="dir", help="an --out directory of the probe"
    )
    arguments.add_argument("--table", choices=TABLES, help="print this table alone")
    arguments.add_argument(
        "--reports",
        nargs="+",
        type=Path,
        default=[],
        metavar="report",
        help="a repset JSON report of empty-body-ratio.bench.ts, for the checks table",
    )
    arguments.add_argument(
        "--decision",
        nargs="+",
        type=Path,
        default=[],
        metavar="dir",
        help="an --out directory of the decision set, for the confirmation table",
    )
    return reports.run(arguments, _report, argv)


if __name__ == "__main__":
    sys.exit(main())
