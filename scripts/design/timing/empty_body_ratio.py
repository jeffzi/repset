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

import argparse
import json
import math
import re
import statistics
import sys
from collections import defaultdict
from collections.abc import Callable, Collection, Iterable, Iterator, Mapping, Sequence
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from scipy import stats

# The contests' report reader lives beside them; the path is resolved here so the script runs from
# any directory.
sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "contests"))

import reports

KEPT_FILE = re.compile(r"^(node|bun)-(.+)\.jsonl$")
ROUND_FILE = re.compile(r"^round-(\d+)\.json$")
SIDE_FIELDS = ("min", "p25", "median", "p75", "mean", "sd")
LINE_FIELDS = ("round", "runtime", "body", "measured", "empty", "clockStepNs", "error")
# The confidence of every bound the tables print.
CONFIDENCE = 0.95
# The percentile whose upper bound is printed; its mirror, 1 - TAIL_QUANTILE, gets the lower bound.
TAIL_QUANTILE = 0.99
OPTIMIZED_AWAY = "optimized-away"


@dataclass(frozen=True, slots=True)
class Side:
    """One side of a process's reading, in nanoseconds per call."""

    median: float
    mean: float
    sd: float


@dataclass(frozen=True, slots=True)
class Reading:
    """A process's reading of its body and of the empty body of its kind."""

    measured: Side
    empty: Side


@dataclass(slots=True)
class KeptCell:
    """The processes of one directory, runtime and body: how many ran, and the readings of those that did not fail."""

    processes: int = 0
    readings: list[Reading] = field(default_factory=list)

    @property
    def failures(self) -> int:
        """How many processes failed."""
        return self.processes - len(self.readings)


@dataclass(slots=True)
class CheckedCell:
    """The processes of one runtime and body in repset reports."""

    processes: int = 0
    optimized_away: int = 0
    ratios: list[float] = field(default_factory=list)


type Key = tuple[str, str]
# A directory's name and a runtime: where a probe's cells were read.
type Location = tuple[str, str]
# A directory's name, a runtime and a body.
type CellKey = tuple[str, str, str]


def _side(value: Any, name: str) -> Side:
    if not isinstance(value, dict):
        raise ValueError(f"{name} {value!r} is not a side")
    numbers = {key: reports.finite(value[key], f"{name}.{key}") for key in SIDE_FIELDS}
    calls = value["callsPerSample"]
    if isinstance(calls, bool) or not isinstance(calls, int):
        raise ValueError(f"{name}.callsPerSample {calls!r} is not a whole number")
    return Side(numbers["median"], numbers["mean"], numbers["sd"])


def _reading(line: Mapping[str, Any]) -> Reading | None:
    """The reading of a kept line, or `None` for a process that failed."""
    missing = [name for name in LINE_FIELDS if name not in line]
    if missing:
        raise ValueError(f"a line lacks {', '.join(missing)}")
    sides = (line["measured"], line["empty"], line["clockStepNs"])
    if line["error"] is not None:
        if not isinstance(line["error"], str) or any(side is not None for side in sides):
            raise ValueError("a failed line holds a reading")
        return None
    reports.finite(line["clockStepNs"], "clockStepNs")
    return Reading(_side(line["measured"], "measured"), _side(line["empty"], "empty"))


def _round(line: Mapping[str, Any]) -> int:
    value = line["round"]
    if isinstance(value, bool) or not isinstance(value, int):
        raise ValueError(f"round {value!r} is not a whole number")
    return value


def _read_kept(path: Path, cell: KeptCell, rounds: Collection[int]) -> None:
    try:
        text = path.read_text(encoding="utf8")
    except OSError as error:
        raise reports.ReportError(f"cannot read {path}: {error.strerror}") from error
    except UnicodeDecodeError as error:
        raise reports.ReportError(f"{path} is not a kept file of the probe: {error}") from error
    for number, text_line in enumerate(text.splitlines(), start=1):
        try:
            line = json.loads(text_line)
            if not isinstance(line, dict):
                raise ValueError("a line is not a JSON object")
            reading = _reading(line)
            accepted = _round(line) in rounds
        except (ValueError, KeyError, TypeError) as error:
            raise reports.ReportError(f"{path} is not a kept file of the probe: line {number}: {error}") from error
        if not accepted:
            continue
        cell.processes += 1
        if reading is not None:
            cell.readings.append(reading)


