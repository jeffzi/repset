import json
from collections.abc import Callable
from pathlib import Path

import empty_body_ratio
import pytest
from conftest import (
    OK,
    NamedReportFile,
    failed_result,
    find_row,
    find_rows,
    numbers,
    on_chromium_entry,
    result_of,
)

type Side = dict[str, float | int]
type Line = dict[str, object]
type Cells = dict[tuple[str, str], list[Line]]
type KeptDir = Callable[[str, Cells], Path]


def _side(median: float, mean: float, sd: float) -> Side:
    """A side of one process whose samples read `median`, `mean` and `sd`, in nanoseconds per call."""
    return {
        "min": median * 0.9,
        "p25": median * 0.95,
        "median": median,
        "p75": median * 1.05,
        "mean": mean,
        "sd": sd,
        "callsPerSample": 100,
    }


def _reading(measured: Side, empty: Side) -> Line:
    """A kept line of a process that read both sides."""
    return {"measured": measured, "empty": empty, "clockStepNs": 41.0, "error": None}


def _failure() -> Line:
    """A kept line of a process that failed."""
    return {"measured": None, "empty": None, "clockStepNs": None, "error": "Error: banana"}


def _ratio(ratio: float) -> Line:
    """A kept line whose ratio of medians and of means is `ratio`, over an empty side of 1 ns."""
    return _reading(_side(ratio, ratio, 1.0), _side(1.0, 1.0, 1.0))


def _spread(low: float, high: float, count: int = 300) -> list[Line]:
    """`count` kept lines whose ratios run from `low` to `high`, every other one at their midpoint."""
    return [_ratio(low), *[_ratio((low + high) / 2)] * (count - 2), _ratio(high)]


def _cells(changed: dict[str, list[Line]] | None = None) -> dict[tuple[str, str], list[Line]]:
    """The node cells of the bodies that place both kinds, 300 processes each, with `changed` bodies replaced or added.

    Shared-state cases keep 1.42 (N 1.10 from the do-nothing body, L 1.60) with every process of the
    pure body removed, and per-call cases keep 1.42 (N 1.10, L 30).
    """
    bodies = {
        "nothing": _spread(1.0, 1.10),
        "roots-4": _spread(4.0, 4.0),
        "roots-4-unused": _spread(1.0, 1.05),
        "object-2": _spread(1.60, 2.0),
        "per-call-nothing": _spread(1.0, 1.10),
        "per-call-sort": _spread(30.0, 36.0),
    } | (changed or {})
    return {("node", body): lines for body, lines in bodies.items()}


def _on_chromium(cells: Cells) -> Cells:
    """`cells` read on Chromium instead, each line naming the build it ran on."""
    return {
        ("chromium", body): [{**line, "version": "143.0.7499.4"} for line in lines]
        for (_, body), lines in cells.items()
    }


def _node_and_chromium_cells() -> Cells:
    """Node's default cells beside Chromium's, which place 1.73 against Node's 1.42."""
    placed = _on_chromium(
        _cells(
            {
                "nothing": _spread(1.0, 1.45),
                "roots-4-unused": _spread(1.0, 1.50),
                "object-2": _spread(2.0, 2.5),
            }
        ),
    )
    return _cells() | placed


@pytest.fixture
def kept_dir(tmp_path: Path) -> KeptDir:
    """Writes a probe directory `name` holding one kept file per (runtime, body), with a round file per round, a header and a rejected file beside them."""

    def write(name: str, cells: dict[tuple[str, str], list[Line]]) -> Path:
        directory = tmp_path / name
        (directory / "rejected").mkdir(parents=True)
        for round_number in range(1, max(map(len, cells.values()), default=1) + 1):
            (directory / f"round-{round_number:02d}.json").write_text(
                json.dumps({"round": round_number}), encoding="utf8"
            )
        (directory / "header.txt").write_text("banana\n", encoding="utf8")
        for (runtime, body), lines in cells.items():
            kept = [
                json.dumps({"round": index + 1, "runtime": runtime, "body": body, **line})
                for index, line in enumerate(lines)
            ]
            (directory / f"{runtime}-{body}.jsonl").write_text(
                "".join(f"{line}\n" for line in kept), encoding="utf8"
            )
            rejected = json.dumps({"round": 1, "runtime": runtime, "body": body, **_ratio(1000.0)})
            (directory / "rejected" / f"{runtime}-{body}.jsonl").write_text(
                f"{rejected}\n", encoding="utf8"
            )
        return directory

    return write


def _checked(body: str, ratios: list[float]) -> dict[str, object]:
    """A result of `body` on Node that passed, one process per ratio to the empty body."""
    measurements: list[dict[str, object]] = [
        {
            "repetition": None,
            "orderInRepetition": None,
            "time": {
                "stats": {"median": 10.0 * ratio, "mean": 10.0 * ratio},
                "checks": {"ratioToEmptyBody": ratio},
            },
            "memory": None,
        }
        for ratio in ratios
    ]
    return result_of(body, measurements, outcome=OK)


