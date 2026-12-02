import json
import math
from pathlib import Path

import pytest

import estimate
import noise
import order
import pairing
from reports import Pair, Process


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


def _report_file(path: Path, bodies: dict[str, tuple[list[float], list[float]]]) -> Path:
    """A report of one A/A contest per body on Node: a's then b's process medians, one per repetition."""

    def contender(body: str, contender: str, medians: list[float]) -> dict[str, object]:
        return {
            "name": body,
            "contender": contender,
            "params": {},
            "runtime": {"name": "node", "version": "26.0.0"},
            "measurements": [
                {"repetition": index + 1, "orderInRepetition": 1 if contender == "a" else 2,
                 "time": {"stats": {"median": median}}}
                for index, median in enumerate(medians)
            ],
        }

    results = [
        result
        for body, (a, b) in bodies.items()
        for result in (contender(body, "a", a), contender(body, "b", b))
    ]
    path.write_text(json.dumps({"schema": 1, "results": results, "contests": []}), encoding="utf8")
    return path


def test_main_when_bodies_differ_does_print_each_body_spread(tmp_path: Path, capsys):
    ratios = {"apple": [0.1, 0.3], "kiwi": [0.0, 0.4], "pear": [0.0, 0.1]}
    path = _report_file(
        tmp_path / "kiwi.json",
        {body: ([100.0] * len(xs), [100.0 * math.exp(x) for x in xs]) for body, xs in ratios.items()},
    )

    noise.main([str(path)])

    lines = capsys.readouterr().out.splitlines()
    assert [line.split() for line in lines if line.startswith("node ") and line.split()[1] in {"apple", "kiwi", "pear"}] == [
        ["node", "apple", "2", "14.1", "%"],
        ["node", "kiwi", "2", "28.3", "%"],
        ["node", "pear", "2", "7.1", "%"],
    ]


def test_main_when_contenders_differ_does_measure_slowest_against_its_own_contender(tmp_path: Path, capsys):
    # Against b's own median, 200, b's 260 reads ln 1.3; pooled with a's processes the center drops to about 141.
    path = _report_file(tmp_path / "kiwi.json", {"apple": ([100.0, 100.0, 100.0], [200.0, 200.0, 260.0])})

    noise.main([str(path)])

    out = capsys.readouterr().out
    slow_rows = out.split("Record 4: slow processes")[1].splitlines()[2]
    assert slow_rows.split()[:4] == ["node", "6", f"{100 * math.log(1.3):.2f}", "%"]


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
    cells = [[100.0 * math.exp(x) for x in (-0.2, -0.01, 0.0, 0.0, 0.01, 0.01, 0.2)]]

    shape = noise.slow_shape(cells)

    assert shape.share == pytest.approx(1 / 7)
    assert shape.excess == pytest.approx(0.2 / (1.4826 * 0.01))


def test_slow_shape_when_a_cell_has_no_spread_does_leave_it_out():
    cells = [[100.0 * math.exp(x) for x in (-0.2, -0.01, 0.0, 0.0, 0.01, 0.01, 0.2)], [5.0, 5.0, 5.0]]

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

    assert effect.mean == pytest.approx(0.2)
    assert (effect.low, effect.high) == pytest.approx((0.2 - 0.24841377117503302, 0.2 + 0.24841377117503302))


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


def test_count_against_when_median_and_signed_rank_agree_does_not_count_the_cell():
    cells = [_ratios([0.1, 0.2, 0.3])]

    count = estimate.count_against(cells, window=0)

    assert (count.windows, count.against) == (1, 0)


def test_count_against_when_window_is_set_does_split_repetitions_dropping_the_rest():
    cells = [_ratios([-1.0, -2.0, 0.5, 0.6, 0.7, 0.1, 0.2, 0.3, 0.4])]

    count = estimate.count_against(cells, window=4)

    assert (count.windows, count.against) == (2, 0)
