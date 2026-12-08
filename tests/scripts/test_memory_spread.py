import itertools
import json
from collections.abc import Callable
from pathlib import Path

import pytest

import memory_spread
from conftest import find_row

type MemoryReport = Callable[[list[str], list[dict[str, object]]], Path]


def _contender(
    body: str, side: str | None, memory: dict[str, object] | None, *, runtime: str = "node"
) -> dict[str, object]:
    """A contender of `body` on `runtime` whose result holds the memory block `memory`."""
    return {"name": body, "contender": side, "runtime": {"name": runtime}, "memory": memory}


def _reading(body: str, side: str, bytes_per_call: float) -> dict[str, object]:
    """A contender of `body` on Node that read `bytes_per_call`."""
    return _contender(body, side, {"median": bytes_per_call})


@pytest.fixture
def memory_report(tmp_path: Path) -> MemoryReport:
    """Returns a function that writes a report of a run with the given `--measure` and results, and returns its path."""
    numbers = itertools.count(1)

    def write(measure: list[str], results: list[dict[str, object]]) -> Path:
        path = tmp_path / f"report-{next(numbers)}.json"
        report = {
            "schema": 1,
            "interrupted": False,
            "options": {"measure": measure},
            "results": results,
            "contests": [],
        }
        path.write_text(json.dumps(report), encoding="utf8")
        return path

    return write


def _spread_row(out: str, *keys: str) -> list[float]:
    """The numbers of the row of `out` whose first columns are `keys`."""
    row = find_row(out, *keys)
    assert row is not None
    return [float(column) for column in row]


# ---------------------------------------------------------------------------
# main
# ---------------------------------------------------------------------------


def test_main_when_runs_read_apart_does_print_count_range_distinct_readings_and_highest_over_lowest(
    memory_report: MemoryReport, capsys: pytest.CaptureFixture[str]
):
    paths = [
        memory_report(["time", "memory"], [_reading("apple", "a", reading), _reading("apple", "b", 200.0)])
        for reading in (120.0, 100.0, 150.0, 100.0)
    ]

    code = memory_spread.main([*map(str, paths), "--table", "time-memory"])

    row = _spread_row(capsys.readouterr().out, "node", "apple", "a")
    assert code == 0
    assert row == pytest.approx([4, 100.0, 110.0, 150.0, 3, 1.5])


@pytest.mark.parametrize(
    ("table", "expected"),
    [
        pytest.param("time-memory", 100.0, id="time-memory"),
        pytest.param("memory", 200.0, id="memory-alone"),
    ],
)
def test_main_when_reports_measured_with_and_without_time_does_keep_each_mode_in_its_own_table(
    memory_report: MemoryReport, capsys: pytest.CaptureFixture[str], table: str, expected: float
):
    timed = memory_report(["time", "memory"], [_reading("apple", "a", 100.0)])
    memory_only = memory_report(["memory"], [_reading("apple", "a", 200.0)])

    memory_spread.main([str(timed), str(memory_only), "--table", table])

    row = _spread_row(capsys.readouterr().out, "node", "apple", "a")
    assert row == pytest.approx([1, expected, expected, expected, 1, 1.0])


@pytest.mark.parametrize(
    ("result", "keys"),
    [
        pytest.param(_contender("apple", "a", None, runtime="bun"), ("bun", "apple", "a"), id="no-memory-block"),
        pytest.param(_contender("apple", "a", {"median": None}), ("node", "apple", "a"), id="no-median"),
    ],
)
def test_main_when_a_contender_read_no_memory_does_print_its_row_as_na(
    memory_report: MemoryReport,
    capsys: pytest.CaptureFixture[str],
    result: dict[str, object],
    keys: tuple[str, ...],
):
    path = memory_report(["time", "memory"], [result])

    code = memory_spread.main([str(path), "--table", "time-memory"])

    row = find_row(capsys.readouterr().out, *keys)
    assert code == 0
    assert row == ["0", "n/a", "n/a", "n/a", "n/a", "n/a"]


def test_main_when_a_report_measured_no_memory_does_exit_2_naming_the_file(
    memory_report: MemoryReport, capsys: pytest.CaptureFixture[str]
):
    path = memory_report(["time"], [_contender("apple", "a", None)])

    code = memory_spread.main([str(path)])

    assert code == 2
    assert str(path) in capsys.readouterr().err


def test_main_when_file_is_not_a_report_does_exit_2_naming_the_path(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
):
    path = tmp_path / "banana.json"
    path.write_text(json.dumps({"fruit": "banana"}), encoding="utf8")

    code = memory_spread.main([str(path)])

    assert code == 2
    assert str(path) in capsys.readouterr().err


@pytest.mark.parametrize("table", ["time-memory", "memory"])
def test_main_when_a_table_is_named_does_print_it_alone_within_100_characters(
    memory_report: MemoryReport, capsys: pytest.CaptureFixture[str], table: str
):
    body = "update-step"
    paths = [
        memory_report(measure, [_reading(body, side, reading) for side in ("a", "b")])
        for measure in (["time", "memory"], ["memory"])
        for reading in (19_900.25, 27_800.75)
    ]

    code = memory_spread.main([*map(str, paths), "--table", table])

    lines = capsys.readouterr().out.strip("\n").splitlines()
    assert code == 0
    assert "" not in lines
    assert max(len(line) for line in lines) <= 100


def test_main_when_the_lowest_reading_is_zero_does_print_highest_over_lowest_as_na(
    memory_report: MemoryReport, capsys: pytest.CaptureFixture[str]
):
    paths = [memory_report(["time", "memory"], [_reading("apple", "a", reading)]) for reading in (0.0, 40.0)]

    code = memory_spread.main([*map(str, paths), "--table", "time-memory"])

    row = find_row(capsys.readouterr().out, "node", "apple", "a")
    assert code == 0
    assert row == ["2", "0.0", "20.0", "40.0", "2", "n/a"]


def test_main_when_a_result_is_not_a_contender_does_leave_it_out(
    memory_report: MemoryReport, capsys: pytest.CaptureFixture[str]
):
    alone = _contender("banana", None, {"median": 40.0})
    path = memory_report(["time", "memory"], [alone, _reading("apple", "a", 40.0)])

    code = memory_spread.main([str(path), "--table", "time-memory"])

    out = capsys.readouterr().out
    assert code == 0
    assert find_row(out, "node", "apple", "a") is not None
    assert find_row(out, "node", "banana") is None
