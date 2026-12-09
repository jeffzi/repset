import re

import calibration
import pytest
from conftest import OK, NamedReportFile, failed_result, find_row, result_of

type Measurement = dict[str, object]
type Result = dict[str, object]


def _timed(  # noqa: PLR0913 - one argument per sampling field the report holds
    median_ns: float,
    calls: int,
    step_ns: float,
    warmup: int,
    timing_ms: float,
    *,
    fixed: bool = False,
) -> Measurement:
    """A measurement whose per-call median is `median_ns` at `calls` calls per sample on a clock step of `step_ns`."""
    sampling = {
        "timerResolutionNs": step_ns,
        "callsPerSample": calls,
        "callsPerSampleFixed": fixed,
        "warmupSampleCount": warmup,
        "timingAttemptCount": 1,
        "timingMs": timing_ms,
    }
    return {
        "repetition": None,
        "orderInRepetition": None,
        "time": {"stats": {"median": median_ns}, "sampling": sampling},
        "memory": None,
    }


def _ok(body: str, measurement: Measurement, runtime: str = "node") -> Result:
    """A result of `body` on `runtime` that passed with one measurement."""
    return result_of(body, [measurement], runtime=runtime, outcome=OK)


def _values(columns: list[str] | None) -> list[float | str]:
    """`columns` as numbers where they read as one."""
    assert columns is not None
    return [float(cell) if re.fullmatch(r"-?[\d.]+", cell) else cell for cell in columns]


# ---------------------------------------------------------------------------
# calibration
# ---------------------------------------------------------------------------


def test_main_when_reports_hold_a_bodys_processes_does_print_its_figures_per_runtime(
    named_report_file: NamedReportFile, capsys: pytest.CaptureFixture[str]
):
    # Spans in clock steps: 2 x 1000 / 40 = 50, 3 x 1000 / 40 = 75 and 1 x 2000 / 50 = 40.
    # Warmups 10, 60 and 20: their median, 20, is not their mean, 30.
    reports = [
        named_report_file("first.json", [_ok("object-1", _timed(2.0, 1000, 40.0, 10, 1000.0))]),
        named_report_file("second.json", [_ok("object-1", _timed(3.0, 1000, 40.0, 60, 1500.0))]),
        named_report_file("third.json", [_ok("object-1", _timed(1.0, 2000, 50.0, 20, 1200.0))]),
        named_report_file(
            "fourth.json",
            [
                failed_result("object-1"),
                _ok("object-1", _timed(5.0, 400, 25.0, 7, 900.0), runtime="bun"),
            ],
        ),
    ]

    code = calibration.main([*map(str, reports)])

    out = capsys.readouterr().out
    assert code == 0
    assert _values(find_row(out, "node", "object-1")) == pytest.approx(
        [3, 1000, 50.0, 40.0, 20, 60, 1200.0]
    )
    assert _values(find_row(out, "bun", "object-1")) == pytest.approx(
        [1, 400, 80.0, 80.0, 7, 7, 900.0]
    )


@pytest.mark.parametrize(
    ("fixed", "mark"),
    [
        pytest.param([True, True], ["fixed"], id="all-fixed"),
        pytest.param([True, False], [], id="some-fixed"),
    ],
)
def test_main_when_processes_ran_at_a_fixed_count_does_mark_the_body_only_when_all_did(
    named_report_file: NamedReportFile,
    capsys: pytest.CaptureFixture[str],
    fixed: list[bool],
    mark: list[str],
):
    # Spans in clock steps: 0.5 x 10 / 40 = 0.125 and 2 x 10 / 40 = 0.5.
    reports = [
        named_report_file(
            "first.json", [_ok("nothing", _timed(0.5, 10, 40.0, 3, 1000.0, fixed=fixed[0]))]
        ),
        named_report_file(
            "second.json", [_ok("nothing", _timed(2.0, 10, 40.0, 5, 1000.0, fixed=fixed[1]))]
        ),
    ]

    code = calibration.main([*map(str, reports)])

    assert code == 0
    assert _values(find_row(capsys.readouterr().out, "node", "nothing")) == pytest.approx(
        [2, 10, 0.3125, 0.125, 4, 5, 1000.0, *mark]
    )


def test_main_when_every_process_of_a_body_failed_does_print_its_row_as_na(
    named_report_file: NamedReportFile, capsys: pytest.CaptureFixture[str]
):
    report = named_report_file(
        "report.json",
        [failed_result("counter"), _ok("object-1", _timed(2.0, 1000, 40.0, 10, 1000.0))],
    )

    code = calibration.main([str(report)])

    assert code == 0
    assert _values(find_row(capsys.readouterr().out, "node", "counter")) == [0, *["n/a"] * 6]


# ---------------------------------------------------------------------------
# tables
# ---------------------------------------------------------------------------


def test_main_when_the_table_is_named_does_print_it_within_100_characters(
    named_report_file: NamedReportFile, capsys: pytest.CaptureFixture[str]
):
    wide = _timed(123456.789, 123456789, 0.001, 987654321, 123456.789, fixed=True)
    report = named_report_file(
        "report.json", [_ok("per-call-nothing", wide), failed_result("per-call-nothing")]
    )

    code = calibration.main([str(report), "--table", "calibration"])

    lines = capsys.readouterr().out.strip("\n").splitlines()
    assert code == 0
    assert find_row("\n".join(lines), "node", "per-call-nothing") is not None
    assert max(len(line) for line in lines) <= 100


@pytest.mark.parametrize(
    "change",
    [
        pytest.param({"warmupSampleCount": None}, id="warmup-null"),
        pytest.param({"callsPerSampleFixed": "banana"}, id="fixed-not-a-boolean"),
        pytest.param({"timingMs": "banana"}, id="timing-not-a-number"),
    ],
)
def test_main_when_a_report_holds_an_unreadable_sampling_field_does_exit_2_naming_it(
    named_report_file: NamedReportFile,
    capsys: pytest.CaptureFixture[str],
    change: dict[str, object],
):
    measurement = _timed(2.0, 1000, 40.0, 10, 1000.0)
    time = measurement["time"]
    assert isinstance(time, dict)
    time["sampling"] = {**time["sampling"], **change}
    report = named_report_file("report.json", [_ok("object-1", measurement)])

    code = calibration.main([str(report)])

    assert code == 2
    assert str(report) in capsys.readouterr().err