def load_kept(directories: Sequence[Path]) -> dict[CellKey, KeptCell]:
    """Reads the kept files of every directory, per directory, runtime and body, as the probe counts them.

    A line whose round keeps no `round-NN.json` in its directory is dropped, as the probe drops it.

    Args:
        directories: The probe's `--out` directories.

    Returns:
        Per (directory name, runtime, body), its processes.

    Raises:
        ReportError: A directory or kept file cannot be read, a kept file is not valid UTF-8 JSON
            lines or has a line that lacks a field or holds a value of the wrong type, or two
            directories share a name, which would pool their cells into one.
    """
    cells: defaultdict[CellKey, KeptCell] = defaultdict(KeptCell)
    named: dict[str, Path] = {}
    for directory in directories:
        try:
            paths = sorted(directory.iterdir())
        except OSError as error:
            raise reports.ReportError(f"cannot read {directory}: {error.strerror}") from error
        rounds = {
            int(match[1]) for path in paths if (match := ROUND_FILE.fullmatch(path.name)) is not None and path.is_file()
        }
        # Resolved so that `.` and `..` name the directory they stand for.
        name = directory.resolve().name
        if (earlier := named.setdefault(name, directory)) is not directory:
            raise reports.ReportError(f"{earlier} and {directory} share the name {name}: rename one")
        for path in paths:
            match = KEPT_FILE.fullmatch(path.name)
            if match is not None and path.is_file():
                _read_kept(path, cells[name, match[1], match[2]], rounds)
    return dict(cells)


def _tail_rank(n: int) -> int | None:
    """The 1-based rank k of the 95 % upper bound of the 99th percentile of n values, or `None` when n is too few."""
    if n == 0:
        return None
    rank = int(stats.binom.ppf(CONFIDENCE, n, TAIL_QUANTILE)) + 1
    return rank if rank <= n else None


@dataclass(frozen=True, slots=True)
class Spread:
    """The lowest value, the 1st percentile's lower bound, the median, the 99th's upper bound and the highest."""

    lowest: float
    low_bound: float | None
    median: float
    high_bound: float | None
    highest: float


def spread(values: Sequence[float]) -> Spread | None:
    """The extremes, median and order-statistic bounds of `values`, or `None` when there are none.

    Args:
        values: The values, in any order.

    Returns:
        Their spread; a bound is `None` when `values` are too few to give it.
    """
    if not values:
        return None
    ordered = sorted(values)
    n = len(ordered)
    rank = _tail_rank(n)
    return Spread(
        ordered[0],
        None if rank is None else ordered[n - rank],
        statistics.median(ordered),
        None if rank is None else ordered[rank - 1],
        ordered[-1],
    )


def _divided(numerator: float, denominator: float) -> float:
    """`numerator / denominator`, an infinity of the numerator's sign over 0, and 0 for 0 / 0."""
    if denominator:
        return numerator / denominator
    return math.copysign(math.inf, numerator) if numerator else 0.0


