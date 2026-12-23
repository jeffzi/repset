import json
import math
import re
from collections.abc import Callable
from pathlib import Path
from typing import Protocol

import pytest

type ProcessRow = tuple[int | None, int | None, float]
type ReportFile = Callable[[list[dict[str, object]]], Path]


class ContenderResult(Protocol):
    """Builds a result of `body` on `runtime`, one measurement per (repetition, order, median); a `side` of None marks a plain case."""

    def __call__(
        self, body: str, side: str | None, processes: list[ProcessRow], *, runtime: str = ...
    ) -> dict[str, object]: ...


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


# The status and error of a result that passed.
OK: dict[str, object] = {"status": "ok", "error": None}


def _contender_result(
    body: str, side: str | None, processes: list[ProcessRow], *, runtime: str = "node"
) -> dict[str, object]:
    """A result of `body` on `runtime`, one measurement per (repetition, order, median)."""
    measurements: list[dict[str, object]] = [
        {
            "repetition": repetition,
            "orderInRepetition": order,
            "time": {"stats": {"median": median}},
        }
        for repetition, order, median in processes
    ]
    return result_of(body, measurements, contender=side, runtime=runtime)


@pytest.fixture
def contender_result() -> ContenderResult:
    """Builds a result of one contender's processes, or of a plain case's."""
    return _contender_result


def aa_results(
    body: str, log_ratios: list[float], *, runtime: str = "node"
) -> list[dict[str, object]]:
    """The two results of an A/A body whose repetitions read `log_ratios` as ln(b / a), a reading 1."""
    return [
        _contender_result(
            body, "a", [(index + 1, 1, 1.0) for index in range(len(log_ratios))], runtime=runtime
        ),
        _contender_result(
            body,
            "b",
            [(index + 1, 2, math.exp(ratio)) for index, ratio in enumerate(log_ratios)],
            runtime=runtime,
        ),
    ]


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
