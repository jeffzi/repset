# A script directory on the import path, not a package: it holds no __init__.py.
# ruff: noqa: INP001
"""Places each kind's empty-body threshold from the probe's cells, on their ratios' bounds."""

import math
import statistics
from dataclasses import dataclass, field
from typing import TYPE_CHECKING

from scipy import stats

if TYPE_CHECKING:
    from collections.abc import Iterable, Mapping, Sequence

    from kept_files import CellKey, KeptCell, Location, Reading

# The confidence of every bound the tables print.
CONFIDENCE = 0.95
# The percentile whose upper bound is printed; its mirror, 1 - TAIL_QUANTILE, gets the lower bound.
TAIL_QUANTILE = 0.99


def _tail_rank(n: int) -> int | None:
    """1-based rank k of the 95 % upper bound of n values' 99th percentile; `None` when too few."""
    if n == 0:
        return None
    rank = int(stats.binom.ppf(CONFIDENCE, n, TAIL_QUANTILE)) + 1
    return rank if rank <= n else None


@dataclass(frozen=True, slots=True)
class Spread:
    """Lowest value, 1st percentile's lower bound, median, 99th's upper bound, highest value."""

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


def divided(numerator: float, denominator: float) -> float:
    """`numerator / denominator`, an infinity of the numerator's sign over 0, and 0 for 0 / 0."""
    if denominator:
        return numerator / denominator
    return math.copysign(math.inf, numerator) if numerator else 0.0


def difference_of(reading: Reading) -> float:
    """The body's median minus the empty body's, over the larger of their SDs."""
    larger_sd = max(reading.measured.sd, reading.empty.sd)
    return divided(reading.measured.median - reading.empty.median, larger_sd)


@dataclass(frozen=True, slots=True)
class Kind:
    """A kind of case, the bodies that place its threshold, and how the threshold is placed."""

    name: str
    nothing: str
    placing: str
    # Shared-state cases place a threshold outside today's at the geometric mean of N and L, and
    # fall back on the difference statistic; per-call cases place it just above N.
    shared_state: bool
    pure: str | None = None
    twin: str | None = None
    # The runtime whose cells alone place it; `None` places it from every runtime's.
    runtime: str | None = None

    def covers(self, key: CellKey) -> bool:
        """Whether the cell `key` names is one this kind places from."""
        _, runtime, body = key
        return body.startswith(PER_CALL_PREFIX) != self.shared_state and self.runtime in (
            None,
            runtime,
        )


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
# The share of processes past a tail bound when the bound is right: 1 % past the 1st or 99th
# percentile.
TAIL_SHARE = 0.01
CONFIRMATION_LEVEL = 1 - CONFIDENCE


def ratio_of(reading: Reading) -> float:
    """The body's median over the empty body's."""
    return divided(reading.measured.median, reading.empty.median)


def bounded(count: int) -> bool:
    """Whether `count` values give both tail bounds."""
    return _tail_rank(count) is not None


def bound(values: Sequence[float], *, high: bool) -> float:
    """The 99th percentile's upper bound of `values`, or the 1st percentile's lower bound.

    Args:
        values: The values, in any order.
        high: Whether to give the upper bound of the 99th percentile rather than the lower bound of
            the 1st.

    Returns:
        The bound.

    Raises:
        ValueError: `values` are too few to give a tail bound.
    """
    found = spread(values)
    tail = None if found is None else found.high_bound if high else found.low_bound
    if tail is None:
        msg = f"{len(values)} values give no tail bound"
        raise ValueError(msg)
    return tail


def _fold(value: float, reference: float) -> float:
    """exp(|log value - log reference|), the larger over the smaller: a log-scale distance."""
    return divided(max(value, reference), min(value, reference))


@dataclass(frozen=True, slots=True)
class PureCell:
    """The pure body's processes in a directory and runtime, and the readings counted removed."""

    processes: int
    removed: list[Reading]

    @property
    def on_removed_side(self) -> bool:
        """Whether enough processes count as removed for the cell to join the removed side."""
        return bounded(len(self.removed))


