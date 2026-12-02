import json
from pathlib import Path

import estimate
import noise
import order
import pytest
import reports
from reports import Cell, Pair, Process, Repetition


def _contender(contender: str, processes: list[tuple[int, int, float]]) -> dict[str, object]:
    """A contest result of contender `contender` on Node, one measurement per (repetition, order, median)."""
    return {
        "name": "apple",
        "contender": contender,
        "params": {},
        "runtime": {"name": "node", "version": "24.1.0"},
        "measurements": [
            {"repetition": repetition, "orderInRepetition": order, "time": {"stats": {"median": median}}}
            for repetition, order, median in processes
        ],
    }


# ---------------------------------------------------------------------------
# load
# ---------------------------------------------------------------------------


def test_load_when_report_holds_a_contest_does_return_each_contenders_processes(tmp_path: Path):
    path = tmp_path / "report.json"
    plain_case = {
        "name": "kiwi",
        "contender": None,
        "params": {},
        "runtime": {"name": "node", "version": "24.1.0"},
        "measurements": [{"repetition": None, "orderInRepetition": None, "time": {"stats": {"median": 7.0}}}],
    }
    report = {
        "schema": 1,
        "results": [_contender("a", [(1, 1, 10.0), (2, 2, 12.0)]), _contender("b", [(1, 2, 11.0), (2, 1, 13.0)]), plain_case],
        "contests": [],
    }
    path.write_text(json.dumps(report), encoding="utf8")

    cells = reports.load([path])

    assert cells == {
        Cell("apple", "node", "a"): {Repetition(0, 1): Process(10.0, 1), Repetition(0, 2): Process(12.0, 2)},
        Cell("apple", "node", "b"): {Repetition(0, 1): Process(11.0, 2), Repetition(0, 2): Process(13.0, 1)},
    }


def test_main_when_file_is_not_a_report_does_exit_2_naming_the_path(tmp_path: Path, capsys):
    path = tmp_path / "banana.json"
    path.write_text(json.dumps({"fruit": "banana"}), encoding="utf8")

    code = noise.main([str(path)])

    assert code == 2
    assert str(path) in capsys.readouterr().err


@pytest.mark.parametrize(
    ("script", "flag", "value"),
    [
        (noise, "--threshold", "0"),
        (noise, "--threshold", "-1"),
        (estimate, "--window", "-1"),
        (order, "--level", "1"),
        (order, "--level", "0"),
        (order, "--quantile", "1.5"),
        (order, "--quantile", "-0.1"),
    ],
)
def test_main_when_a_flag_is_out_of_range_does_exit_2_naming_the_flag(tmp_path: Path, capsys, script, flag, value):
    path = tmp_path / "banana.json"
    path.write_text(json.dumps({"schema": 1, "results": [], "contests": []}), encoding="utf8")

    with pytest.raises(SystemExit) as exit_info:
        script.main([flag, value, str(path)])

    assert exit_info.value.code == 2
    assert flag in capsys.readouterr().err


# ---------------------------------------------------------------------------
# pairs
# ---------------------------------------------------------------------------


def test_pairs_when_one_contender_missed_a_repetition_does_pair_only_shared_repetitions():
    cells = {
        Cell("apple", "node", "a"): {Repetition(0, 1): Process(10.0, 1), Repetition(0, 2): Process(12.0, 2)},
        Cell("apple", "node", "b"): {Repetition(0, 2): Process(13.0, 1)},
    }

    paired = reports.pairs(cells)

    assert paired == {("apple", "node"): [Pair(Process(12.0, 2), Process(13.0, 1))]}
