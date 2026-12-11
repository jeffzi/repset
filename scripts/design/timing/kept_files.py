# A script directory on the import path, not a package: it holds no __init__.py.
# ruff: noqa: INP001
"""Reads the kept files of the empty-body probe: one JSON line per process, per runtime and body."""

import json
import re
from collections import defaultdict
from dataclasses import dataclass, field
from typing import TYPE_CHECKING, Any

import reports

if TYPE_CHECKING:
    from collections.abc import Collection, Mapping, Sequence
    from pathlib import Path

KEPT_FILE = re.compile(r"^(node|bun)-(.+)\.jsonl$")
ROUND_FILE = re.compile(r"^round-(\d+)\.json$")
SIDE_FIELDS = ("min", "p25", "median", "p75", "mean", "sd")
LINE_FIELDS = ("round", "runtime", "body", "measured", "empty", "clockStepNs", "error")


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
    """A directory, runtime and body: how many processes ran, and the readings that did not fail."""

    processes: int = 0
    readings: list[Reading] = field(default_factory=list)

    @property
    def failures(self) -> int:
        """How many processes failed."""
        return self.processes - len(self.readings)


# A directory's name and a runtime: where a probe's cells were read.
type Location = tuple[str, str]
# A directory's name, a runtime and a body.
type CellKey = tuple[str, str, str]


def _side(value: object, name: str) -> Side:
    if not isinstance(value, dict):
        msg = f"{name} {value!r} is not a side"
        raise ValueError(msg)  # noqa: TRY004 - a report value of the wrong type is bad data, which callers catch as ValueError
    numbers = {key: reports.finite(value[key], f"{name}.{key}") for key in SIDE_FIELDS}
    calls = value["callsPerSample"]
    if isinstance(calls, bool) or not isinstance(calls, int):
        msg = f"{name}.callsPerSample {calls!r} is not a whole number"
        raise ValueError(msg)  # noqa: TRY004 - a report value of the wrong type is bad data, which callers catch as ValueError
    return Side(numbers["median"], numbers["mean"], numbers["sd"])


def _reading(line: Mapping[str, Any]) -> Reading | None:
    """The reading of a kept line, or `None` for a process that failed."""
    missing = [name for name in LINE_FIELDS if name not in line]
    if missing:
        msg = f"a line lacks {', '.join(missing)}"
        raise ValueError(msg)
    sides = (line["measured"], line["empty"], line["clockStepNs"])
    if line["error"] is not None:
        if not isinstance(line["error"], str) or any(side is not None for side in sides):
            msg = "a failed line holds a reading"
            raise ValueError(msg)
        return None
    reports.finite(line["clockStepNs"], "clockStepNs")
    return Reading(_side(line["measured"], "measured"), _side(line["empty"], "empty"))


def _round(line: Mapping[str, Any]) -> int:
    value = line["round"]
    if isinstance(value, bool) or not isinstance(value, int):
        msg = f"round {value!r} is not a whole number"
        raise ValueError(msg)  # noqa: TRY004 - a report value of the wrong type is bad data, which callers catch as ValueError
    return value


def _json_object(text: str) -> dict[str, Any]:
    line = json.loads(text)
    if not isinstance(line, dict):
        msg = "a line is not a JSON object"
        raise ValueError(msg)  # noqa: TRY004 - a report value of the wrong type is bad data, which callers catch as ValueError
    return line


def _read_kept(path: Path, cell: KeptCell, rounds: Collection[int]) -> None:
    try:
        text = path.read_text(encoding="utf8")
    except OSError as error:
        msg = f"cannot read {path}: {error.strerror}"
        raise reports.ReportError(msg) from error
    except UnicodeDecodeError as error:
        msg = f"{path} is not a kept file of the probe: {error}"
        raise reports.ReportError(msg) from error
    for number, text_line in enumerate(text.splitlines(), start=1):
        try:
            line = _json_object(text_line)
            reading = _reading(line)
            accepted = _round(line) in rounds
        except (ValueError, KeyError, TypeError) as error:
            msg = f"{path} is not a kept file of the probe: line {number}: {error}"
            raise reports.ReportError(msg) from error
        if not accepted:
            continue
        cell.processes += 1
        if reading is not None:
            cell.readings.append(reading)


def load_kept(directories: Sequence[Path]) -> dict[CellKey, KeptCell]:
    """Reads each directory's kept files per directory, runtime and body, as the probe counts them.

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
            msg = f"cannot read {directory}: {error.strerror}"
            raise reports.ReportError(msg) from error
        rounds = {
            int(match[1])
            for path in paths
            if (match := ROUND_FILE.fullmatch(path.name)) is not None and path.is_file()
        }
        # Resolved so that `.` and `..` name the directory they stand for.
        name = directory.resolve().name
        if (earlier := named.setdefault(name, directory)) is not directory:
            msg = f"{earlier} and {directory} share the name {name}: rename one"
            raise reports.ReportError(msg)
        for path in paths:
            match = KEPT_FILE.fullmatch(path.name)
            if match is not None and path.is_file():
                _read_kept(path, cells[name, match[1], match[2]], rounds)
    return dict(cells)
