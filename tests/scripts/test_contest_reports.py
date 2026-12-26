import argparse
import gzip
import json
import math
from pathlib import Path
from typing import TYPE_CHECKING

import numpy as np
import pytest
import reports
from reports import Cell, Pair, Process, Repetition

if TYPE_CHECKING:
    from collections.abc import Callable

    from conftest import ContenderResult, ReportFile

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
        Cell("apple", "node", "a"): {
            Repetition(0, 1): Process(10.0),
            Repetition(0, 2): Process(12.0),
        },
        Cell("apple", "node", "b"): {
            Repetition(0, 1): Process(11.0),
            Repetition(0, 2): Process(13.0),
        },
    }


def test_load_when_a_result_holds_a_value_of_the_wrong_type_does_raise_naming_the_path(
    contender_result: ContenderResult, report_file: ReportFile
):
    result = {**contender_result("apple", "a", [(1, 1, 10.0)]), "measurements": None}
    path = report_file([result])

    with pytest.raises(reports.ReportError) as error_info:
        reports.load([path])

    assert str(path) in str(error_info.value)


def test_load_when_a_result_lacks_a_field_does_raise_naming_the_path_and_the_field(
    contender_result: ContenderResult, report_file: ReportFile
):
    result = contender_result("apple", "a", [(1, 1, 10.0)])
    path = report_file([{key: value for key, value in result.items() if key != "measurements"}])

    with pytest.raises(reports.ReportError) as error_info:
        reports.load([path])

    assert str(path) in str(error_info.value)
    assert "measurements" in str(error_info.value)


def test_load_when_report_is_gzipped_does_return_what_its_json_returns(
    contender_result: ContenderResult, report_file: ReportFile, tmp_path: Path
):
    path = report_file(
        [
            contender_result("apple", "a", [(1, 1, 10.0), (2, 2, 12.0)]),
            contender_result("apple", "b", [(1, 2, 11.0), (2, 1, 13.0)]),
        ]
    )
    gzipped = tmp_path / "report.json.gz"
    gzipped.write_bytes(gzip.compress(path.read_bytes()))
    plain = reports.load([path])

    cells = reports.load([gzipped])

    assert plain
    assert cells == plain


def _plain(content: bytes) -> bytes:
    return content