# ---------------------------------------------------------------------------
# cells
# ---------------------------------------------------------------------------


def test_main_when_an_empty_median_is_under_a_clock_step_does_keep_it_in_the_cells_ratio(
    kept_dir: KeptDir, capsys: pytest.CaptureFixture[str]
):
    line = _reading(_side(0.5, 1.0, 1.0), _side(0.2, 1.0, 1.0))
    directory = kept_dir("cell", {("node", "object-2"): [line]})

    empty_body_ratio.main([str(directory), "--table", "cells"])

    row = find_row(capsys.readouterr().out, "cell", "node", "object-2")
    assert row is not None
    assert row[2] == "2.500"


def test_main_when_cells_are_read_from_two_directories_does_print_each_directorys_own_rows(
    kept_dir: KeptDir, capsys: pytest.CaptureFixture[str]
):
    # Ratios of medians 2, 2.5 and 5; of means 2.2, 3.3 and 4.4. Differences over the larger sample
    # SD: 10 / 5, 18 / 5 and 32 / 10.
    first = kept_dir(
        "first",
        {
            ("node", "object-1"): [
                _reading(_side(20.0, 22.0, 5.0), _side(10.0, 10.0, 2.0)),
                _reading(_side(30.0, 33.0, 5.0), _side(12.0, 10.0, 2.0)),
            ]
        },
    )
    second = kept_dir(
        "second",
        {
            ("node", "object-1"): [
                _failure(),
                _reading(_side(40.0, 44.0, 5.0), _side(8.0, 10.0, 10.0)),
            ]
        },
    )

    empty_body_ratio.main([str(first), str(second), "--table", "cells"])

    out = capsys.readouterr().out
    first_rows = [
        numbers(row) for row in [cells[3:] for cells in find_rows(out, "first", "node", "object-1")]
    ]
    second_rows = [
        numbers(row)
        for row in [cells[3:] for cells in find_rows(out, "second", "node", "object-1")]
    ]
    assert first_rows == [
        pytest.approx([2, 0, 2.0, "n/a", 2.25, "n/a", 2.5]),
        pytest.approx([2.2, "n/a", 2.75, "n/a", 3.3]),
        pytest.approx([25.0, 11.0, 2.0, 3.6]),
    ]
    assert second_rows == [
        pytest.approx([2, 1, 5.0, "n/a", 5.0, "n/a", 5.0]),
        pytest.approx([4.4, "n/a", 4.4, "n/a", 4.4]),
        pytest.approx([40.0, 8.0, 3.2, 3.2]),
    ]


@pytest.mark.parametrize(
    ("count", "bounds"),
    [
        pytest.param(298, ["n/a", "n/a"], id="298-too-few"),
        pytest.param(299, [1.0, 299.0], id="299-extremes"),
        pytest.param(473, [2.0, 472.0], id="473-second-extremes"),
    ],
)
def test_main_when_a_cell_has_count_processes_does_bound_its_extreme_percentiles_by_order_statistics(
    kept_dir: KeptDir, capsys: pytest.CaptureFixture[str], count: int, bounds: list[float | str]
):
    directory = kept_dir(
        "cell", {("node", "roots-1"): [_ratio(float(index + 1)) for index in range(count)]}
    )

    empty_body_ratio.main([str(directory), "--table", "cells"])

    medians, _, _ = (
        numbers(row)
        for row in [
            cells[3:] for cells in find_rows(capsys.readouterr().out, "cell", "node", "roots-1")
        ]
    )
    assert [medians[3], medians[5]] == pytest.approx(bounds)


def test_main_when_every_process_of_a_body_failed_does_print_its_row_as_na(
    kept_dir: KeptDir, capsys: pytest.CaptureFixture[str]
):
    directory = kept_dir("cell", {("bun", "counter"): [_failure(), _failure()]})

    empty_body_ratio.main([str(directory), "--table", "cells"])

    medians, _means, readings = (
        numbers(row)
        for row in [
            cells[3:] for cells in find_rows(capsys.readouterr().out, "cell", "bun", "counter")
        ]
    )
    assert medians == pytest.approx([2, 2, *["n/a"] * 5])
    assert readings == ["n/a"] * 4


def test_main_when_a_kept_lines_round_has_no_round_file_does_drop_the_line(
    kept_dir: KeptDir, capsys: pytest.CaptureFixture[str]
):
    directory = kept_dir("cell", {("node", "object-1"): [_ratio(2.0), _ratio(3.0), _ratio(100.0)]})
    (directory / "round-03.json").unlink()

    empty_body_ratio.main([str(directory), "--table", "cells"])

    medians, _, _ = (
        numbers(row)
        for row in [
            cells[3:] for cells in find_rows(capsys.readouterr().out, "cell", "node", "object-1")
        ]
    )
    assert [medians[0], medians[6]] == pytest.approx([2, 3.0])


