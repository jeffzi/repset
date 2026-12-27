import calibration
import pytest
from conftest import (
    OK,
    NamedReportFile,
    failed_result,
    find_row,
    numbers,
    on_chromium_entry,
    result_of,
)

type Measurement = dict[str, object]
type Result = dict[str, object]


def _timed(
    median_ns: float, calls: int, step_ns: float, warmup: int, timing_ms: float
) -> Measurement:
    """A measurement whose per-call median is `median_ns` at `calls` calls per sample on a clock step of `step_ns`."""
    sampling = {
        "timerResolutionNs": step_ns,
        "callsPerSample": calls,
        "callsPerSampleFixed": False,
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


def _ok(body: str, measurement: Measurement) -> Result:
    """A result of `body` on Node that passed with one measurement."""
    return result_of(body, [measurement], outcome=OK)


# ---------------------------------------------------------------------------
# calibration
# ---------------------------------------------------------------------------


def test_main_when_reports_hold_a_bodys_processes_does_print_its_figures_per_runtime(
    named_report_file: NamedReportFile, capsys: pytest.CaptureFixture[str]
):
    # Spans in clock steps: 2 x 1000 / 40 = 50, 3 x 1000 / 40 = 75 and 1 x 2000 / 50 = 40.
    # Warmups 10, 60 and 20: their median, 20, is not their mean, 30.
    # On Bun, one process spans 4 x 500 / 20 = 100 steps.
    on_bun = result_of("object-1", [_timed(4.0, 500, 20.0, 30, 800.0)], runtime="bun", outcome=OK)
    reports = [
        named_report_file(
            "first.json",
            [_ok("object-1", _timed(2.0, 1000, 40.0, 10, 1000.0)), on_bun],
        ),
        named_report_file("second.json", [_ok("object-1", _timed(3.0, 1000, 40.0, 60, 1500.0))]),
        named_report_file("third.json", [_ok("object-1", _timed(1.0, 2000, 50.0, 20, 1200.0))]),
        named_report_file(
            "fourth.json",
            [failed_result("object-1")],
        ),
    ]

    calibration.main([*map(str, reports)])

    out = capsys.readouterr().out
    assert numbers(find_row(out, "node", "object-1")) == pytest.approx(
        [3, 1000, 50.0, 40.0, 20, 60, 1200.0]
    )
    assert numbers(find_row(out, "bun", "object-1")) == pytest.approx(
        [1, 500, 100.0, 100.0, 30, 30, 800.0]
    )


def test_main_when_two_entries_ran_one_runtime_does_print_a_row_for_each(
    named_report_file: NamedReportFile, capsys: pytest.CaptureFixture[str]
):
    results = [
        on_chromium_entry(_ok("object-1", _timed(2.0, calls, 40.0, 10, 1000.0)), entry)
        for entry, calls in (("chromium", 1000), ("chromium@150", 500))
    ]
    report = named_report_file("report.json", results)

    calibration.main([str(report)])

    out = capsys.readouterr().out
    assert numbers(find_row(out, "chromium", "object-1"))[:2] == [1, 1000]
    assert numbers(find_row(out, "chromium@150", "object-1"))[:2] == [1, 500]


def test_main_when_every_process_of_a_body_failed_does_print_its_row_as_na(
    named_report_file: NamedReportFile, capsys: pytest.CaptureFixture[str]
):
    report = named_report_file(
        "report.json",
        [failed_result("counter"), _ok("object-1", _timed(2.0, 1000, 40.0, 10, 1000.0))],
    )

    calibration.main([str(report)])

    assert numbers(find_row(capsys.readouterr().out, "node", "counter")) == [0, *["n/a"] * 6]


def test_main_when_a_report_holds_an_unreadable_sampling_field_does_exit_2_naming_it(
    named_report_file: NamedReportFile, capsys: pytest.CaptureFixture[str]
):
    measurement = _timed(2.0, 1000, 40.0, 10, 1000.0)
    time = measurement["time"]
    assert isinstance(time, dict)
    time["sampling"] = {**time["sampling"], "timingMs": "banana"}
    report = named_report_file("report.json", [_ok("object-1", measurement)])

    code = calibration.main([str(report)])

    assert code == 2
    assert "timingMs" in capsys.readouterr().err