def _difference(reading: Reading) -> float:
    larger_sd = max(reading.measured.sd, reading.empty.sd)
    return _divided(reading.measured.median - reading.empty.median, larger_sd)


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
    """What the tables read: the probe's directories, repset reports, and the decision set's directories."""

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
            *_spread_columns([_divided(r.measured.median, r.empty.median) for r in cell.readings]),
        ]
        for key, cell in cells
    ]
    means = [
        [*key, *_spread_columns([_divided(r.measured.mean, r.empty.mean) for r in cell.readings])]
        for key, cell in cells
    ]
    readings = []
    for key, cell in cells:
        if not cell.readings:
            readings.append([*key, *[reports.NOT_AVAILABLE] * 4])
            continue
        differences = [_difference(reading) for reading in cell.readings]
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
                "Medians over processes in ns, and d = (body median - empty median) / larger sample SD",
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
            cell.ratios.append(reports.finite(time["checks"]["ratioToEmptyBody"], "ratioToEmptyBody"))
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
    """The exact one-sided 95 % upper bound on a share seen as `failures` of `processes` (Clopper-Pearson).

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
    return reports.table("repset's checks.ratioToEmptyBody, and processes failed in optimized-away", header, rows)


@dataclass(frozen=True, slots=True)
class Kind:
    """A kind of case, the bodies that place its threshold, and how the threshold is placed."""

    name: str
    nothing: str
    placing: str
    # Shared-state cases place a threshold outside today's at the geometric mean of N and L, and fall
    # back on the difference statistic; per-call cases place it just above N.
    shared_state: bool
    pure: str | None = None
    twin: str | None = None
    # The runtime whose cells alone place it; `None` places it from every runtime's.
    runtime: str | None = None

    def covers(self, key: CellKey) -> bool:
        """Whether the cell `key` names is one this kind places from."""
        _, runtime, body = key
        return body.startswith(PER_CALL_PREFIX) != self.shared_state and self.runtime in (None, runtime)


# repset judges shared-state cases by a different statistic on each runtime, so each runtime's cells
# place its own threshold.
SHARED_STATE_NODE, SHARED_STATE_BUN = (
    Kind(
        f"shared-state {runtime}",
        "nothing",
        "object-2",
        shared_state=True,
        pure="roots-4-unused",
        twin="roots-4",
        runtime=runtime,
    )
    for runtime in ("node", "bun")
)
PER_CALL = Kind("per-call", "per-call-nothing", "per-call-sort", shared_state=False)
KINDS = (SHARED_STATE_NODE, SHARED_STATE_BUN, PER_CALL)
PER_CALL_PREFIX = "per-call-"
# Today's empty-body threshold, in hundredths.
TODAY_CENTS = 142
# The share of processes past a tail bound when the bound is right: 1 % past the 1st or 99th percentile.
TAIL_SHARE = 0.01
CONFIRMATION_LEVEL = 1 - CONFIDENCE


def _ratio_of(reading: Reading) -> float:
    return _divided(reading.measured.median, reading.empty.median)


def _bounded(count: int) -> bool:
    """Whether `count` values give both tail bounds."""
    return _tail_rank(count) is not None


def _bound(values: Sequence[float], *, high: bool) -> float:
    found = spread(values)
    bound = None if found is None else found.high_bound if high else found.low_bound
    if bound is None:
        raise ValueError(f"{len(values)} values give no tail bound")
    return bound


def _fold(value: float, reference: float) -> float:
    """exp(|log value - log reference|): the larger over the smaller, so distances on the log scale compare."""
    return _divided(max(value, reference), min(value, reference))


@dataclass(frozen=True, slots=True)
class PureCell:
    """The pure body's processes in one directory and runtime, and the readings of those that count as removed."""

    processes: int
    removed: list[Reading]

    @property
    def on_removed_side(self) -> bool:
        """Whether enough of its processes count as removed for the cell to join the removed side."""
        return _bounded(len(self.removed))


def _pure_cells(kind: Kind, cells: Mapping[CellKey, KeptCell]) -> dict[Location, PureCell]:
    """Per directory and runtime whose do-nothing body and twin both read, the pure body's processes, classed."""
    if kind.pure is None or kind.twin is None:
        return {}
    classed = {}
    for (directory, runtime, body), cell in cells.items():
        nothing, twin = (cells.get((directory, runtime, name)) for name in (kind.nothing, kind.twin))
        if body != kind.pure or nothing is None or twin is None or not nothing.readings or not twin.readings:
            continue
        removed_at = statistics.median(map(_ratio_of, nothing.readings))
        kept_at = statistics.median(map(_ratio_of, twin.readings))
        removed = [r for r in cell.readings if _fold(_ratio_of(r), removed_at) < _fold(_ratio_of(r), kept_at)]
        classed[directory, runtime] = PureCell(len(cell.readings), removed)
    return classed


def _cents_above(value: float) -> float:
    """The lowest two-decimal value above `value`, in hundredths; rounding first keeps 0.29 from reading 28.99."""
    return value if math.isinf(value) else math.floor(round(value * 100, 6)) + 1


def _cents_at_or_below(value: float) -> float:
    """The highest two-decimal value at or under `value`, in hundredths."""
    return value if math.isinf(value) else math.floor(round(value * 100, 6))


@dataclass(frozen=True, slots=True)
class Range:
    """A placement on one statistic: N, the placing body's L, and the two-decimal values t with N < t ≤ L."""

    n: float
    l: float
    lowest: float
    highest: float

    @property
    def qualifies(self) -> bool:
        """Whether a two-decimal value lies above N and at or under L."""
        return self.lowest <= self.highest


