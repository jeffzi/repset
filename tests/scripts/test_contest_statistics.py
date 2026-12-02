import math
from collections.abc import Callable
from pathlib import Path

import pytest

import estimate
import noise
import order
import pairing
from conftest import ContenderResult, ReportFile
from reports import Pair, Process

type BodiesReport = Callable[[dict[str, tuple[list[float], list[float]]]], Path]
type RuntimesReport = Callable[[dict[tuple[str, str], int]], Path]

# One cell of seven process medians whose slowest sits 0.2 above a spread of 0.01.
SLOW_CELL = [100.0 * math.exp(x) for x in (-0.2, -0.01, 0.0, 0.0, 0.01, 0.01, 0.2)]

# Scales a median absolute deviation to the standard deviation of a normal distribution.
ROBUST_SD_PER_MAD = 1.4826


def _pair(a: float, b: float, *, b_first: bool = False) -> Pair:
    """A repetition whose contender a read `a` and b read `b`, a running first unless `b_first`."""
    return Pair(Process(a, 2 if b_first else 1), Process(b, 1 if b_first else 2))


def _ratios(log_ratios: list[float]) -> list[Pair]:
    """One repetition per log ratio ln(b / a), a reading 1 and running first."""
    return [_pair(1.0, math.exp(x)) for x in log_ratios]


# ---------------------------------------------------------------------------
# noise
# ---------------------------------------------------------------------------


def test_largest_gap_when_a_is_the_slower_process_does_measure_from_the_faster():
    pairs = [_pair(100.0, 110.0), _pair(100.0, 80.0)]

    gap = noise.largest_gap(pairs)

    assert gap == pytest.approx(0.25)


def test_body_spreads_when_body_has_repetitions_does_return_sd_of_log_ratios():
    bodies = {"apple": _ratios([0.0, 0.1, 0.2])}

    spreads = noise.body_spreads(bodies)

    assert spreads == {"apple": pytest.approx(0.1)}


@pytest.fixture
def bodies_report(contender_result: ContenderResult, report_file: ReportFile) -> BodiesReport:
    """Writes a report of one A/A contest per body on Node: a's then b's process medians, one per repetition."""

    def write(bodies: dict[str, tuple[list[float], list[float]]]) -> Path:
        results = [
            contender_result(body, side, [(index + 1, order, median) for index, median in enumerate(medians)])
            for body, (a, b) in bodies.items()
            for side, order, medians in (("a", 1, a), ("b", 2, b))
        ]
        return report_file(results)

    return write


def test_main_when_bodies_differ_does_print_each_body_spread(
    bodies_report: BodiesReport, capsys: pytest.CaptureFixture[str]
):
    ratios = {"apple": [0.1, 0.3], "kiwi": [0.0, 0.4], "pear": [0.0, 0.1]}
    path = bodies_report(
        {body: ([100.0] * len(xs), [100.0 * math.exp(x) for x in xs]) for body, xs in ratios.items()},
    )

    noise.main([str(path)])

    lines = capsys.readouterr().out.splitlines()
    node_rows = [line.split() for line in lines if line.startswith("node ")]
    body_rows = [row for row in node_rows if row[1] in ratios]
    assert [row[:4] for row in body_rows] == [
        ["node", "apple", "2", "14.1"],
        ["node", "kiwi", "2", "28.3"],
        ["node", "pear", "2", "7.1"],
    ]


def test_main_when_contenders_differ_does_measure_slowest_against_its_own_contender(
    bodies_report: BodiesReport, capsys: pytest.CaptureFixture[str]
):
    # Against b's own median, 200, b's 260 reads ln 1.3; pooled with a's processes the center drops to about 141.
    path = bodies_report({"apple": ([100.0, 100.0, 100.0], [200.0, 200.0, 260.0])})

    noise.main([str(path)])

    out = capsys.readouterr().out
    slow_row = out.split("Record 4: slow processes")[1].splitlines()[2]
    assert slow_row.split()[:3] == ["node", "6", f"{100 * math.log(1.3):.2f}"]


def test_spread_ratio_when_bodies_differ_does_divide_largest_by_smallest():
    spreads = {"apple": 0.01, "kiwi": 0.3, "pear": 0.05}

    ratio = noise.spread_ratio(spreads)

    assert ratio == pytest.approx(30.0)


def test_size_order_when_larger_bodies_are_quieter_does_return_negative_one():
    bodies = {
        "apple": [_pair(1000.0, 1000.0), _pair(1000.0, 1100.0)],
        "kiwi": [_pair(100.0, 100.0), _pair(100.0, 130.0)],
        "pear": [_pair(10.0, 10.0), _pair(10.0, 20.0)],
    }

    rho = noise.size_order(bodies)

    assert rho == pytest.approx(-1.0)


