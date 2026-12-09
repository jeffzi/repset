import json
import math
from collections.abc import Callable
from pathlib import Path
from typing import TYPE_CHECKING

import estimate
import noise
import pairing
import pytest
from conftest import ContenderResult, NamedReportFile, ReportFile, find_rows, result_of
from reports import Pair, Process

if TYPE_CHECKING:
    from types import ModuleType

type BodiesReport = Callable[[dict[str, tuple[list[float], list[float]]]], Path]
type RuntimesReport = Callable[[dict[tuple[str, str], int]], Path]
type SampledReport = Callable[[dict[str, list[tuple[float, int]]]], Path]

# Scales a median absolute deviation to the standard deviation of a normal distribution.
ROBUST_SD_PER_MAD = 1.4826

# The clock step every process of a sampled report probed, in nanoseconds.
CLOCK_STEP_NS = 40.0

# Nine paired log ratios around 0 whose median absolute deviation is 0.01, with one far at 0.3.
FAR_CELL = [-0.02, -0.01, -0.01, 0.0, 0.0, 0.01, 0.01, 0.02, 0.3]

NOISE_TABLES = ["gaps", "spread", "size", "slowest", "slow-shape", "settled", "floor"]


def _pair(a: float, b: float, *, b_first: bool = False) -> Pair:
    """A repetition whose contender a read `a` and b read `b`, a running first unless `b_first`."""
    return Pair(Process(a, 2 if b_first else 1), Process(b, 1 if b_first else 2))


def _ratios(log_ratios: list[float]) -> list[Pair]:
    """One repetition per log ratio ln(b / a), a reading 1 and running first."""
    return [_pair(1.0, math.exp(x)) for x in log_ratios]


def _bodies_of_ratios(ratios: dict[str, list[float]]) -> dict[str, tuple[list[float], list[float]]]:
    """Per body, a's process medians, all 100, and b's, 100 x exp(log ratio) for each log ratio."""
    return {
        body: ([100.0] * len(xs), [100.0 * math.exp(x) for x in xs]) for body, xs in ratios.items()
    }


@pytest.fixture
def bodies_report(contender_result: ContenderResult, report_file: ReportFile) -> BodiesReport:
    """Writes a report of one A/A contest per body on Node: a's then b's process medians, one per repetition."""

    def write(bodies: dict[str, tuple[list[float], list[float]]]) -> Path:
        results = [
            contender_result(
                body, side, [(index + 1, order, median) for index, median in enumerate(medians)]
            )
            for body, (a, b) in bodies.items()
            for side, order, medians in (("a", 1, a), ("b", 2, b))
        ]
        return report_file(results)

    return write


@pytest.fixture
def sampled_report(named_report_file: NamedReportFile) -> SampledReport:
    """Writes a report of one A/A contest per body on Node from a's (median, calls per sample) per repetition.

    Contender b settles the same counts, reading a's median times exp(0.002 x (repetition index mod 3)).
    """

    def measurement(index: int, order: int, median: float, calls: int) -> dict[str, object]:
        sampling = {"timerResolutionNs": CLOCK_STEP_NS, "callsPerSample": calls}
        return {
            "repetition": index + 1,
            "orderInRepetition": order,
            "time": {"stats": {"median": median}, "sampling": sampling},
        }

    def write(bodies: dict[str, list[tuple[float, int]]]) -> Path:
        results = [
            result_of(
                body,
                [
                    measurement(index, order, median * math.exp(shift * (index % 3)), calls)
                    for index, (median, calls) in enumerate(readings)
                ],
                contender=side,
            )
            for body, readings in bodies.items()
            for side, order, shift in (("a", 1, 0.0), ("b", 2, 0.002))
        ]
        return named_report_file("sampled.json", results)

    return write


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


def test_main_when_bodies_differ_does_print_each_body_spread(
    bodies_report: BodiesReport, capsys: pytest.CaptureFixture[str]
):
    ratios = {"apple": [0.1, 0.3], "kiwi": [0.0, 0.4], "pear": [0.0, 0.1]}
    path = bodies_report(_bodies_of_ratios(ratios))

    noise.main([str(path), "--table", "spread"])

    rows = [
        line.split() for line in capsys.readouterr().out.splitlines() if line.startswith("node ")
    ]
    assert [row[:4] for row in rows] == [
        ["node", "apple", "2", "14.1"],
        ["node", "kiwi", "2", "28.3"],
        ["node", "pear", "2", "7.1"],
    ]