def _kept_bytes(*lines: Line) -> bytes:
    """`lines` as a kept file of `nothing` on Node holds them, in rounds from 1 unless a line names its own."""
    return "".join(
        json.dumps({"round": index + 1, "runtime": "node", "body": "nothing", **line}) + "\n"
        for index, line in enumerate(lines)
    ).encode()


@pytest.mark.parametrize(
    ("content", "fields"),
    [
        pytest.param(b"banana\n", (), id="not-json"),
        pytest.param(
            json.dumps(
                {
                    "round": 1,
                    "runtime": "node",
                    "body": "nothing",
                    "measured": None,
                    "error": "banana",
                }
            ).encode()
            + b"\n",
            ("empty", "clockStepNs"),
            id="lacks-a-field",
        ),
        pytest.param(b"\xff\xfe banana\n", (), id="not-utf-8"),
        pytest.param(
            _kept_bytes(_ratio(2.0), {**_ratio(2.0), "round": 1.5}),
            ("line 2", "round"),
            id="fractional-round",
        ),
        pytest.param(
            _kept_bytes(
                _ratio(2.0),
                _reading({**_side(2.0, 2.0, 1.0), "callsPerSample": 1.5}, _side(1.0, 1.0, 1.0)),
            ),
            ("line 2", "callsPerSample"),
            id="fractional-calls-per-sample",
        ),
        pytest.param(
            _kept_bytes(
                _ratio(2.0),
                _reading(_side(2.0, 2.0, 1.0), {**_side(1.0, 1.0, 1.0), "callsPerSample": 0}),
            ),
            ("line 2", "callsPerSample"),
            id="no-calls-per-sample",
        ),
    ],
)
def test_main_when_a_kept_file_is_unreadable_does_name_it(
    kept_dir: KeptDir, capsys: pytest.CaptureFixture[str], content: bytes, fields: tuple[str, ...]
):
    directory = kept_dir("cell", {("node", "object-1"): [_ratio(2.0)]})
    path = directory / "node-nothing.jsonl"
    path.write_bytes(content)

    empty_body_ratio.main([str(directory), "--table", "cells"])

    err = capsys.readouterr().err
    assert str(path) in err
    assert all(field in err for field in fields)


@pytest.mark.parametrize(
    "version",
    [
        pytest.param({}, id="missing"),
        pytest.param({"version": 143}, id="not-a-string"),
    ],
)
def test_main_when_a_browser_line_has_no_version_string_does_name_it(
    kept_dir: KeptDir, capsys: pytest.CaptureFixture[str], version: Line
):
    directory = kept_dir("cell", {("node", "object-1"): [_ratio(2.0)]})
    path = directory / "chromium-nothing.jsonl"
    line = {"round": 1, "runtime": "chromium", "body": "nothing", **_ratio(2.0), **version}
    path.write_text(json.dumps(line) + "\n", encoding="utf8")

    empty_body_ratio.main([str(directory), "--table", "cells"])

    err = capsys.readouterr().err
    assert str(path) in err
    assert "version" in err


def test_main_when_two_directories_share_a_name_does_name_both(
    kept_dir: KeptDir, capsys: pytest.CaptureFixture[str]
):
    first = kept_dir("first/cell", {("node", "object-1"): [_ratio(2.0)]})
    second = kept_dir("second/cell", {("node", "object-1"): [_ratio(3.0)]})

    empty_body_ratio.main([str(first), str(second), "--table", "cells"])

    err = capsys.readouterr().err
    assert str(first) in err
    assert str(second) in err


# ---------------------------------------------------------------------------
# checks
# ---------------------------------------------------------------------------


def test_main_when_reports_are_passed_does_print_each_checked_bodys_row(
    kept_dir: KeptDir, named_report_file: NamedReportFile, capsys: pytest.CaptureFixture[str]
):
    # One failure in five processes: Clopper-Pearson's one-sided 95 % upper bound is 65.7 %.
    directory = kept_dir("cell", {("node", "object-1"): [_ratio(2.0)]})
    reports = [
        named_report_file("first.json", [_checked("object-2", [3.0, 2.0, 5.0])]),
        named_report_file("second.json", [_checked("object-2", [4.0])]),
        named_report_file("third.json", [failed_result("object-2")]),
    ]

    empty_body_ratio.main([str(directory), "--table", "checks", "--reports", *map(str, reports)])

    [row] = (
        numbers(row)
        for row in [cells[2:] for cells in find_rows(capsys.readouterr().out, "node", "object-2")]
    )
    assert row == pytest.approx([2.0, 3.5, "1 of 5", "65.7 %"])


def test_main_when_two_entries_ran_one_runtime_does_print_a_checks_row_for_each(
    kept_dir: KeptDir, named_report_file: NamedReportFile, capsys: pytest.CaptureFixture[str]
):
    directory = kept_dir("cell", {("node", "object-1"): [_ratio(2.0)]})
    results = [
        on_chromium_entry(_checked("object-2", [ratio]), entry)
        for entry, ratio in (("chromium", 3.0), ("chromium@150", 5.0))
    ]
    report = named_report_file("report.json", results)

    empty_body_ratio.main([str(directory), "--table", "checks", "--reports", str(report)])

    out = capsys.readouterr().out
    assert numbers(find_row(out, "chromium", "object-2"))[:2] == [3.0, 3.0]
    assert numbers(find_row(out, "chromium@150", "object-2"))[:2] == [5.0, 5.0]