def _range(removed: Iterable[Sequence[float]], placing: Iterable[Sequence[float]]) -> Range:
    n = max(_bound(values, high=True) for values in removed)
    l = min(_bound(values, high=False) for values in placing)
    return Range(n, l, _cents_above(n), _cents_at_or_below(l))


def _nearest_geometric(found: Range) -> float:
    """The two-decimal value in range nearest the geometric mean of N and L, in hundredths."""
    middle = math.sqrt(found.n * found.l) * 100
    if not math.isfinite(middle):
        return found.lowest
    return min(max(round(middle), found.lowest), found.highest)


@dataclass(frozen=True, slots=True)
class Placement:
    """Where one kind's threshold goes, or which cells were too few to place it."""

    kind: Kind
    cells: Mapping[CellKey, KeptCell]
    pure: Mapping[Location, PureCell]
    unplaced: list[tuple[CellKey, int]] = field(default_factory=list)
    ratio: Range | None = None
    difference: Range | None = None
    outcome: str | None = None
    threshold: float | None = None


def _locations(cells: Iterable[CellKey]) -> list[Location]:
    return sorted({(directory, runtime) for directory, runtime, _ in cells})


def _unplaced(kind: Kind, cells: Mapping[CellKey, KeptCell]) -> list[tuple[CellKey, int]]:
    """The cells under the processes a placement needs, each with how many read."""

    def read(key: CellKey) -> int:
        cell = cells.get(key)
        return 0 if cell is None else len(cell.readings)

    unplaced = []
    for directory, runtime in _locations(cells):
        for body in (kind.nothing, kind.placing):
            count = read((directory, runtime, body))
            if not _bounded(count):
                unplaced.append(((directory, runtime, body), count))
        # The pure body is classed against its twin's median, which any reading gives.
        if kind.pure and kind.twin:
            twin = (directory, runtime, kind.twin)
            if read((directory, runtime, kind.pure)) and read(twin) == 0:
                unplaced.append((twin, 0))
    return unplaced


def place(kind: Kind, cells: Mapping[CellKey, KeptCell]) -> Placement:
    """Places one kind's threshold from every cell of its runtime, or of every runtime, by the record's fixed procedure.

    Args:
        kind: The kind of case.
        cells: The cells, per (directory name, runtime, body); those of another runtime than the
            kind's are not read.

    Returns:
        The placement; it holds no outcome when a cell was too few or no cell was read.
    """
    cells = {key: cell for key, cell in cells.items() if kind.runtime in (None, key[1])}
    pure = _pure_cells(kind, cells)
    unplaced = _unplaced(kind, cells)
    locations = _locations(cells)
    if unplaced or not locations:
        return Placement(kind, cells, pure, unplaced)
    removed = [cells[directory, runtime, kind.nothing].readings for directory, runtime in locations]
    removed += [cell.removed for cell in pure.values() if cell.on_removed_side]
    placing = [cells[directory, runtime, kind.placing].readings for directory, runtime in locations]
    ratio = _range(
        [list(map(_ratio_of, readings)) for readings in removed],
        [list(map(_ratio_of, readings)) for readings in placing],
    )
    difference = (
        _range(
            [list(map(_difference, readings)) for readings in removed],
            [list(map(_difference, readings)) for readings in placing],
        )
        if kind.shared_state
        else None
    )
    if ratio.qualifies:
        if ratio.lowest <= TODAY_CENTS <= ratio.highest:
            return Placement(kind, cells, pure, [], ratio, difference, f"keeps {TODAY_CENTS / 100:.2f}", TODAY_CENTS / 100)
        cents = _nearest_geometric(ratio) if kind.shared_state else ratio.lowest
        return Placement(kind, cells, pure, [], ratio, difference, f"threshold {cents / 100:.2f}", cents / 100)
    if difference is None:
        outcome = "keeps today's check"
    elif difference.qualifies:
        outcome = "separates by the difference only"
    else:
        outcome = "nothing separates"
    return Placement(kind, cells, pure, [], ratio, difference, outcome)