def test_main_when_bodies_differ_does_name_the_body_of_smallest_spread_quietest(
    bodies_report: BodiesReport, capsys: pytest.CaptureFixture[str]
):
    ratios = {"apple": [0.1, 0.3], "kiwi": [0.0, 0.4], "pear": [0.0, 0.1]}
    path = bodies_report(_bodies_of_ratios(ratios))

    noise.main([str(path), "--table", "gaps"])

    [row] = find_rows(capsys.readouterr().out, "node")
    assert row[3].split()[0] == "pear"


@pytest.mark.parametrize(
    ("pear", "expected"),
    [
        pytest.param([0.0, 0.1], "4x", id="finite"),
        pytest.param([0.0, 0.0], "∞", id="quietest-has-no-spread"),
    ],
)
def test_main_when_gaps_table_prints_does_show_noisiest_over_quietest_ratio(
    pear: list[float],
    expected: str,
    bodies_report: BodiesReport,
    capsys: pytest.CaptureFixture[str],
):
    ratios = {"apple": [0.1, 0.3], "kiwi": [0.0, 0.4], "pear": pear}
    path = bodies_report(_bodies_of_ratios(ratios))

    noise.main([str(path), "--table", "gaps"])

    [row] = find_rows(capsys.readouterr().out, "node")
    assert row[5] == expected


def test_main_when_a_body_ran_one_repetition_does_leave_it_out_of_the_count(
    bodies_report: BodiesReport, capsys: pytest.CaptureFixture[str]
):
    fruits = ["apple", "date", "fig", "kiwi", "lime", "pear", "plum"]
    bodies = {
        body: ([100.0 * (k + 1)] * 2, [100.0 * (k + 1), 100.0 * (k + 1) * math.exp(0.01 * (k + 1))])
        for k, body in enumerate(fruits)
    }
    path = bodies_report({**bodies, "mango": ([800.0], [800.0])})

    noise.main([str(path), "--table", "size"])

    [row] = find_rows(capsys.readouterr().out, "node")
    assert (row[1], row[3]) == ("7", "0.786")


def test_critical_correlation_when_bodies_are_too_many_to_count_exactly_does_return_nan():
    critical = noise.critical_correlation(noise.MAX_EXACT_BODIES + 1)

    assert math.isnan(critical)


def test_main_when_contenders_differ_does_measure_slowest_against_its_own_contender(
    bodies_report: BodiesReport, capsys: pytest.CaptureFixture[str]
):
    # Against b's own median, 200, b's slowest reads ln 1.4158; pooled with a's processes the center drops to about 141.
    path = bodies_report(
        {"apple": ([100.0, 100.0, 100.0], [200.0, 200.0, 200.0 * math.exp(0.3477)])}
    )

    noise.main([str(path), "--table", "slowest"])

    [row] = find_rows(capsys.readouterr().out, "node")
    assert row == ["node", "6", "34.77 %", "42 %"]


def test_spread_ratio_when_bodies_differ_does_divide_largest_by_smallest():
    spreads = {"apple": 0.01, "kiwi": 0.3, "pear": 0.05}

    ratio = noise.spread_ratio(spreads)

    assert ratio == pytest.approx(30.0)


def test_spread_ratio_when_smallest_spread_is_float_error_does_return_infinity():
    spreads = {"apple": 1e-15, "kiwi": 0.3}

    ratio = noise.spread_ratio(spreads)

    assert ratio == math.inf


def test_spread_ratio_when_smallest_spread_is_no_spread_does_return_finite_ratio():
    spreads = {"apple": noise.NO_SPREAD, "kiwi": 0.3}

    ratio = noise.spread_ratio(spreads)

    assert ratio == pytest.approx(0.3 / noise.NO_SPREAD)


def test_size_order_when_larger_bodies_are_quieter_does_return_negative_one():
    bodies = {
        "apple": [_pair(1000.0, 1000.0), _pair(1000.0, 1100.0)],
        "kiwi": [_pair(100.0, 100.0), _pair(100.0, 130.0)],
        "pear": [_pair(10.0, 10.0), _pair(10.0, 20.0)],
    }

    rho = noise.size_order(bodies)

    assert rho == pytest.approx(-1.0)


def test_size_order_when_every_body_is_the_same_size_does_return_nan():
    bodies = {
        "apple": [_pair(100.0, 100.0), _pair(100.0, 110.0)],
        "kiwi": [_pair(100.0, 100.0), _pair(100.0, 130.0)],
        "pear": [_pair(100.0, 100.0), _pair(100.0, 150.0)],
    }

    rho = noise.size_order(bodies)

    assert math.isnan(rho)


