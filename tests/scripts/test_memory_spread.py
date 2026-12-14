import itertools
from collections.abc import Callable
from pathlib import Path

import memory_spread
import pytest
from conftest import NamedReportFile, find_row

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
def memory_report(named_report_file: NamedReportFile) -> MemoryReport:
    """Returns a function that writes a report of a run with the given `--measure` and results, and returns its path."""
    numbers = itertools.count(1)

    def write(measure: list[str], results: list[dict[str, object]]) -> Path:
        return named_report_file(
            f"report-{next(numbers)}.json", results, options={"measure": measure}
        )

    return write


def _spread_row(out: str, *keys: str) -> list[float]:
    """The numbers of the row of `out` whose first columns are `keys`."""
    row = find_row(out, *keys)
    assert row is not None
    return [float(column) for column in row]


# ---------------------------------------------------------------------------
# main
# ---------------------------------------------------------------------------


def test_main_when_runs_read_apart_does_print_the_spread_of_their_readings(
    memory_report: MemoryReport, capsys: pytest.CaptureFixture[str]
):
    paths = [
        memory_report(
            ["time", "memory"], [_reading("apple", "a", reading), _reading("apple", "b", 200.0)]
        )
        for reading in (120.0, 100.0, 150.0, 100.0)
    ]

    memory_spread.main([*map(str, paths), "--table", "time-memory"])

    row = _spread_row(capsys.readouterr().out, "node", "apple", "a")
    assert row == pytest.approx([4, 100.0, 110.0, 150.0, 3, 1.5])


def test_main_when_reports_measured_with_and_without_time_does_keep_each_mode_in_its_own_table(
    memory_report: MemoryReport, capsys: pytest.CaptureFixture[str]
):
    timed = memory_report(["time", "memory"], [_reading("apple", "a", 100.0)])
    memory_only = memory_report(["memory"], [_reading("apple", "a", 200.0)])

    memory_spread.main([str(timed), str(memory_only)])

    out = capsys.readouterr().out
    timed_out, _, memory_out = out.partition(memory_spread.TITLES["memory"])
    assert _spread_row(timed_out, "node", "apple", "a") == pytest.approx(
        [1, 100.0, 100.0, 100.0, 1, 1.0]
    )
    assert _spread_row(memory_out, "node", "apple", "a") == pytest.approx(
        [1, 200.0, 200.0, 200.0, 1, 1.0]
    )


@pytest.mark.parametrize(
    ("result", "keys"),
    [
        pytest.param(
            _contender("apple", "a", None, runtime="bun"),
            ("bun", "apple", "a"),
            id="no-memory-block",
        ),
        pytest.param(
            _contender("apple", "a", {"median": None}), ("node", "apple", "a"), id="no-median"
        ),
    ],
)
def test_main_when_a_contender_read_no_memory_does_print_its_row_as_na(
    memory_report: MemoryReport,
    capsys: pytest.CaptureFixture[str],
    result: dict[str, object],
    keys: tuple[str, ...],
):
    path = memory_report(["time", "memory"], [result])

    memory_spread.main([str(path), "--table", "time-memory"])

    row = find_row(capsys.readouterr().out, *keys)
    assert row == ["0", "n/a", "n/a", "n/a", "n/a", "n/a"]


@pytest.mark.parametrize(
    "measure",
    [
        pytest.param(["time"], id="no-memory"),
        pytest.param(["time", "memory", "retained"], id="retained-too"),
    ],
)
def test_main_when_a_report_has_no_table_for_its_measures_does_exit_2_naming_the_file(
    measure: list[str], memory_report: MemoryReport, capsys: pytest.CaptureFixture[str]
):
    path = memory_report(measure, [_contender("apple", "a", None)])

    code = memory_spread.main([str(path)])

    assert code == 2
    assert str(path) in capsys.readouterr().err


def test_main_when_the_lowest_reading_is_zero_does_print_highest_over_lowest_as_na(
    memory_report: MemoryReport, capsys: pytest.CaptureFixture[str]
):
    paths = [
        memory_report(["time", "memory"], [_reading("apple", "a", reading)])
        for reading in (0.0, 40.0)
    ]

    memory_spread.main([*map(str, paths), "--table", "time-memory"])

    row = find_row(capsys.readouterr().out, "node", "apple", "a")
    assert row == ["2", "0.0", "20.0", "40.0", "2", "n/a"]


def test_main_when_a_result_is_not_a_contender_does_leave_it_out(
    memory_report: MemoryReport, capsys: pytest.CaptureFixture[str]
):
    alone = _contender("banana", None, {"median": 40.0})
    path = memory_report(["time", "memory"], [alone, _reading("apple", "a", 40.0)])

    memory_spread.main([str(path), "--table", "time-memory"])

    out = capsys.readouterr().out
    assert find_row(out, "node", "apple", "a") is not None
    assert find_row(out, "node", "banana") is None