def _all_failed_checks_row(
    kept_dir: KeptDir, named_report_file: NamedReportFile, capsys: pytest.CaptureFixture[str]
) -> list[float | str]:
    """The checks table's cells for `nothing` on Node, whose only process failed."""
    directory = kept_dir("cell", {("node", "object-1"): [_ratio(2.0)]})
    report = named_report_file("report.json", [failed_result("nothing")])

    empty_body_ratio.main([str(directory), "--table", "checks", "--reports", str(report)])

    [row] = (
        numbers(row)
        for row in [cells[2:] for cells in find_rows(capsys.readouterr().out, "node", "nothing")]
    )
    return row


def test_main_when_every_process_of_a_checked_body_failed_does_print_its_ratios_as_na(
    kept_dir: KeptDir, named_report_file: NamedReportFile, capsys: pytest.CaptureFixture[str]
):
    row = _all_failed_checks_row(kept_dir, named_report_file, capsys)

    assert row[:2] == ["n/a", "n/a"]


def test_main_when_every_process_of_a_checked_body_failed_does_count_each_as_optimized_away(
    kept_dir: KeptDir, named_report_file: NamedReportFile, capsys: pytest.CaptureFixture[str]
):
    row = _all_failed_checks_row(kept_dir, named_report_file, capsys)

    assert row[2:] == ["1 of 1", "100.0 %"]


def test_main_when_a_checked_process_failed_in_another_phase_does_not_count_it_as_optimized_away(
    kept_dir: KeptDir, named_report_file: NamedReportFile, capsys: pytest.CaptureFixture[str]
):
    directory = kept_dir("cell", {("node", "object-1"): [_ratio(2.0)]})
    report = named_report_file(
        "report.json", [_checked("object-2", [3.0]), failed_result("object-2", "setup")]
    )

    empty_body_ratio.main([str(directory), "--table", "checks", "--reports", str(report)])

    [row] = [cells[2:] for cells in find_rows(capsys.readouterr().out, "node", "object-2")]
    assert row[2].split(" of ")[0] == "0"


# ---------------------------------------------------------------------------
# placement
# ---------------------------------------------------------------------------

_SEPARATED_BY_DIFFERENCE = [_reading(_side(1.6, 1.6, 0.01), _side(1.0, 1.0, 0.01))] * 300


@pytest.mark.parametrize(
    ("changed", "outcome"),
    [
        pytest.param(
            {
                "nothing": _spread(1.0, 1.45),
                "roots-4-unused": _spread(1.0, 1.50),
                "object-2": _spread(2.0, 2.5),
            },
            "threshold 1.73",
            id="threshold-at-geometric-mean",
        ),
        pytest.param(
            {"nothing": _spread(1.0, 1.70), "object-2": _SEPARATED_BY_DIFFERENCE},
            "separates by the difference only",
            id="difference-only",
        ),
        pytest.param(
            {"nothing": _spread(1.0, 1.41), "object-2": _spread(2.0, 2.5)},
            "keeps 1.42",
            id="lowest-value-at-todays",
        ),
        pytest.param(
            {"object-2": _spread(1.42, 2.0)},
            "keeps 1.42",
            id="highest-value-at-todays",
        ),
    ],
)
def test_main_when_placement_table_is_named_does_print_the_shared_state_outcome(
    kept_dir: KeptDir,
    capsys: pytest.CaptureFixture[str],
    changed: dict[str, list[Line]],
    outcome: str,
):
    directory = kept_dir("decision", _cells(changed))

    empty_body_ratio.main([str(directory), "--table", "placement"])

    assert find_row(capsys.readouterr().out, "shared-state node", "outcome") == [outcome]


def test_main_when_placement_table_reads_two_runtimes_does_place_each_runtimes_shared_state_cells_alone(
    kept_dir: KeptDir, capsys: pytest.CaptureFixture[str]
):
    bun = {
        ("bun", "nothing"): _spread(1.0, 1.70),
        ("bun", "roots-4"): _spread(4.0, 4.0),
        ("bun", "roots-4-unused"): _spread(1.0, 1.05),
        ("bun", "object-2"): _spread(0.8, 2.0),
    }
    directory = kept_dir("decision", _cells() | bun)

    empty_body_ratio.main([str(directory), "--table", "placement"])

    out = capsys.readouterr().out
    assert find_row(out, "shared-state node", "outcome") == ["keeps 1.42"]
    assert find_row(out, "shared-state bun", "outcome") == ["nothing separates"]