def test_slowest_when_cells_differ_does_return_largest_log_excess_over_cell_median():
    cells = [[100.0, 100.0, 100.0, 130.0], [10.0, 10.0, 12.0]]

    slowest = noise.slowest(cells)

    assert slowest == pytest.approx(math.log(1.3))


def test_slow_shape_when_one_repetition_is_far_does_measure_it_in_robust_deviations_from_the_median():
    robust_sd = ROBUST_SD_PER_MAD * 0.01

    shape = noise.slow_shape(FAR_CELL)

    assert shape is not None
    assert tuple(shape) == pytest.approx((robust_sd, 1 / 9, 0.3 / robust_sd))


def test_slow_shape_when_threshold_is_lowered_does_count_the_repetitions_beyond_it():
    shape = noise.slow_shape(FAR_CELL, 1.0)

    assert shape is not None
    assert shape.share == pytest.approx(3 / 9)


def test_slow_shape_when_a_repetition_sits_at_the_threshold_does_not_count_it_far():
    # The median is 0 and the median absolute deviation 1, so 1.4826 sits at one robust deviation.
    log_ratios = [-1.0, -1.0, 0.0, 1.0, ROBUST_SD_PER_MAD]

    shape = noise.slow_shape(log_ratios, threshold=1.0)

    assert shape is not None
    assert shape.share == 0


def test_one_process_when_far_share_is_under_half_does_convert_share_and_distance():
    shape = noise.SlowShape(sd=0.01, share=0.18, distance=4.0)

    converted = noise.one_process(shape)

    assert converted == pytest.approx((0.1, 4.0 * math.sqrt(2)))


def test_one_process_when_far_share_is_one_half_does_convert_it():
    shape = noise.SlowShape(sd=0.01, share=0.5, distance=1.0)

    converted = noise.one_process(shape)

    assert converted == pytest.approx((0.5, math.sqrt(2)))


def test_one_process_when_far_share_is_above_half_does_return_none():
    shape = noise.SlowShape(sd=0.01, share=0.6, distance=1.0)

    converted = noise.one_process(shape)

    assert converted is None


def test_main_when_a_cell_has_no_robust_spread_does_print_its_slow_shape_as_na(
    bodies_report: BodiesReport, capsys: pytest.CaptureFixture[str]
):
    path = bodies_report({"apple": ([100.0] * 3, [100.0] * 3)})

    code = noise.main([str(path), "--table", "slow-shape"])

    [row] = find_rows(capsys.readouterr().out, "node")
    assert code == 0
    assert row[3:] == ["n/a"] * 5


def test_main_when_a_cell_is_far_more_often_than_not_does_print_its_one_process_shape_as_na(
    bodies_report: BodiesReport, capsys: pytest.CaptureFixture[str]
):
    # At half a robust deviation, seven of FAR_CELL's nine log ratios are far.
    path = bodies_report(_bodies_of_ratios({"apple": FAR_CELL}))

    code = noise.main([str(path), "--table", "slow-shape", "--slow-threshold", "0.5"])

    [row] = find_rows(capsys.readouterr().out, "node")
    assert code == 0
    assert (row[4], row[-2:]) == ("77.8 %", ["n/a", "n/a"])


def test_main_when_counts_settle_does_print_each_count_enough_processes_settled(
    sampled_report: SampledReport, capsys: pytest.CaptureFixture[str]
):
    # Counts 100 and 120 span 25 and 24 clock steps, so their 25 % gap is not compared; count 200 spans
    # 45, so its gaps to them, 11.1 % and 12.5 %, are. Four processes at count 300 are too few to print.
    readings = [(10.0, 100)] * 5 + [(8.0, 120)] * 5 + [(9.0, 200)] * 5 + [(10.0, 300)] * 4
    path = sampled_report({"apple": readings})

    noise.main([str(path), "--table", "settled"])

    rows = [row for row in find_rows(capsys.readouterr().out, "node") if row[2] == "a"]
    assert [row[3:] for row in rows] == [
        ["100", "5", "10", "25", "12.5 %"],
        ["120", "5", "8", "24", "12.5 %"],
        ["200", "5", "9", "45", "12.5 %"],
    ]


def test_main_when_settled_counts_span_a_quarter_apart_does_compare_them(
    sampled_report: SampledReport, capsys: pytest.CaptureFixture[str]
):
    # Count 100 at 10 ns spans 25 clock steps, count 250 at 5 ns 31.25: exactly 1.25 times as many.
    readings = [(10.0, 100)] * 5 + [(5.0, 250)] * 5
    path = sampled_report({"apple": readings})

    noise.main([str(path), "--table", "settled"])

    rows = [row for row in find_rows(capsys.readouterr().out, "node") if row[2] == "a"]
    assert [row[-1] for row in rows] == ["100.0 %", "100.0 %"]


