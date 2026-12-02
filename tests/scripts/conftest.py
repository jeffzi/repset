import json
from collections.abc import Callable
from pathlib import Path

import pytest

type ProcessRow = tuple[int | None, int | None, float]
type ContenderResult = Callable[[str, str | None, list[ProcessRow]], dict[str, object]]
type ReportFile = Callable[[list[dict[str, object]]], Path]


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
def report_file(tmp_path: Path) -> ReportFile:
    """Writes a schema-1 report holding `results` and no contest, and returns its path."""

    def write(results: list[dict[str, object]]) -> Path:
        path = tmp_path / "report.json"
        path.write_text(json.dumps({"schema": 1, "results": results, "contests": []}), encoding="utf8")
        return path

    return write