def _pure_status(cell: PureCell, threshold: float | None) -> list[str]:
    if not cell.removed:
        return ["not removed here"]
    if cell.on_removed_side:
        return ["removed"]
    status = [f"{len(cell.removed)} of {cell.processes} removed"]
    if threshold is not None:
        status.append(f"{sum(_ratio_of(r) >= threshold for r in cell.removed)} at or above")
    return status


def _range_rows(kind: Kind, statistic: str, found: Range) -> list[list[str]]:
    verdict = "qualifies" if found.qualifies else "does not qualify"
    return [
        [kind.name, statistic, "N", f"{found.n:.3f}"],
        [kind.name, statistic, "L", kind.placing, f"{found.l:.3f}", verdict],
    ]


def _passes(cell: KeptCell, threshold: float) -> str:
    ratios = list(map(_ratio_of, cell.readings))
    if not _bounded(len(ratios)):
        return reports.NOT_AVAILABLE
    return "passes" if _bound(ratios, high=False) >= threshold else "fails"


def _placement_rows(placement: Placement) -> list[list[str]]:
    kind = placement.kind
    if placement.unplaced:
        return [[kind.name, "no placement", *key, f"{count} processes"] for key, count in placement.unplaced]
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
    title = "Placement per kind: the pure body's cells, N and L per statistic, the outcome, each body at it"
    return "\n".join([title, *_lines(rows)])


def contradicting_count(processes: int, counts: int) -> int:
    """The smallest count k whose exact binomial chance P(X ≥ k), at a true share of 1 %, is at most 0.05 / counts.

    Args:
        processes: The cell's processes read.
        counts: The number of counts read together, over which the 0.05 is shared.

    Returns:
        k, from 1 to `processes` + 1.
    """
    level = CONFIRMATION_LEVEL / counts
    return next(k for k in range(processes + 2) if stats.binom.sf(k - 1, processes, TAIL_SHARE) <= level)


def _removed_runtimes(placement: Placement) -> set[str]:
    """The runtimes whose pure body is on the removed side in every directory that classed it."""
    return {
        runtime
        for _, runtime in placement.pure
        if all(cell.on_removed_side for (_, classed), cell in placement.pure.items() if classed == runtime)
    }


def _counts(decided: Placement, other: Placement, threshold: float) -> list[tuple[str, str, str, int, int]]:
    """Per cell of the other set, the removed side's processes at or above `threshold`, and the placing body's under it.

    The decision set's directories need not be named as the other set's, so a pure cell is matched
    to the decision by its runtime: it is counted only when the pure body is on the removed side in
    every decision directory of that runtime, which holds whichever of them read the same CPU and
    load.
    """
    kind = decided.kind
    decided_runtimes = _removed_runtimes(decided)
    counted = []
    for directory, runtime in _locations(other.cells):
        nothing = other.cells.get((directory, runtime, kind.nothing))
        if nothing is not None and nothing.readings:
            ratios = list(map(_ratio_of, nothing.readings))
            counted.append((directory, runtime, kind.nothing, sum(ratio >= threshold for ratio in ratios), len(ratios)))
        other_pure = other.pure.get((directory, runtime))
        if kind.pure and other_pure and other_pure.on_removed_side and runtime in decided_runtimes:
            ratios = list(map(_ratio_of, other_pure.removed))
            counted.append((directory, runtime, kind.pure, sum(ratio >= threshold for ratio in ratios), len(ratios)))
        placing = other.cells.get((directory, runtime, kind.placing))
        if placing is not None and placing.readings:
            ratios = list(map(_ratio_of, placing.readings))
            counted.append((directory, runtime, kind.placing, sum(ratio < threshold for ratio in ratios), len(ratios)))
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
        row = [kind_name, directory, runtime, body, str(count), str(processes), str(k), str(len(counted)), verdict]
        rows.append(row)
    header = ["kind", *CELL_HEADER, "count", "processes", "k", "counts", "verdict"]
    title = "Counts at the decision's threshold: removed side at or above it, placing body under it"
    tables = [reports.table(title, header, rows)]
    if unconfirmed:
        tables.append("\n".join(["Kinds the decision gave no threshold: both placements", *_lines(unconfirmed)]))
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
        raise reports.ReportError("the confirmation table needs --decision")
    names = [options.table] if options.table else [name for name in TABLES if name != CONFIRMATION or inputs.decision]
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
        run or holds a result with a field of the wrong type, or when the confirmation table is named without `--decision`. The error
        goes to stderr.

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