def test_main_when_placement_table_reads_only_a_browsers_cells_does_place_the_per_call_kind_from_them(
    kept_dir: KeptDir, capsys: pytest.CaptureFixture[str]
):
    cells = _cells({"per-call-nothing": _spread(1.0, 2.0)})
    directory = kept_dir("decision", _on_chromium(cells))

    empty_body_ratio.main([str(directory), "--table", "placement"])

    assert find_row(capsys.readouterr().out, "per-call", "outcome") == ["threshold 2.01"]


def test_main_when_placement_table_reads_no_cell_of_a_runtime_does_print_no_row_of_its_shared_state_kind(
    kept_dir: KeptDir, capsys: pytest.CaptureFixture[str]
):
    directory = kept_dir("decision", _cells())

    empty_body_ratio.main([str(directory), "--table", "placement"])

    out = capsys.readouterr().out
    kinds = [f"shared-state {runtime}" for runtime in ("node", "bun", "chromium", "webkit")]
    assert [kind for kind in kinds if find_rows(out, kind)] == ["shared-state node"]


def _placed_threshold_output(kept_dir: KeptDir, capsys: pytest.CaptureFixture[str]) -> str:
    """The placement table for a decision set whose pure body's highest ratio, 1.50, is N.

    N is on the removed side. Differences are the ratios less 1, every sample SD being 1.
    """
    changed = {
        "nothing": _spread(1.0, 1.45),
        "roots-4-unused": _spread(1.0, 1.50),
        "object-2": _spread(2.0, 2.5),
    }
    directory = kept_dir("decision", _cells(changed))

    empty_body_ratio.main([str(directory), "--table", "placement"])

    return capsys.readouterr().out


def test_main_when_placement_table_places_a_threshold_does_print_n_from_the_removed_side(
    kept_dir: KeptDir, capsys: pytest.CaptureFixture[str]
):
    out = _placed_threshold_output(kept_dir, capsys)

    ratio_n = find_row(out, "shared-state node", "ratio", "N")
    difference_n = find_row(out, "shared-state node", "difference", "N")
    assert ratio_n is not None
    assert difference_n is not None
    assert float(ratio_n[0]) == pytest.approx(1.50)
    assert float(difference_n[0]) == pytest.approx(0.50)


def test_main_when_placement_table_places_a_threshold_does_print_l_from_the_placing_body(
    kept_dir: KeptDir, capsys: pytest.CaptureFixture[str]
):
    out = _placed_threshold_output(kept_dir, capsys)

    ratio_l = find_row(out, "shared-state node", "ratio", "L")
    difference_l = find_row(out, "shared-state node", "difference", "L")
    assert ratio_l is not None
    assert difference_l is not None
    assert [ratio_l[0], float(ratio_l[1]), ratio_l[2]] == [
        "object-2",
        pytest.approx(2.0),
        "qualifies",
    ]
    assert [difference_l[0], float(difference_l[1]), difference_l[2]] == [
        "object-2",
        pytest.approx(1.0),
        "qualifies",
    ]


def test_main_when_placement_table_reads_two_directories_does_bound_each_directorys_cell_alone(
    kept_dir: KeptDir, capsys: pytest.CaptureFixture[str]
):
    # Each 300-process cell's bounds are its extremes; pooled, 600 processes bound inside them.
    first = kept_dir("first", _cells())
    second = kept_dir(
        "second", _cells({"nothing": _spread(1.0, 1.45), "object-2": _spread(1.50, 2.0)})
    )

    empty_body_ratio.main([str(first), str(second), "--table", "placement"])

    out = capsys.readouterr().out
    ratio_n, ratio_l = (
        find_row(out, "shared-state node", "ratio", "N"),
        find_row(out, "shared-state node", "ratio", "L"),
    )
    assert ratio_n is not None
    assert ratio_l is not None
    assert float(ratio_n[0]) == pytest.approx(1.45)
    assert [ratio_l[0], float(ratio_l[1])] == ["object-2", pytest.approx(1.50)]


def test_main_when_a_removed_pure_cell_has_unremoved_processes_does_take_n_from_its_removed_processes(
    kept_dir: KeptDir, capsys: pytest.CaptureFixture[str]
):
    # 300 processes nearer the do-nothing body's median than roots-4's, then 5 that read as roots-4.
    directory = kept_dir(
        "decision", _cells({"roots-4-unused": _spread(1.0, 1.50) + [_ratio(4.0)] * 5})
    )

    empty_body_ratio.main([str(directory), "--table", "placement"])

    ratio_n = find_row(capsys.readouterr().out, "shared-state node", "ratio", "N")
    assert ratio_n is not None
    assert float(ratio_n[0]) == pytest.approx(1.50)


def test_main_when_the_nearest_value_to_the_geometric_mean_is_n_does_place_the_threshold_above_n(
    kept_dir: KeptDir, capsys: pytest.CaptureFixture[str]
):
    # N 1.00 and L 1.01: their geometric mean, 1.004988, is nearest 1.00, which is not above N.
    changed = {
        "nothing": _spread(1.0, 1.0),
        "roots-4-unused": _spread(1.0, 1.0),
        "object-2": _spread(1.01, 2.0),
    }
    directory = kept_dir("decision", _cells(changed))

    empty_body_ratio.main([str(directory), "--table", "placement"])

    assert find_row(capsys.readouterr().out, "shared-state node", "outcome") == ["threshold 1.01"]