def test_slowest_when_cells_differ_does_return_largest_log_excess_over_cell_median():
    cells = [[100.0, 100.0, 100.0, 130.0], [10.0, 10.0, 12.0]]

    slowest = noise.slowest(cells)

    assert slowest == pytest.approx(math.log(1.3))


def test_slow_shape_when_one_process_is_slow_does_count_it_in_robust_deviations():
    cells = [SLOW_CELL]

    shape = noise.slow_shape(cells)

    assert shape.share == pytest.approx(1 / 7)
    assert shape.excess == pytest.approx(0.2 / (ROBUST_SD_PER_MAD * 0.01))


def test_slow_shape_when_a_cell_has_no_spread_does_leave_it_out():
    cells = [SLOW_CELL, [5.0, 5.0, 5.0]]

    shape = noise.slow_shape(cells)

    assert shape.share == pytest.approx(1 / 7)


# ---------------------------------------------------------------------------
# pairing
# ---------------------------------------------------------------------------


def test_variance_ratio_when_repetitions_share_noise_does_compare_with_cross_repetition_pairs():
    pairs = [
        _pair(math.exp(0.0), math.exp(1.0)),
        _pair(math.exp(1.0), math.exp(1.0)),
        _pair(math.exp(2.0), math.exp(3.0)),
    ]

    ratio = pairing.variance_ratio(pairs)

    assert ratio == pytest.approx(0.1)


def test_within_correlation_when_one_contender_reads_constant_does_return_nan():
    pairs = [_pair(1.0, math.exp(0.0)), _pair(1.0, math.exp(1.0)), _pair(1.0, math.exp(2.0))]

    correlation = pairing.within_correlation(pairs)

    assert math.isnan(correlation)


@pytest.fixture
def runtimes_report(contender_result: ContenderResult, report_file: ReportFile) -> RuntimesReport:
    """Writes a report of one contest per (runtime, body), each holding that many paired repetitions."""

    def write(repetitions: dict[tuple[str, str], int]) -> Path:
        results = [
            {
                **contender_result(
                    body,
                    side,
                    [(index + 1, order, 100.0 * math.exp(0.1 * index * (order - 1))) for index in range(count)],
                ),
                "runtime": {"name": runtime, "version": "1.0.0"},
            }
            for (runtime, body), count in repetitions.items()
            for side, order in (("a", 1), ("b", 2))
        ]
        return report_file(results)

    return write


def test_main_when_a_runtime_has_no_body_with_two_repetitions_does_exit_2_naming_it(
    runtimes_report: RuntimesReport, capsys: pytest.CaptureFixture[str]
):
    path = runtimes_report({("node", "apple"): 3, ("bun", "apple"): 1, ("bun", "kiwi"): 1})

    code = pairing.main([str(path)])

    err = capsys.readouterr().err
    assert code == 2
    assert "bun" in err
    assert "node" not in err


def test_main_when_every_runtime_has_a_body_with_two_repetitions_does_print_each_such_body(
    runtimes_report: RuntimesReport, capsys: pytest.CaptureFixture[str]
):
    path = runtimes_report({("node", "apple"): 3, ("node", "kiwi"): 1, ("bun", "apple"): 2})

    code = pairing.main([str(path)])

    rows = [line.split()[:2] for line in capsys.readouterr().out.splitlines() if line.startswith(("node ", "bun "))]
    assert code == 0
    assert sorted(rows) == [["bun", "apple"], ["node", "apple"]]


# ---------------------------------------------------------------------------
# order
# ---------------------------------------------------------------------------


def test_position_effect_when_order_varies_does_average_second_over_first():
    pairs = [
        _pair(1.0, math.exp(0.1)),
        _pair(math.exp(0.2), 1.0, b_first=True),
        _pair(1.0, math.exp(0.3)),
    ]

    effect = order.position_effect(pairs)

    half_width = 0.24841377117503302
    assert effect.mean == pytest.approx(0.2)
    assert (effect.low, effect.high) == pytest.approx((0.2 - half_width, 0.2 + half_width))


def test_one_run_floor_when_cells_differ_does_center_each_on_its_median_ratio():
    cells = [_ratios([0.0, 0.1, 0.2, 0.3, 0.4]), _ratios([1.0, 1.0])]

    floor = order.one_run_floor(cells)

    assert floor == pytest.approx(0.20936270478872432)


# ---------------------------------------------------------------------------
# estimate
# ---------------------------------------------------------------------------


def test_count_against_when_median_and_signed_rank_disagree_does_count_the_cell():
    cells = [_ratios([-1.0, -2.0, 0.5, 0.6, 0.7])]

    count = estimate.count_against(cells, window=0)

    assert (count.windows, count.against) == (1, 1)


def test_count_against_when_window_is_set_does_split_repetitions_dropping_the_rest():
    cells = [_ratios([-1.0, -2.0, 0.5, 0.6, 0.7, 0.1, 0.2, 0.3, 0.4])]

    count = estimate.count_against(cells, window=4)

    assert (count.windows, count.against) == (2, 0)
