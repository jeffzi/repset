import json
import re
from collections.abc import Callable
from pathlib import Path

import pytest

type ProcessRow = tuple[int | None, int | None, float]
type ContenderResult = Callable[[str, str | None, list[ProcessRow]], dict[str, object]]
type ReportFile = Callable[[list[dict[str, object]]], Path]
type NamedReportFile = Callable[[str, list[dict[str, object]]], Path]


@pytest.fixture
def contender_result() -> ContenderResult:
    """Builds a result of `body` on Node, one measurement per (repetition, order, median); None marks a plain case."""

    def build(body: str, side: str | None, processes: list[ProcessRow]) -> dict[str, object]:
        return {
            "name": body,
            "contender": side,
            "params": {},
            "runtime": {"name": "node", "version": "24.1.0"},
            "measurements": [
                {"repetition": repetition, "orderInRepetition": order, "time": {"stats": {"median": median}}}
                for repetition, order, median in processes
            ],
        }

    return build


@pytest.fixture
def named_report_file(tmp_path: Path) -> NamedReportFile:
    """Writes a schema-1 report `name` holding `results` and no contest, and returns its path."""

    def write(name: str, results: list[dict[str, object]]) -> Path:
        path = tmp_path / name
        path.write_text(json.dumps({"schema": 1, "results": results, "contests": []}), encoding="utf8")
        return path

    return write


@pytest.fixture
def report_file(named_report_file: NamedReportFile) -> ReportFile:
    """Writes a schema-1 report `report.json` holding `results` and no contest, and returns its path."""

    def write(results: list[dict[str, object]]) -> Path:
        return named_report_file("report.json", results)

    return write


def failed_result(body: str, phase: str = "optimized-away") -> dict[str, object]:
    """A result of `body` on Node whose one process failed in `phase`."""
    return {
        "name": body,
        "contender": None,
        "params": {},
        "runtime": {"name": "node", "version": "24.1.0"},
        "status": "failed",
        "error": {"phase": phase, "name": "MeasureError", "message": "banana", "teardownError": None},
        "measurements": [{"repetition": None, "orderInRepetition": None, "time": None, "memory": None}],
    }


def find_row(out: str, *keys: str) -> list[str] | None:
    """The columns after `keys` of the first row of `out` whose first columns are `keys`, None when no row is."""
    for line in out.splitlines():
        columns = re.split(r"\s{2,}", line.strip())
        if columns[: len(keys)] == list(keys):
            return columns[len(keys) :]
    return None