@pytest.mark.parametrize(
    ("unused", "printed"),
    [
        pytest.param(_spread(4.0, 4.0), ["not removed here"], id="none-removed"),
        pytest.param(
            [_ratio(1.50)] * 3 + [_ratio(1.0)] * 7 + [_ratio(4.0)] * 290,
            ["10 of 300 removed", "3 at or above"],
            id="some-removed",
        ),
    ],
)
def test_main_when_placement_table_classes_the_pure_body_does_print_how_many_processes_are_removed(
    kept_dir: KeptDir, capsys: pytest.CaptureFixture[str], unused: list[Line], printed: list[str]
):
    directory = kept_dir("decision", _cells({"roots-4-unused": unused}))

    empty_body_ratio.main([str(directory), "--table", "placement"])

    assert (
        find_row(capsys.readouterr().out, "shared-state node", "pure body", "decision", "node")
        == printed
    )


def test_main_when_placement_table_classes_a_pure_cell_does_use_its_own_directorys_medians(
    kept_dir: KeptDir, capsys: pytest.CaptureFixture[str]
):
    # In `second`, 3.8 is nearer, on the log scale, the do-nothing median 2.5 than roots-4's 8.0; it is
    # nearer roots-4's 4.0 than `first`'s do-nothing median 1.05, and than the pooled medians.
    first = kept_dir("first", _cells())
    changed = {
        "nothing": _spread(2.4, 2.6),
        "roots-4": _spread(8.0, 8.0),
        "roots-4-unused": _spread(3.8, 3.8),
    }
    second = kept_dir("second", _cells(changed))

    empty_body_ratio.main([str(first), str(second), "--table", "placement"])

    assert find_row(
        capsys.readouterr().out, "shared-state node", "pure body", "second", "node"
    ) == ["removed"]


def test_main_when_placement_table_has_a_threshold_does_print_whether_each_directorys_body_passes_at_it(
    kept_dir: KeptDir, capsys: pytest.CaptureFixture[str]
):
    first = kept_dir("first", _cells({"object-1": _spread(1.42, 2.0)}))
    second = kept_dir("second", _cells({"object-1": _spread(1.41, 2.0)}))

    empty_body_ratio.main([str(first), str(second), "--table", "placement"])

    out = capsys.readouterr().out
    assert find_row(out, "shared-state node", "first", "node", "object-1") == ["passes"]
    assert find_row(out, "shared-state node", "second", "node", "object-1") == ["fails"]


@pytest.mark.parametrize(
    ("kind", "body", "lines"),
    [
        pytest.param("shared-state node", "nothing", _spread(1.0, 1.10, 298), id="do-nothing-body"),
        pytest.param("per-call", "per-call-sort", _spread(30.0, 36.0, 298), id="placing-body"),
    ],
)
def test_main_when_a_directorys_placing_cell_has_under_299_processes_does_name_it(
    kept_dir: KeptDir, capsys: pytest.CaptureFixture[str], kind: str, body: str, lines: list[Line]
):
    full = kept_dir("full", _cells())
    short = kept_dir("short", _cells({body: lines}))

    empty_body_ratio.main([str(full), str(short), "--table", "placement"])

    unplaced = find_row(capsys.readouterr().out, kind, "no placement")
    assert unplaced is not None
    assert unplaced[:3] == ["short", "node", body]


# ---------------------------------------------------------------------------
# confirmation
# ---------------------------------------------------------------------------


def _confirming(unused: list[Line]) -> dict[tuple[str, str], list[Line]]:
    """Node cells of a set read at 1.42 on both kinds: 2 of 10 do-nothing processes at or above it, 1 of 10 placing processes under it."""
    return {
        ("node", "nothing"): [_ratio(1.50)] * 2 + [_ratio(1.0)] * 8,
        ("node", "roots-4"): [_ratio(4.0)] * 10,
        ("node", "roots-4-unused"): unused,
        ("node", "object-2"): [_ratio(1.30)] + [_ratio(2.0)] * 9,
        ("node", "per-call-nothing"): [_ratio(1.0)] * 10,
        ("node", "per-call-sort"): [_ratio(30.0)] * 10,
    }


def test_main_when_confirmation_table_counts_at_the_decisions_threshold_does_print_each_count_and_verdict(
    kept_dir: KeptDir, capsys: pytest.CaptureFixture[str]
):
    # Columns: the count, the cell's processes, the contradicting count k, the counts read, the verdict.
    decision = kept_dir("decision", _cells())
    other = kept_dir("other", _confirming([_ratio(1.50)] + [_ratio(1.0)] * 299))

    empty_body_ratio.main([str(other), "--table", "confirmation", "--decision", str(decision)])

    out = capsys.readouterr().out
    assert find_row(out, "shared-state node", "other", "node", "nothing") == [
        "2",
        "10",
        "2",
        "5",
        "contradicts",
    ]
    assert find_row(out, "shared-state node", "other", "node", "roots-4-unused") == [
        "1",
        "300",
        "9",
        "5",
        "confirms",
    ]
    assert find_row(out, "shared-state node", "other", "node", "object-2") == [
        "1",
        "10",
        "2",
        "5",
        "confirms",
    ]