def _pure_cells(kind: Kind, cells: Mapping[CellKey, KeptCell]) -> dict[Location, PureCell]:
    """The pure body's processes, classed, per directory and runtime.

    Only the directories and runtimes where the do-nothing body and its twin both read count.

    Args:
        kind: The kind whose pure body is classed.
        cells: The kept cells, per directory, runtime and body.

    Returns:
        Per directory and runtime, the pure body's cell; empty when the kind has no pure body.
    """
    if kind.pure is None or kind.twin is None:
        return {}
    classed = {}
    for (directory, runtime, body), cell in cells.items():
        nothing, twin = (
            cells.get((directory, runtime, name)) for name in (kind.nothing, kind.twin)
        )
        if (
            body != kind.pure
            or nothing is None
            or twin is None
            or not nothing.readings
            or not twin.readings
        ):
            continue
        removed_at = statistics.median(map(ratio_of, nothing.readings))
        kept_at = statistics.median(map(ratio_of, twin.readings))
        removed = [
            r for r in cell.readings if _fold(ratio_of(r), removed_at) < _fold(ratio_of(r), kept_at)
        ]
        classed[directory, runtime] = PureCell(len(cell.readings), removed)
    return classed


def _cents_above(value: float) -> float:
    """The lowest two-decimal value above `value`, in hundredths.

    Rounding first keeps 0.29 from reading 28.99.

    Args:
        value: The value to place a two-decimal value above.

    Returns:
        The two-decimal value, in hundredths; `value` itself when it is infinite.
    """
    return value if math.isinf(value) else math.floor(round(value * 100, 6)) + 1


def _cents_at_or_below(value: float) -> float:
    """The highest two-decimal value at or under `value`, in hundredths."""
    return value if math.isinf(value) else math.floor(round(value * 100, 6))


@dataclass(frozen=True, slots=True)
class Range:
    """A placement on one statistic: N, the placing body's L, the two-decimal values N < t ≤ L."""

    n: float
    l: float  # noqa: E741 - the design record names this bound L
    lowest: float
    highest: float

    @property
    def qualifies(self) -> bool:
        """Whether a two-decimal value lies above N and at or under L."""
        return self.lowest <= self.highest


def _range(removed: Iterable[Sequence[float]], placing: Iterable[Sequence[float]]) -> Range:
    n = max(bound(values, high=True) for values in removed)
    low = min(bound(values, high=False) for values in placing)
    return Range(n, low, _cents_above(n), _cents_at_or_below(low))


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


def cell_locations(cells: Iterable[CellKey]) -> list[Location]:
    """The directories and runtimes `cells` read, sorted."""
    return sorted({(directory, runtime) for directory, runtime, _ in cells})


def _unplaced(kind: Kind, cells: Mapping[CellKey, KeptCell]) -> list[tuple[CellKey, int]]:
    """The cells under the processes a placement needs, each with how many read."""

    def read(key: CellKey) -> int:
        cell = cells.get(key)
        return 0 if cell is None else len(cell.readings)

    unplaced = []
    for directory, runtime in cell_locations(cells):
        for body in (kind.nothing, kind.placing):
            count = read((directory, runtime, body))
            if not bounded(count):
                unplaced.append(((directory, runtime, body), count))
        # The pure body is classed against its twin's median, which any reading gives.
        if kind.pure and kind.twin:
            twin = (directory, runtime, kind.twin)
            if read((directory, runtime, kind.pure)) and read(twin) == 0:
                unplaced.append((twin, 0))
    return unplaced


def place(kind: Kind, cells: Mapping[CellKey, KeptCell]) -> Placement:
    """Places one kind's threshold by the record's fixed procedure.

    The threshold is placed from every cell of its runtime, or of every runtime.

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
    locations = cell_locations(cells)
    if unplaced or not locations:
        return Placement(kind, cells, pure, unplaced)
    removed = [cells[directory, runtime, kind.nothing].readings for directory, runtime in locations]
    removed += [cell.removed for cell in pure.values() if cell.on_removed_side]
    placing = [cells[directory, runtime, kind.placing].readings for directory, runtime in locations]
    ratio = _range(
        [list(map(ratio_of, readings)) for readings in removed],
        [list(map(ratio_of, readings)) for readings in placing],
    )
    difference = (
        _range(
            [list(map(difference_of, readings)) for readings in removed],
            [list(map(difference_of, readings)) for readings in placing],
        )
        if kind.shared_state
        else None
    )
    if ratio.qualifies:
        if ratio.lowest <= TODAY_CENTS <= ratio.highest:
            return Placement(
                kind,
                cells,
                pure,
                [],
                ratio,
                difference,
                f"keeps {TODAY_CENTS / 100:.2f}",
                TODAY_CENTS / 100,
            )
        cents = _nearest_geometric(ratio) if kind.shared_state else ratio.lowest
        return Placement(
            kind, cells, pure, [], ratio, difference, f"threshold {cents / 100:.2f}", cents / 100
        )
    if difference is None:
        outcome = "keeps today's check"
    elif difference.qualifies:
        outcome = "separates by the difference only"
    else:
        outcome = "nothing separates"
    return Placement(kind, cells, pure, [], ratio, difference, outcome)