def _truncated(content: bytes) -> bytes:
    """The first half of `content` gzipped: a stream that ends before its end marker."""
    compressed = gzip.compress(content)
    return compressed[: len(compressed) // 2]


def _corrupted(content: bytes) -> bytes:
    """`content` gzipped with every byte of its deflate stream flipped, header and trailer kept."""
    compressed = gzip.compress(content)
    return compressed[:10] + bytes(byte ^ 0xFF for byte in compressed[10:-8]) + compressed[-8:]


@pytest.mark.parametrize(
    "broken",
    [
        pytest.param(_plain, id="plain"),
        pytest.param(_truncated, id="truncated"),
        pytest.param(_corrupted, id="corrupted"),
    ],
)
def test_load_when_a_gz_file_is_not_gzip_does_raise_naming_the_path(
    contender_result: ContenderResult,
    report_file: ReportFile,
    tmp_path: Path,
    broken: Callable[[bytes], bytes],
):
    plain = report_file([contender_result("apple", "a", [(1, 1, 10.0)])])
    path = tmp_path / "banana.json.gz"
    path.write_bytes(broken(plain.read_bytes()))

    with pytest.raises(reports.ReportError) as error_info:
        reports.load([path])

    assert str(path) in str(error_info.value)


@pytest.mark.parametrize(
    "content",
    [
        pytest.param(None, id="missing"),
        pytest.param(b"banana", id="not-json"),
        pytest.param(b"\xff\xfe", id="not-utf8"),
        pytest.param(json.dumps({"fruit": "banana"}).encode(), id="not-a-report"),
    ],
)
def test_read_report_when_file_is_unreadable_or_not_a_report_does_raise_naming_the_path(
    tmp_path: Path, content: bytes | None
):
    path = tmp_path / "banana.json"
    if content is not None:
        path.write_bytes(content)

    with pytest.raises(reports.ReportError) as error_info:
        reports.read_report(path)

    assert str(path) in str(error_info.value)


def test_load_when_a_contender_failed_does_drop_its_processes(
    contender_result: ContenderResult, report_file: ReportFile
):
    failed = {
        **contender_result("apple", "c", [(1, 3, 9.0)]),
        "status": "failed",
        "measurements": [
            {
                "repetition": 1,
                "orderInRepetition": 3,
                "time": {"stats": {"median": 9.0}},
                "memory": None,
            },
        ],
    }
    path = report_file(
        [
            contender_result("apple", "a", [(1, 1, 10.0), (2, 2, 12.0)]),
            contender_result("apple", "b", [(1, 2, 11.0), (2, 1, 13.0)]),
            failed,
        ]
    )

    cells = reports.load([path])

    assert cells == {
        Cell("apple", "node", "a"): {
            Repetition(0, 1): Process(10.0),
            Repetition(0, 2): Process(12.0),
        },
        Cell("apple", "node", "b"): {
            Repetition(0, 1): Process(11.0),
            Repetition(0, 2): Process(13.0),
        },
    }


def test_load_when_a_measurement_has_no_time_does_leave_it_out(
    contender_result: ContenderResult, report_file: ReportFile
):
    result = contender_result("apple", "a", [(1, 1, 10.0)])
    timed = result["measurements"]
    assert isinstance(timed, list)
    untimed = {"repetition": 2, "orderInRepetition": 1, "time": None}
    path = report_file([{**result, "measurements": [*timed, untimed]}])

    cells = reports.load([path])

    assert cells == {Cell("apple", "node", "a"): {Repetition(0, 1): Process(10.0)}}


def test_load_when_report_was_interrupted_does_raise_naming_the_path(
    contender_result: ContenderResult, tmp_path: Path
):
    path = tmp_path / "report.json"
    report: dict[str, object] = {
        "schema": 1,
        "interrupted": True,
        "results": [contender_result("apple", "a", [(1, 1, 10.0)])],
        "contests": [],
    }
    path.write_text(json.dumps(report), encoding="utf8")

    with pytest.raises(reports.ReportError) as error_info:
        reports.load([path])

    assert str(path) in str(error_info.value)


@pytest.mark.parametrize(
    ("measurement", "field"),
    [
        pytest.param(
            {"repetition": 1, "orderInRepetition": 1, "median": 0.0}, "median", id="median-zero"
        ),
        pytest.param(
            {"repetition": 1, "orderInRepetition": 1, "median": math.inf},
            "median",
            id="median-infinite",
        ),
        pytest.param(
            {"repetition": 1, "orderInRepetition": 1, "median": None}, "median", id="median-null"
        ),
        pytest.param(
            {"repetition": True, "orderInRepetition": 1, "median": 10.0},
            "repetition",
            id="repetition-true",
        ),
        pytest.param(
            {"repetition": 1.5, "orderInRepetition": 1, "median": 10.0},
            "repetition",
            id="repetition-fraction",
        ),
    ],
)
def test_load_when_a_measurement_holds_an_impossible_value_does_raise_naming_the_path_and_field(
    contender_result: ContenderResult,
    report_file: ReportFile,
    measurement: dict[str, float | None],
    field: str,
):
    result = {
        **contender_result("apple", "a", []),
        "measurements": [
            {
                "repetition": measurement["repetition"],
                "orderInRepetition": measurement["orderInRepetition"],
                "time": {"stats": {"median": measurement["median"]}},
            }
        ],
    }
    path = report_file([result])

    with pytest.raises(reports.ReportError) as error_info:
        reports.load([path])

    assert str(path) in str(error_info.value)
    assert field in str(error_info.value)


def test_load_when_two_reports_share_a_repetition_number_does_keep_their_repetitions_apart(
    contender_result: ContenderResult, report_file: ReportFile, tmp_path: Path
):
    first = report_file(
        [
            contender_result("apple", "a", [(1, 1, 10.0)]),
            contender_result("apple", "b", [(1, 2, 11.0)]),
        ]
    ).rename(tmp_path / "first.json")
    second = report_file(
        [
            contender_result("apple", "a", [(1, 1, 20.0)]),
            contender_result("apple", "b", [(1, 2, 22.0)]),
        ]
    )

    cells = reports.load([first, second])

    assert cells == {
        Cell("apple", "node", "a"): {
            Repetition(0, 1): Process(10.0),
            Repetition(1, 1): Process(20.0),
        },
        Cell("apple", "node", "b"): {
            Repetition(0, 1): Process(11.0),
            Repetition(1, 1): Process(22.0),
        },
    }


def test_load_when_two_entries_ran_one_runtime_does_keep_their_processes_apart(
    contender_result: ContenderResult, report_file: ReportFile
):
    results = [
        {
            **contender_result("apple", "a", [(1, 1, median)]),
            "runtime": {"name": "chromium", "version": "150.0.0.0", "entry": entry},
        }
        for entry, median in (("chromium", 10.0), ("chromium@150", 20.0))
    ]
    path = report_file(results)

    loaded = reports.load([path])

    assert loaded == {
        Cell("apple", "chromium", "a"): {Repetition(0, 1): Process(10.0)},
        Cell("apple", "chromium@150", "a"): {Repetition(0, 1): Process(20.0)},
    }


# ---------------------------------------------------------------------------
# load_sampling
# ---------------------------------------------------------------------------


def test_load_sampling_when_timer_resolution_is_zero_does_raise_naming_the_path(
    contender_result: ContenderResult, report_file: ReportFile
):
    result = {
        **contender_result("apple", "a", []),
        "measurements": [
            {
                "repetition": 1,
                "orderInRepetition": 1,
                "time": {
                    "stats": {"median": 10.0},
                    "sampling": {"timerResolutionNs": 0, "callsPerSample": 100},
                },
            }
        ],
    }
    path = report_file([result])
    cells = reports.load([path])

    with pytest.raises(reports.ReportError) as error_info:
        reports.load_sampling([path], cells)

    assert str(path) in str(error_info.value)


# ---------------------------------------------------------------------------
# build_tables
# ---------------------------------------------------------------------------


def _run_tables(argv: list[str]) -> int:
    """Runs a command of the tables apple and kiwi with `argv` and returns its status."""
    arguments = argparse.ArgumentParser()
    arguments.add_argument("--table")
    tables = {"apple": lambda: "apple\nrow", "kiwi": lambda: "kiwi"}
    return reports.run(arguments, lambda options: reports.build_tables(tables, options.table), argv)


def test_run_when_no_table_is_named_does_separate_every_table_with_a_blank_line(
    capsys: pytest.CaptureFixture[str],
):
    code = _run_tables([])

    assert code == 0
    assert capsys.readouterr().out == "apple\nrow\n\nkiwi\n"


def test_build_tables_when_a_table_is_named_does_print_it_alone(
    capsys: pytest.CaptureFixture[str],
):
    _run_tables(["--table", "kiwi"])

    assert capsys.readouterr().out == "kiwi\n"


def test_run_when_the_tables_raise_a_report_error_does_print_it_and_return_2(
    capsys: pytest.CaptureFixture[str],
):
    def refuse(_options: argparse.Namespace) -> list[str]:
        msg = "banana.json is not a report"
        raise reports.ReportError(msg)

    code = reports.run(argparse.ArgumentParser(), refuse, [])

    assert code == 2
    assert "banana.json is not a report" in capsys.readouterr().err


# ---------------------------------------------------------------------------
# require_pairs
# ---------------------------------------------------------------------------


def test_require_pairs_when_one_contender_missed_a_repetition_does_pair_only_shared_repetitions():
    cells = {
        Cell("apple", "node", "a"): {
            Repetition(0, 1): Process(10.0),
            Repetition(0, 2): Process(12.0),
        },
        Cell("apple", "node", "b"): {Repetition(0, 2): Process(13.0)},
    }

    paired = reports.require_pairs(cells, [Path("kiwi.json")])

    assert paired == {("apple", "node"): [Pair(Process(12.0), Process(13.0))]}


def test_require_pairs_when_contenders_are_not_named_a_and_b_does_pair_them_in_name_order():
    cells = {
        Cell("apple", "node", "slow"): {Repetition(0, 1): Process(11.0)},
        Cell("apple", "node", "base"): {Repetition(0, 1): Process(10.0)},
    }

    paired = reports.require_pairs(cells, [Path("kiwi.json")])

    assert paired == {("apple", "node"): [Pair(Process(10.0), Process(11.0))]}


# ---------------------------------------------------------------------------
# repeated
# ---------------------------------------------------------------------------


def test_repeated_when_no_body_has_two_pairs_does_raise_naming_the_runtime():
    bodies = {"apple": [Pair(Process(1.0), Process(1.0))]}

    with pytest.raises(reports.ReportError, match=r"\bbun\b"):
        reports.repeated("bun", bodies)


# ---------------------------------------------------------------------------
# positive, count and fraction
# ---------------------------------------------------------------------------


def test_positive_when_the_value_is_0_does_raise_naming_it():
    with pytest.raises(argparse.ArgumentTypeError, match=r"^0\b"):
        reports.positive("0")


def test_count_when_the_value_is_negative_does_raise_naming_it():
    with pytest.raises(argparse.ArgumentTypeError, match=r"-1\b"):
        reports.count("-1")


@pytest.mark.parametrize("value", ["1", "0"])
def test_fraction_when_not_between_0_and_1_does_raise_naming_the_value(value: str):
    with pytest.raises(argparse.ArgumentTypeError, match=rf"^{value}\b"):
        reports.fraction(value)


# ---------------------------------------------------------------------------
# signed_rank_p
# ---------------------------------------------------------------------------


def test_signed_rank_p_when_rank_10_of_100_dissents_does_count_partitions_into_distinct_ranks():
    log_ratios = 0.01 * np.arange(1, 101, dtype=np.float64)
    log_ratios[9] *= -1

    p = reports.signed_rank_p(log_ratios)

    # The negative ranks sum to at most 10 in 43 patterns, the partitions of 0 to 10 into distinct parts.
    assert p == 2 * 43 / 2**100


SIGNED_RANK_CASES = json.loads(
    (Path(__file__).parents[1] / "fixtures" / "signed-rank.json").read_text(encoding="utf8")
)["cases"]


@pytest.mark.parametrize(
    "case", [pytest.param(case, id=case["name"]) for case in SIGNED_RANK_CASES]
)
def test_signed_rank_p_when_given_a_fixture_case_does_return_the_judge_p(case: dict[str, object]):
    log_ratios = np.array(case["differences"])

    p = reports.signed_rank_p(log_ratios)

    assert p == case["p"]


def test_signed_rank_p_when_the_signed_ranks_balance_does_cap_p_at_1():
    log_ratios = np.array([0.01, 0.02, -0.03])

    p = reports.signed_rank_p(log_ratios)

    # Each tail holds 5 of the 8 sign patterns, so doubling the smaller one gives 1.25.
    assert p == 1