def test_main_when_confirmation_table_reads_two_directories_does_count_each_directorys_cells(
    kept_dir: KeptDir, capsys: pytest.CaptureFixture[str]
):
    decision = kept_dir("decision", _cells())
    first = kept_dir("first", _confirming([_ratio(1.0)] * 300))
    second = kept_dir(
        "second", _confirming([_ratio(1.0)] * 300) | {("node", "nothing"): [_ratio(1.0)] * 10}
    )

    empty_body_ratio.main(
        [str(first), str(second), "--table", "confirmation", "--decision", str(decision)]
    )

    out = capsys.readouterr().out
    assert find_row(out, "shared-state node", "first", "node", "nothing") == [
        "2",
        "10",
        "2",
        "10",
        "contradicts",
    ]
    assert find_row(out, "shared-state node", "second", "node", "nothing") == [
        "0",
        "10",
        "2",
        "10",
        "confirms",
    ]


def test_main_when_confirmation_reads_a_process_at_the_threshold_does_count_it_for_the_removed_side(
    kept_dir: KeptDir, capsys: pytest.CaptureFixture[str]
):
    decision = kept_dir("decision", _cells())
    at_threshold = {("node", "nothing"): [_ratio(1.42)] * 2 + [_ratio(1.0)] * 8}
    other = kept_dir("other", _confirming([_ratio(1.0)] * 300) | at_threshold)

    empty_body_ratio.main([str(other), "--table", "confirmation", "--decision", str(decision)])

    out = capsys.readouterr().out
    nothing = find_row(out, "shared-state node", "other", "node", "nothing")
    assert nothing is not None
    assert nothing[0] == "2"


def test_main_when_confirmation_table_reads_a_pure_process_not_removed_does_not_count_it(
    kept_dir: KeptDir, capsys: pytest.CaptureFixture[str]
):
    decision = kept_dir("decision", _cells())
    other = kept_dir("other", _confirming([_ratio(4.0)] + [_ratio(1.0)] * 299))

    empty_body_ratio.main([str(other), "--table", "confirmation", "--decision", str(decision)])

    counted = find_row(
        capsys.readouterr().out, "shared-state node", "other", "node", "roots-4-unused"
    )
    assert counted is not None
    assert counted[0] == "0"


def test_main_when_the_pure_body_is_not_removed_in_the_decision_does_count_nothing_of_it(
    kept_dir: KeptDir, capsys: pytest.CaptureFixture[str]
):
    decision = kept_dir("decision", _cells({"roots-4-unused": _spread(4.0, 4.0)}))
    other = kept_dir("other", _confirming([_ratio(1.0)] * 300))

    empty_body_ratio.main([str(other), "--table", "confirmation", "--decision", str(decision)])

    out = capsys.readouterr().out
    assert find_row(out, "shared-state node", "other", "node", "nothing") is not None
    assert find_row(out, "shared-state node", "other", "node", "roots-4-unused") is None


def test_main_when_the_pure_body_is_not_removed_in_the_other_set_does_count_nothing_of_it(
    kept_dir: KeptDir, capsys: pytest.CaptureFixture[str]
):
    decision = kept_dir("decision", _cells())
    other = kept_dir("other", _confirming([_ratio(1.0)] + [_ratio(4.0)] * 299))

    empty_body_ratio.main([str(other), "--table", "confirmation", "--decision", str(decision)])

    out = capsys.readouterr().out
    counted = find_row(out, "shared-state node", "other", "node", "nothing")
    assert find_row(out, "shared-state node", "other", "node", "roots-4-unused") is None
    assert counted is not None


def test_main_when_the_decision_gave_a_kind_no_threshold_does_print_both_placements(
    kept_dir: KeptDir, capsys: pytest.CaptureFixture[str]
):
    unqualified = {"per-call-nothing": _spread(1.0, 1.501), "per-call-sort": _spread(1.509, 2.0)}
    decision = kept_dir("decision", _cells(unqualified))
    other = kept_dir("other", _cells())

    empty_body_ratio.main([str(other), "--table", "confirmation", "--decision", str(decision)])

    out = capsys.readouterr().out
    assert find_row(out, "decision", "per-call", "outcome") == ["keeps today's check"]
    assert find_row(out, "other", "per-call", "outcome") == ["keeps 1.42"]


