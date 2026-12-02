import json
from pathlib import Path
from types import ModuleType

import estimate
import noise
import order
import pytest
import reports
from conftest import ContenderResult, ReportFile
from reports import Cell, Pair, Process, Repetition


# ---------------------------------------------------------------------------
# load
# ---------------------------------------------------------------------------


def test_load_when_report_holds_a_contest_does_return_each_contenders_processes(
    contender_result: ContenderResult, report_file: ReportFile
):
    plain_case = contender_result("kiwi", None, [(None, None, 7.0)])
    path = report_file(
        [
            contender_result("apple", "a", [(1, 1, 10.0), (2, 2, 12.0)]),
            contender_result("apple", "b", [(1, 2, 11.0), (2, 1, 13.0)]),
            plain_case,
        ]
    )

    cells = reports.load([path])

    assert cells == {
        Cell("apple", "node", "a"): {Repetition(0, 1): Process(10.0, 1), Repetition(0, 2): Process(12.0, 2)},
        Cell("apple", "node", "b"): {Repetition(0, 1): Process(11.0, 2), Repetition(0, 2): Process(13.0, 1)},
    }



def test_load_when_a_result_holds_a_value_of_the_wrong_type_does_raise_without_calling_it_missing(
    contender_result: ContenderResult, report_file: ReportFile
):
    result = {**contender_result("apple", "a", [(1, 1, 10.0)]), "measurements": None}
    path = report_file([result])

    with pytest.raises(reports.ReportError) as error_info:
        reports.load([path])

    assert str(path) in str(error_info.value)
    assert "lacks" not in str(error_info.value)


# ---------------------------------------------------------------------------
# main
# ---------------------------------------------------------------------------


def test_main_when_file_is_not_a_report_does_exit_2_naming_the_path(tmp_path: Path, capsys: pytest.CaptureFixture[str]):
    path = tmp_path / "banana.json"
    path.write_text(json.dumps({"fruit": "banana"}), encoding="utf8")

    code = noise.main([str(path)])

    assert code == 2
    assert str(path) in capsys.readouterr().err


@pytest.mark.parametrize(
    ("script", "flag", "value"),
    [
        pytest.param(noise, "--threshold", "0", id="noise-threshold-0"),
        pytest.param(estimate, "--window", "-1", id="estimate-window-negative"),
        pytest.param(order, "--level", "1", id="order-level-1"),
        pytest.param(order, "--level", "0", id="order-level-0"),
    ],
)
def test_main_when_a_flag_is_out_of_range_does_exit_2(
    report_file: ReportFile, script: ModuleType, flag: str, value: str
):
    path = report_file([])

    with pytest.raises(SystemExit) as exit_info:
        script.main([flag, value, str(path)])

    assert exit_info.value.code == 2


# ---------------------------------------------------------------------------
# require_pairs
# ---------------------------------------------------------------------------


def test_require_pairs_when_one_contender_missed_a_repetition_does_pair_only_shared_repetitions():
    cells = {
        Cell("apple", "node", "a"): {Repetition(0, 1): Process(10.0, 1), Repetition(0, 2): Process(12.0, 2)},
        Cell("apple", "node", "b"): {Repetition(0, 2): Process(13.0, 1)},
    }

    paired = reports.require_pairs(cells, [Path("kiwi.json")])

    assert paired == {("apple", "node"): [Pair(Process(12.0, 2), Process(13.0, 1))]}


def test_require_pairs_when_contenders_are_not_named_a_and_b_does_pair_them_in_name_order():
    cells = {
        Cell("apple", "node", "slow"): {Repetition(0, 1): Process(11.0, 1)},
        Cell("apple", "node", "base"): {Repetition(0, 1): Process(10.0, 2)},
    }

    paired = reports.require_pairs(cells, [Path("kiwi.json")])

    assert paired == {("apple", "node"): [Pair(Process(10.0, 2), Process(11.0, 1))]}