@pytest.mark.parametrize(
    ("field", "value"),
    [
        pytest.param("timerResolutionNs", 0, id="resolution-zero"),
        pytest.param("callsPerSample", "100", id="calls-not-a-number"),
    ],
)
def test_main_when_a_sampling_field_is_invalid_does_exit_2_naming_the_file(
    sampled_report: SampledReport, capsys: pytest.CaptureFixture[str], field: str, value: object
):
    path = sampled_report({"apple": [(10.0, 100)] * 5})
    document = json.loads(path.read_text(encoding="utf8"))
    document["results"][0]["measurements"][0]["time"]["sampling"][field] = value
    path.write_text(json.dumps(document), encoding="utf8")

    code = noise.main([str(path), "--table", "settled"])

    assert code == 2
    assert str(path) in capsys.readouterr().err


def test_main_when_settled_counts_span_alike_does_print_no_gap(
    sampled_report: SampledReport, capsys: pytest.CaptureFixture[str]
):
    readings = [(10.0, 100)] * 5 + [(9.5, 110)] * 5
    path = sampled_report({"apple": readings})

    noise.main([str(path), "--table", "settled"])

    rows = [row for row in find_rows(capsys.readouterr().out, "node") if row[2] == "a"]
    assert [row[-1] for row in rows] == ["-", "-"]


def test_one_run_floor_when_cells_differ_does_center_each_on_its_median_ratio():
    cells = [_ratios([0.0, 0.0, 0.0, 0.3]), _ratios([1.0, 1.0])]

    floor = noise.one_run_floor(cells)

    assert floor == pytest.approx(0.75 * (math.exp(0.3) - 1))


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
                    [
                        (index + 1, order, 100.0 * math.exp(0.1 * index * (order - 1)))
                        for index in range(count)
                    ],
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

    rows = [
        line.split()[:2]
        for line in capsys.readouterr().out.splitlines()
        if line.startswith(("node ", "bun "))
    ]
    assert code == 0
    assert sorted(set(map(tuple, rows))) == [("bun", "apple"), ("node", "apple")]


@pytest.fixture
def runs_reports(
    contender_result: ContenderResult, named_report_file: NamedReportFile
) -> Callable[[list[list[Pair]]], list[str]]:
    """Writes one report per run of body apple on Node, from that run's pairs, and returns their paths."""

    def write(runs: list[list[Pair]]) -> list[str]:
        paths = []
        for number, pairs in enumerate(runs, start=1):
            a = contender_result(
                "apple", "a", [(index + 1, 1, pair.a.median) for index, pair in enumerate(pairs)]
            )
            b = contender_result(
                "apple", "b", [(index + 1, 2, pair.b.median) for index, pair in enumerate(pairs)]
            )
            paths.append(str(named_report_file(f"report-{number}.json", [a, b])))
        return paths

    return write


def test_main_when_two_reports_ran_a_body_does_print_a_row_per_report_and_the_pooled_row(
    runs_reports: Callable[[list[list[Pair]]], list[str]], capsys: pytest.CaptureFixture[str]
):
    runs = [
        [
            _pair(math.exp(0.0), math.exp(1.0)),
            _pair(math.exp(1.0), math.exp(1.0)),
            _pair(math.exp(2.0), math.exp(3.0)),
        ],
        [
            _pair(math.exp(0.0), math.exp(0.5)),
            _pair(math.exp(1.0), math.exp(0.5)),
            _pair(math.exp(2.0), math.exp(2.2)),
        ],
    ]
    paths = runs_reports(runs)

    pairing.main(paths)

    rows = find_rows(capsys.readouterr().out, "node")
    ratios = [pairing.variance_ratio(pairs) for pairs in (runs[0], runs[1], runs[0] + runs[1])]
    assert [row[:5] for row in rows] == [
        ["node", "apple", "1", "3", f"{ratios[0]:.2f}"],
        ["node", "apple", "2", "3", f"{ratios[1]:.2f}"],
        ["node", "apple", "all", "6", f"{ratios[2]:.2f}"],
    ]


def test_main_when_a_report_ran_a_body_once_does_print_no_row_for_that_report(
    runs_reports: Callable[[list[list[Pair]]], list[str]], capsys: pytest.CaptureFixture[str]
):
    runs = [
        [
            _pair(math.exp(0.0), math.exp(1.0)),
            _pair(math.exp(1.0), math.exp(1.0)),
            _pair(math.exp(2.0), math.exp(3.0)),
        ],
        [_pair(math.exp(0.0), math.exp(0.5))],
    ]
    paths = runs_reports(runs)

    code = pairing.main(paths)

    rows = find_rows(capsys.readouterr().out, "node")
    assert code == 0
    assert [row[2] for row in rows] == ["1", "all"]