def test_main_when_confirmation_table_reads_chromium_cells_does_count_them_at_chromiums_threshold(
    kept_dir: KeptDir, capsys: pytest.CaptureFixture[str]
):
    # The decision keeps 1.42 on Node and places 1.73 on Chromium: the 2 do-nothing processes at 1.50
    # count at Node's threshold only.
    decision = kept_dir("decision", _node_and_chromium_cells())
    other = kept_dir("other", _on_chromium(_confirming([_ratio(1.0)] * 300)))

    empty_body_ratio.main([str(other), "--table", "confirmation", "--decision", str(decision)])

    counted = find_row(
        capsys.readouterr().out, "shared-state chromium", "other", "chromium", "nothing"
    )
    assert counted is not None
    assert [counted[0], counted[-1]] == ["0", "confirms"]


# ---------------------------------------------------------------------------
# rules
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("body", "limit", "failing_medians"),
    [
        pytest.param("object-2", 1.42, 1, id="shared-state"),
        pytest.param("microsecond", 1.42, 1, id="shared-state-at-a-fixed-count"),
        pytest.param("per-call-sort", 1.51, 3, id="per-call"),
    ],
)
def test_main_when_rules_table_is_named_does_count_the_processes_under_each_rules_limit(
    kept_dir: KeptDir,
    capsys: pytest.CaptureFixture[str],
    body: str,
    limit: float,
    failing_medians: int,
):
    # Columns: the processes read, the means under 1.42, the empty means at 0, the medians' limit,
    # the medians under it, the empty medians at 0.
    empty = _side(1.0, 1.0, 1.0)
    ratios = [(1.41, 1.41), (1.42, 1.41), (1.50, 1.42), (1.51, 2.0)]
    lines = [_reading(_side(median, mean, 1.0), empty) for median, mean in ratios]
    directory = kept_dir("cell", {("node", body): [*lines, _failure()]})

    empty_body_ratio.main([str(directory), "--table", "rules"])

    row = find_row(capsys.readouterr().out, "cell", "node", body)
    assert numbers(row) == [4, 2, 0, limit, failing_medians, 0]


def test_main_when_an_empty_body_reads_under_a_clock_step_does_fail_by_mean_but_read_a_step_by_median(
    kept_dir: KeptDir, capsys: pytest.CaptureFixture[str]
):
    # Each side's samples hold 100 calls, so a clock step of 41 ns reads 0.41 ns per call.
    lines = [
        _ratio(1.0),
        _ratio(3.0),
        _reading(_side(5.0, 5.0, 1.0), _side(0.0, 1.0, 1.0)),
        _reading(_side(5.0, 5.0, 1.0), _side(0.0, 0.0, 0.0)),
        _reading(_side(0.0, 0.0, 0.0), _side(0.0, 0.0, 0.0)),
        _reading(_side(0.5, 5.0, 1.0), _side(0.0, 1.0, 1.0)),
        _reading(_side(0.5, 5.0, 1.0), _side(0.2, 1.0, 1.0)),
    ]
    directory = kept_dir("cell", {("node", "object-2"): lines})

    empty_body_ratio.main([str(directory), "--table", "rules"])

    row = find_row(capsys.readouterr().out, "cell", "node", "object-2")
    assert numbers(row) == [7, 3, 2, 1.42, 4, 4]


# ---------------------------------------------------------------------------
# tables
# ---------------------------------------------------------------------------


def test_main_when_cells_table_is_named_does_print_only_the_cells_block(
    kept_dir: KeptDir, capsys: pytest.CaptureFixture[str]
):
    directory = kept_dir("cell", _cells())

    empty_body_ratio.main([str(directory), "--table", "cells"])

    out = capsys.readouterr().out
    assert find_rows(out, "cell", "node", "per-call-nothing")
    assert find_row(out, "per-call", "outcome") is None


def test_main_when_no_table_is_named_does_print_every_table_but_the_confirmation(
    kept_dir: KeptDir, named_report_file: NamedReportFile, capsys: pytest.CaptureFixture[str]
):
    directory = kept_dir("cell", _cells())
    report = named_report_file("report.json", [_checked("per-call-nothing", [2.0, 3.0])])

    empty_body_ratio.main([str(directory), "--reports", str(report)])

    out = capsys.readouterr().out
    assert [
        find_rows(out, "cell", "node", "per-call-nothing") != [],
        find_row(out, "node", "per-call-nothing") is not None,
        find_row(out, "per-call", "outcome") is not None,
        "Processes repset would fail" in out,
        find_rows(out, "decision") != [],
    ] == [True, True, True, True, False]


def test_main_when_a_decision_is_given_without_a_table_does_print_the_confirmation(
    kept_dir: KeptDir, capsys: pytest.CaptureFixture[str]
):
    directory = kept_dir("cell", _cells())
    decision = kept_dir("decision", _cells())

    empty_body_ratio.main([str(directory), "--decision", str(decision)])

    out = capsys.readouterr().out
    assert find_row(out, "shared-state node", "cell", "node", "nothing") is not None


def test_main_when_confirmation_is_named_without_a_decision_does_exit_2(kept_dir: KeptDir):
    directory = kept_dir("cell", _cells())

    code = empty_body_ratio.main([str(directory), "--table", "confirmation"])

    assert code == 2
