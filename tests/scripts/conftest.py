import json
import re
from collections.abc import Callable
from pathlib import Path
from typing import Protocol

import pytest

type ProcessRow = tuple[int | None, int | None, float]
type ContenderResult = Callable[[str, str | None, list[ProcessRow]], dict[str, object]]
type ReportFile = Callable[[list[dict[str, object]]], Path]


class NamedReportFile(Protocol):
    """Writes a schema-1 report `name` holding `results`, and `options` when given, and returns its path."""

    def __call__(
        self,
        name: str,
        results: list[dict[str, object]],
        *,
        options: dict[str, object] | None = ...,
    ) -> Path: ...


def result_of(
    body: str,
    measurements: list[dict[str, object]],
    *,
    contender: str | None = None,
    runtime: str = "node",
    outcome: dict[str, object] | None = None,
) -> dict[str, object]:
    """A result of `body` on `runtime` holding `measurements`, with `outcome`'s status and error when given."""
    return {
        "name": body,
        "contender": contender,
        "params": {},
        "runtime": {"name": runtime, "version": "24.1.0"},
        **(outcome or {}),
        "measurements": measurements,
    }


def on_chromium_entry(result: dict[str, object], entry: str) -> dict[str, object]:
    """`result` as the Chromium runtime entry `entry`, such as `chromium@150`, ran it."""
    runtime = {"name": "chromium", "version": "150.0.0.0", "entry": entry}
    return {**result, "runtime": runtime}


# The status and error of a result that passed.
OK: dict[str, object] = {"status": "ok", "error": None}


@pytest.fixture
def contender_result() -> ContenderResult:
    """Builds a result of `body` on Node, one measurement per (repetition, order, median); None marks a plain case."""

    def build(body: str, side: str | None, processes: list[ProcessRow]) -> dict[str, object]:
        measurements: list[dict[str, object]] = [
            {
                "repetition": repetition,
                "orderInRepetition": order,
                "time": {"stats": {"median": median}},
            }
            for repetition, order, median in processes
        ]
        return result_of(body, measurements, contender=side)

    return build


@pytest.fixture
def named_report_file(tmp_path: Path) -> NamedReportFile:
    """Writes a schema-1 report `name` holding `results`, `options` when given, and no contest, and returns its path."""

    def write(
        name: str, results: list[dict[str, object]], *, options: dict[str, object] | None = None
    ) -> Path:
        path = tmp_path / name
        report: dict[str, object] = {"schema": 1, "results": results, "contests": []}
        if options is not None:
            report["options"] = options
        path.write_text(json.dumps(report), encoding="utf8")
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
    error = {"phase": phase, "name": "MeasureError", "message": "banana", "teardownError": None}
    return result_of(
        body,
        [{"repetition": None, "orderInRepetition": None, "time": None, "memory": None}],
        outcome={"status": "failed", "error": error},
    )


def find_rows(out: str, *keys: str) -> list[list[str]]:
    """The columns, which two or more spaces separate, of every row of `out` whose first columns are `keys`."""
    rows = [re.split(r"\s{2,}", line.strip()) for line in out.splitlines()]
    return [row for row in rows if row[: len(keys)] == list(keys)]


def find_row(out: str, *keys: str) -> list[str] | None:
    """The columns after `keys` of the first row of `out` whose first columns are `keys`, None when no row is."""
    rows = find_rows(out, *keys)
    return rows[0][len(keys) :] if rows else None


def numbers(columns: list[str] | None) -> list[float | str]:
    """`columns`, which must be present, with each cell that reads as a plain decimal number as a float."""
    assert columns is not None
    return [float(cell) if re.fullmatch(r"-?[\d.]+", cell) else cell for cell in columns]