# ---------------------------------------------------------------------------
# estimate
# ---------------------------------------------------------------------------


def test_signed_rank_statistic_when_a_ratio_is_zero_does_rank_only_the_nonzero_ratios():
    log_ratios = [0.0, 0.3, -0.1, 0.2]

    statistic = estimate.signed_rank_statistic(log_ratios)

    assert statistic == pytest.approx(4.0)


@pytest.mark.parametrize(
    ("log_ratios", "expected"),
    [
        pytest.param([-1.0, -2.0, 0.5, 0.6, 0.7], (1, 1, 0, 0), id="against-test-fails"),
        pytest.param([0.1 * k for k in range(1, 8)], (1, 0, 1, 0), id="agrees-test-passes"),
        pytest.param(
            [-0.001 * k for k in range(1, 27)] + [0.1 + 0.01 * k for k in range(1, 25)],
            (1, 1, 1, 1),
            id="against-test-passes",
        ),
    ],
)
def test_count_against_when_window_is_whole_does_count_disagreement_over_all_and_passing_windows(
    log_ratios: list[float], expected: tuple[int, int, int, int]
):
    cells = [_ratios(log_ratios)]

    count = estimate.count_against(cells, window=0)

    assert (count.windows, count.against, count.passing, count.passing_against) == expected


def test_count_against_when_window_is_set_does_split_repetitions_dropping_the_rest():
    cells = [_ratios([-1.0, -2.0, 0.5, 0.6, 0.7, 0.1, 0.2, 0.3, 0.4])]

    count = estimate.count_against(cells, window=4)

    assert (count.windows, count.against) == (2, 0)


def test_main_when_one_window_of_two_disagrees_does_print_the_disagreements_beside_the_windows(
    bodies_report: BodiesReport, capsys: pytest.CaptureFixture[str]
):
    ratios = {"apple": [-1.0, -2.0, 0.5, 0.6, 0.7], "kiwi": [0.1, 0.2, 0.3]}
    path = bodies_report(_bodies_of_ratios(ratios))

    estimate.main([str(path), "--window", "0"])

    [row] = find_rows(capsys.readouterr().out, "node")
    assert row[:3] == ["node", "2", "1"]


def test_main_when_two_runtimes_ran_does_sum_their_counts_in_the_all_row(
    contender_result: ContenderResult, report_file: ReportFile, capsys: pytest.CaptureFixture[str]
):
    # Node: apple disagrees and fails, kiwi agrees and passes. Bun: apple agrees and passes.
    cells = {
        ("node", "apple"): [-1.0, -2.0, 0.5, 0.6, 0.7],
        ("node", "kiwi"): [0.1 * k for k in range(1, 8)],
        ("bun", "apple"): [0.1 * k for k in range(1, 8)],
    }
    results = [
        {
            **contender_result(
                body, side, [(index + 1, order, median) for index, median in enumerate(medians)]
            ),
            "runtime": {"name": runtime, "version": "1.0.0"},
        }
        for (runtime, body), log_ratios in cells.items()
        for side, order, medians in (
            ("a", 1, [100.0] * len(log_ratios)),
            ("b", 2, [100.0 * math.exp(x) for x in log_ratios]),
        )
    ]
    path = report_file(results)

    estimate.main([str(path), "--window", "0"])

    [row] = find_rows(capsys.readouterr().out, "all")
    assert row == ["all", "3", "1", "2", "0"]


# ---------------------------------------------------------------------------
# tables
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("script", "name"),
    [
        *(pytest.param(noise, name, id=f"noise-{name}") for name in NOISE_TABLES),
        pytest.param(pairing, "variance", id="pairing-variance"),
        pytest.param(estimate, "disagreement", id="estimate-disagreement"),
    ],
)
def test_main_when_a_table_is_named_does_print_it_within_100_characters(
    sampled_report: SampledReport, capsys: pytest.CaptureFixture[str], script: ModuleType, name: str
):
    bodies = ["aa-setup-per-call", "aa-allocating", "aa-inlined"]
    path = sampled_report(
        {
            body: [
                (100.0 * (k + 1) * math.exp(0.3 if index == 6 else 0.01 * index), 100)
                for index in range(7)
            ]
            for k, body in enumerate(bodies)
        }
    )

    code = script.main([str(path), "--table", name])

    lines = capsys.readouterr().out.strip("\n").splitlines()
    assert code == 0
    assert max(len(line) for line in lines) <= 100
