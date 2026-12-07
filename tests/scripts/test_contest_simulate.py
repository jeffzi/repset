import contextlib
import io
import json
import math
import re
import statistics
from pathlib import Path

import numpy as np
import pytest
import scipy.stats

import simulate
from conftest import ContenderResult, ReportFile
from simulate import Claim, Floats, Noise


# ---------------------------------------------------------------------------
# noise model
# ---------------------------------------------------------------------------

@pytest.fixture
def contaminated() -> Noise:
    """The contaminated model at a 3 % normal spread, 5 % of processes 5 SDs slow."""
    return Noise(normal_spread=0.03, slow_share=0.05, slow_shift=5.0)


def test_process_sd_when_contaminated_does_keep_the_normal_part_at_the_normal_spread(contaminated: Noise):
    sd = contaminated.process_sd

    # The normal parts of a ratio's two processes add their variances: sqrt(2)·sd is the spread.
    assert sd == pytest.approx(0.03 / math.sqrt(2), rel=1e-12)


def test_draw_when_contaminated_does_add_slow_processes_on_top_of_the_normal_spread(contaminated: Noise):
    rng = np.random.default_rng(7)

    log_ratios = contaminated.draw(rng, 200_000) - contaminated.draw(rng, 200_000)

    # A process is sd·(z + k·B(p)), of variance sd²(1 + k²·p(1 − p)); a ratio of two has twice that.
    assert np.std(log_ratios) == pytest.approx(0.03 * math.sqrt(1 + 25 * 0.05 * 0.95), rel=0.02)


def test_draw_when_contaminated_does_make_the_slow_share_of_processes_slow():
    noise = Noise(normal_spread=0.03, slow_share=0.1, slow_shift=50.0)

    draws = noise.draw(np.random.default_rng(7), 200_000)

    # A 50 SD shift leaves no overlap: the midpoint of the range splits slow processes from the rest.
    midpoint = (draws.min() + draws.max()) / 2
    assert np.mean(draws > midpoint) == pytest.approx(0.1, abs=0.003)


def test_draw_log_ratios_when_b_is_slower_does_draw_positive_log_ratios():
    noise = Noise(normal_spread=0.001)

    log_ratios = simulate.draw_log_ratios(np.random.default_rng(7), noise, gap=0.1, size=1000)

    assert bool(np.all(log_ratios > 0))


# ---------------------------------------------------------------------------
# tests of one pair
# ---------------------------------------------------------------------------


def test_sign_p_when_ratios_hold_a_zero_does_drop_it():
    log_ratios = np.array([0.1, 0.2, 0.3, 0.4, 0.5, 0.6, -0.7, 0.0])

    p = simulate.sign_p(log_ratios)

    # Without the zero, 6 of 7 ratios are positive: 2 * (C(7, 6) + C(7, 7)) / 2**7.
    assert p == pytest.approx(16 / 128)


def test_signed_rank_p_when_rank_10_of_100_dissents_does_count_partitions_into_distinct_ranks():
    log_ratios = 0.01 * np.arange(1, 101)
    log_ratios[9] *= -1

    p = simulate.signed_rank_p(log_ratios)

    # The negative ranks sum to at most 10 in 43 patterns, the partitions of 0 to 10 into distinct parts.
    assert p == 2 * 43 / 2**100


SIGNED_RANK_CASES = json.loads(
    (Path(__file__).parents[1] / "fixtures" / "signed-rank.json").read_text(encoding="utf8")
)["cases"]


@pytest.mark.parametrize("case", [pytest.param(case, id=case["name"]) for case in SIGNED_RANK_CASES])
def test_signed_rank_p_when_given_a_fixture_case_does_return_the_judge_p(case: dict[str, object]):
    log_ratios = np.array(case["differences"])

    p = simulate.signed_rank_p(log_ratios)

    assert p == case["p"]


def test_signed_rank_p_when_the_signed_ranks_balance_does_cap_p_at_1():
    log_ratios = np.array([0.01, 0.02, -0.03])

    p = simulate.signed_rank_p(log_ratios)

    # Each tail holds 5 of the 8 sign patterns, so doubling the smaller one gives 1.25.
    assert p == 1


# ---------------------------------------------------------------------------
# one-run floor
# ---------------------------------------------------------------------------


@pytest.fixture
def straddling_ratios() -> Floats:
    """Log ratios, three of them beyond a floor of 0.1 and one of those the wrong way."""
    return np.log([1.2, 0.85, 1.05, 1 / 1.05, 1.3])


def test_floor_calls_when_ratios_straddle_the_floor_does_count_calls(straddling_ratios: Floats):
    calls = simulate.floor_calls(straddling_ratios, floor=0.1)

    assert calls.called == 3


def test_floor_calls_when_ratios_straddle_the_floor_does_count_wrong_way_calls(straddling_ratios: Floats):
    calls = simulate.floor_calls(straddling_ratios, floor=0.1)

    assert calls.wrong_way == 1


def test_floor_calls_when_a_ratio_is_past_the_floor_by_less_than_its_log_gap_does_call_it():
    # ln(1.104) = 0.0989 lies between ln(1.1) = 0.0953 and the floor's own 0.1.
    log_ratios = np.log([1.104])

    calls = simulate.floor_calls(log_ratios, floor=0.1)

    assert calls.called == 1


# ---------------------------------------------------------------------------
# contests of several contenders
# ---------------------------------------------------------------------------


def test_holm_rejects_when_a_p_sits_at_its_threshold_does_reject_it():
    # 0.025 is exactly 0.05 / 2 and 0.05 exactly 0.05 / 1, in floating point too.
    p_values = [0.025, 0.05]

    rejects = simulate.holm_rejects(p_values)

    assert rejects == [True, True]


def test_holm_rejects_when_a_step_fails_does_stop_there():
    p_values = [0.04, 0.01, 0.03]

    rejects = simulate.holm_rejects(p_values, alpha=0.05)

    assert rejects == [False, True, False]


def test_holm_rejects_when_a_later_step_holds_does_hold_it_to_alpha_over_the_hypotheses_left():
    # 0.01 < 0.05 / 3, then 0.02 < 0.05 / 2 though not 0.05 / 3, then 0.5 > 0.05.
    p_values = [0.02, 0.5, 0.01]

    rejects = simulate.holm_rejects(p_values, alpha=0.05)

    assert rejects == [True, False, True]


@pytest.mark.parametrize(
    ("claims", "expected"),
    [
        pytest.param({(0, 2)}, False, id="faster-claimed-faster"),
        pytest.param({(2, 0)}, True, id="slower-claimed-faster"),
        pytest.param({(0, 2), (0, 1)}, True, id="equal-claimed-faster"),
    ],
)
def test_false_claim_when_a_contender_is_claimed_faster_does_say_whether_it_is_not_truly_faster(
    claims: set[Claim], expected: bool
):
    gaps = [0.0, 0.0, 0.1]

    claimed_falsely = simulate.false_claim(claims, gaps)

    assert claimed_falsely is expected


def test_found_share_when_some_pairs_truly_differ_does_count_the_claimed_share():
    gaps = [0.0, 0.1, 0.2]

    share = simulate.found_share({(0, 1), (2, 0)}, gaps)

    assert share == pytest.approx(1 / 3)


def test_found_share_when_a_tested_pair_is_listed_slower_first_does_count_it():
    gaps = [0.0, 0.05]

    share = simulate.found_share({(0, 1)}, gaps, tested=[(1, 0)])

    assert share == 1.0


def test_found_share_when_no_pair_truly_differs_does_return_nan():
    share = simulate.found_share({(0, 1)}, [0.0, 0.0])

    assert math.isnan(share)


@pytest.fixture
def readings() -> Floats:
    """Log readings over 8 repetitions: contender 1 is fastest, then 2, then 0, every pair the same way in all of them."""
    repetitions = 8
    steps = np.arange(repetitions)
    return np.column_stack([2 + 0.01 * steps, np.zeros(repetitions), 1 + 0.02 * steps])


@pytest.fixture
def neighbors_dissent_once() -> Floats:
    """Log readings over 8 repetitions: contender 1 fastest, then 2, then 0, each neighboring pair dissenting once."""
    fast_to_middle = 0.01 * np.array([1, 2, -3, 4, 5, 6, 7, 8])
    middle_to_slow = 0.01 * np.array([1, 2, 4, 5, 6, -3, 7, 8])
    return np.column_stack([fast_to_middle + middle_to_slow, np.zeros(8), fast_to_middle])


def test_contest_claims_when_index_order_differs_from_speed_does_claim_by_direction(neighbors_dissent_once: Floats):
    # Pair (0, 1) agrees in all 8 repetitions, p = 2 / 256; pairs (0, 2) and (1, 2) each dissent
    # once at rank 3, p = 10 / 256, which the uncorrected test rejects and Holm does not.
    claims = simulate.contest_claims(neighbors_dissent_once)

    assert {name: claims[name] for name in ("none", "Holm, every pair")} == {
        "none": {(1, 0), (2, 0), (1, 2)},
        "Holm, every pair": {(1, 0)},
    }


def test_contest_claims_when_neighbors_pass_only_uncorrected_does_claim_none_under_holm_neighbors(
    neighbors_dissent_once: Floats,
):
    # Both neighboring pairs read p = 10 / 256 = 0.039, above 0.05 / 2.
    claims = simulate.contest_claims(neighbors_dissent_once)

    assert claims["Holm, neighbors"] == set()


def test_contest_claims_when_index_order_differs_from_speed_does_claim_sorted_neighbors(readings: Floats):
    claims = simulate.contest_claims(readings)

    assert claims["Holm, neighbors"] == {(1, 2), (2, 0)}


def test_hodges_lehmann_does_take_the_median_of_the_walsh_averages_each_value_with_itself_included():
    # Walsh averages 0, 0.5, 2.5, 1, 3 and 5; without each value with itself, 0.5, 2.5 and 3.
    log_ratios = np.array([0.0, 1.0, 5.0])

    estimate = simulate.hodges_lehmann(log_ratios)

    assert estimate == pytest.approx(1.75)


def test_table_stream_when_tables_differ_does_draw_from_different_streams():
    first, second = (simulate.table_stream(7, name).random(4) for name in ("4", "8"))

    assert not np.array_equal(first, second)


def test_staggered_gaps_does_step_each_contender_by_the_same_ratio_over_its_neighbor():
    gaps = simulate.staggered_gaps(4, 0.05)

    ratios = [(1 + slower) / (1 + faster) for faster, slower in zip(gaps, gaps[1:])]
    assert (gaps[0], ratios) == (0.0, pytest.approx([1.05] * 3))


def test_contest_claims_when_median_and_hodges_lehmann_disagree_does_claim_by_hodges_lehmann():
    # 16 of 30 log ratios are negative, so the median is; they hold ranks 1 to 16, so the negative
    # ranks sum to 136 and p = 0.047. Most Walsh averages are positive, and so is the estimate.
    log_ratios = np.concatenate([-0.01 * np.arange(1, 17), 0.01 * np.arange(17, 31)])
    readings = np.column_stack([log_ratios, np.zeros(30)])

    claims = simulate.contest_claims(readings)

    assert claims["none"] == {(1, 0)}


# ---------------------------------------------------------------------------
# main
# ---------------------------------------------------------------------------


def printed(argv: list[str]) -> str:
    """Run the command with `argv` and return what it printed."""
    buffer = io.StringIO()
    with contextlib.redirect_stdout(buffer):
        simulate.main(argv)
    return buffer.getvalue()


@pytest.fixture(scope="module")
def default_run() -> str:
    """The output of one run of every table at 40 simulations, shared by the tests that read it."""
    return printed(["--simulations", "40"])


def record_table(out: str, record: int) -> str:
    """Return the "Record N:" table from the blank-line-separated tables of a printed run."""
    return next(table for table in out.split("\n\n") if table.startswith(f"Record {record}:"))


def table_rows(out: str, record: int) -> list[dict[str, str]]:
    """Return the rows of a printed run's "Record N:" table, each keyed by its column headers."""
    _, header, *lines = record_table(out, record).splitlines()
    columns = re.split(r" {2,}", header.strip())
    return [dict(zip(columns, re.split(r" {2,}", line.strip()), strict=True)) for line in lines]


def test_main_when_records_share_a_cell_does_print_the_same_rates_for_it(default_run: str):
    shared = [
        [
            row
            for row in table_rows(default_run, record)
            if (row["repetitions"], row["gap"]) == ("7", "5 %")
        ]
        for record in (4, 8)
    ]
    assert shared[0] == shared[1]


def test_main_when_record_1_prints_does_show_rates_as_shares(default_run: str):
    rows = table_rows(default_run, 1)
    called = [float(row["called"].rstrip(" %")) for row in rows]
    assert max(called) <= 100


def test_main_when_a_cell_has_no_gap_does_print_na_wrong_way_rates(default_run: str):
    rows = table_rows(default_run, 1)
    no_gap_wrong_way = {row["wrong way"] for row in rows if row["gap"] == "0 %"}
    assert no_gap_wrong_way == {"n/a"}


def test_main_when_a_table_prints_a_model_does_print_its_total_spread_beside_it(default_run: str):
    rows = table_rows(default_run, 4)
    # Contamination multiplies the normal spread by sqrt(1 + 5² × 0.05 × 0.95) = 1.479.
    assert {(row["model"], row["normal spread"], row["total spread"]) for row in rows} == {
        ("normal", "3.0 %", "3.0 %"),
        ("contaminated", "3.0 %", "4.4 %"),
        ("normal", "6.0 %", "6.0 %"),
        ("contaminated", "6.0 %", "8.9 %"),
    }


def test_main_when_printing_every_table_does_keep_lines_within_100_characters(default_run: str):
    widest = max(len(line) for line in default_run.splitlines())
    assert widest <= 100


# ---------------------------------------------------------------------------
# main: record 5, the correction table
# ---------------------------------------------------------------------------


def correction_points(out: str) -> dict[str, list[dict[str, str]]]:
    """Return record 5's rows under the line of their grid point, each row keyed by its column headers."""
    _, header, *lines = record_table(out, 5).splitlines()
    columns = re.split(r" {2,}", header.strip())
    points: dict[str, list[dict[str, str]]] = {}
    point = ""
    for line in lines:
        cells = re.split(r" {2,}", line.strip())
        if len(cells) == 1:
            point = cells[0]
            points[point] = []
        else:
            points.setdefault(point, []).append(dict(zip(columns, cells, strict=True)))
    return points


def correction_rows(argv: list[str], capsys: pytest.CaptureFixture[str]) -> dict[tuple[str, str], dict[str, str]]:
    """Run record 5 alone at one grid point and key its rows by model and rule."""
    simulate.main(["--simulations", "40", "--contenders", "4", "--group-repetitions", "8", "--table", "5", *argv])
    (rows,) = correction_points(capsys.readouterr().out).values()
    return {(row["model"], row["rule"]): row for row in rows}


def percent(cell: str) -> float:
    """Return a printed share such as "96 %" as a number of percent."""
    return float(cell.rstrip(" %"))


def test_main_when_points_are_given_does_print_each_rule_under_both_models_per_point(
    capsys: pytest.CaptureFixture[str],
):
    simulate.main(
        ["--simulations", "40", "--table", "5", "--point", "0.03,0.05,5", "--point", "0.06,0.1,3"]
    )

    points = correction_points(capsys.readouterr().out)
    assert sorted(len(rows) for rows in points.values()) == [6, 6]


def test_main_when_a_point_is_given_does_print_each_models_total_spread_at_that_point(
    capsys: pytest.CaptureFixture[str],
):
    rows = correction_rows(["--point", "0.06,0.1,3"], capsys)

    # The point's slow processes multiply its normal part by sqrt(1 + 3² × 0.1 × 0.9) = 1.345.
    assert {(model, row["total spread"]) for (model, _), row in rows.items()} == {
        ("normal", "6.00 %"),
        ("contaminated", "8.07 %"),
    }


def test_main_when_no_point_is_given_does_print_the_default_grid(capsys: pytest.CaptureFixture[str]):
    grid = [
        argument
        for noise in simulate.DEFAULT_POINTS
        for argument in ("--point", f"{noise.normal_spread},{noise.slow_share},{noise.slow_shift}")
    ]
    simulate.main(["--simulations", "40", "--table", "5", *grid])
    explicit = record_table(capsys.readouterr().out, 5)

    simulate.main(["--simulations", "40", "--table", "5"])

    assert record_table(capsys.readouterr().out, 5) == explicit


def test_main_when_a_point_lacks_a_part_does_exit_2():
    with pytest.raises(SystemExit) as raised:
        simulate.main(["--simulations", "40", "--table", "5", "--point", "0.03,0.05"])

    assert raised.value.code == 2


def test_main_when_a_point_has_slow_processes_does_print_its_normal_part_alone_beside_it(
    capsys: pytest.CaptureFixture[str],
):
    # A 0.1 % normal part never hides a 1 % step; 30 % of processes 10 % slow often do.
    rows = correction_rows(["--point", "0.001,0.3,100"], capsys)

    found = {model: percent(rows[(model, "none")]["all 1 %"]) for model in ("normal", "contaminated")}
    assert found["normal"] == 100
    assert found["contaminated"] < 100


def test_main_when_every_contest_claims_an_order_does_print_a_false_rate_of_every_contest(
    capsys: pytest.CaptureFixture[str],
):
    # Seed 18's one contest of identical contenders draws readings the uncorrected tests order.
    rows = correction_rows(["--simulations", "1", "--seed", "18", "--point", "0.03,0.05,5"], capsys)

    assert [rows[(model, "none")]["false"] for model in ("contaminated", "normal")] == ["100.0 %"] * 2


def test_main_when_contenders_are_identical_does_print_the_share_of_contests_claiming_an_order(
    capsys: pytest.CaptureFixture[str],
):
    rows = correction_rows(["--point", "0.03,0.05,5"], capsys)

    # Six uncorrected tests at 5 % claim some order in about a quarter of contests of identical
    # contenders.
    assert percent(rows[("normal", "none")]["false"]) > 0


def test_main_when_a_rule_tests_neighbors_only_does_print_its_found_share_over_both_pair_sets(
    capsys: pytest.CaptureFixture[str],
):
    # A 0.1 % normal part finds every pair at a 5 % step: 3 neighboring pairs of the 6 ordered pairs.
    rows = correction_rows(["--point", "0.001,0.05,5"], capsys)

    neighbors = rows[("normal", "Holm, neighbors")]
    assert (percent(neighbors["all 5 %"]), percent(neighbors["tested 5 %"])) == (50, 100)


def test_main_when_a_rule_tests_every_pair_does_print_the_same_found_share_over_both_pair_sets(
    capsys: pytest.CaptureFixture[str],
):
    rows = correction_rows(["--point", "0.03,0.3,10"], capsys)

    every_pair = rows[("contaminated", "Holm, every pair")]
    assert every_pair["all 5 %"] == every_pair["tested 5 %"]


@pytest.mark.parametrize(
    "selection",
    [
        pytest.param(["--table", "8"], id="alone"),
        pytest.param(["--table", "1", "--table", "4", "--table", "8"], id="another-left-out"),
    ],
)
def test_main_when_tables_are_selected_does_print_a_table_as_among_all_tables(
    selection: list[str], default_run: str
):
    among_all = record_table(default_run, 8)

    out = printed(["--simulations", "40", *selection])

    assert record_table(out, 8) == among_all


def test_main_when_a_table_is_selected_does_print_no_other_table(
    contender_result: ContenderResult, report_file: ReportFile, capsys: pytest.CaptureFixture[str]
):
    path = str(report_file(aa_results(contender_result, "apple", SPLIT)))

    simulate.main(["--simulations", "40", "--table", "8", path])

    titles = [block.partition("\n")[0] for block in capsys.readouterr().out.strip().split("\n\n")]
    assert [title.startswith("Record 8:") for title in titles] == [True]


# ---------------------------------------------------------------------------
# main: the table resampled from A/A reports
# ---------------------------------------------------------------------------

SUMMARY = re.compile(
    r"gap (?P<gap>\d+) %: mean (?P<mean>-?[\d.]+) % ± (?P<se>[\d.]+) %, "
    r"(?P<level>[\d.]+) % interval (?P<low>-?[\d.]+) % to (?P<high>-?[\d.]+) %"
)
FOUND = ("rank 6", "rank 7", "sign 7")
CONTESTS = 2000

# Two slower and two faster repetitions, every faster one closer to 1 than any slower one, even
# after a 5 % gap: a contest is found at 7 when at most one ratio dissents, at 6 when none does.
SPLIT = [0.5, 0.52, -0.4, -0.42]


def aa_results(contender_result: ContenderResult, body: str, log_ratios: list[float]) -> list[dict[str, object]]:
    """Return the results of an A/A body whose repetitions read `log_ratios` as ln(b / a)."""
    repetitions = range(1, len(log_ratios) + 1)
    return [
        contender_result(body, "a", [(repetition, 1, 1.0) for repetition in repetitions]),
        contender_result(body, "b", [(repetition, 2, math.exp(ratio)) for repetition, ratio in zip(repetitions, log_ratios)]),
    ]


def resampled_lines(out: str) -> list[str]:
    """Return the lines of a printed run's resampled table, title and header first."""
    return next(block for block in out.split("\n\n") if "resampled" in block.partition("\n")[0]).splitlines()


def resampled_rows(out: str) -> list[dict[str, str]]:
    """Return the rows of a printed run's resampled table, each keyed by its column headers."""
    _, header, *lines = resampled_lines(out)
    columns = re.split(r" {2,}", header.strip())
    return [
        dict(zip(columns, re.split(r" {2,}", line.strip()), strict=True))
        for line in lines
        if not line.startswith("gap ")
    ]


def summaries(out: str) -> dict[str, re.Match[str]]:
    """Return the summary lines under a printed run's resampled table, keyed by gap in percent."""
    matches = [SUMMARY.fullmatch(line.strip()) for line in resampled_lines(out)[2:]]
    return {match["gap"]: match for match in matches if match}


def estimate(cell: str) -> tuple[float, float]:
    """Return a printed "share ± standard error" cell as two numbers of percent."""
    value, se = (float(number) for number in re.findall(r"-?\d+(?:\.\d+)?", cell))
    return value, se


# The 2000 contests per cell take seconds, so reports with the same text share one run: the output
# depends on their text and the seed alone.
RESAMPLED_RUNS: dict[tuple[str, ...], str] = {}


def resample(paths: list[Path]) -> str:
    """Print the resampled table alone from the reports at `paths` and return the output."""
    texts = tuple(path.read_text(encoding="utf8") for path in paths)
    if texts not in RESAMPLED_RUNS:
        RESAMPLED_RUNS[texts] = printed(["--table", "resampled", *map(str, paths)])
    return RESAMPLED_RUNS[texts]


@pytest.fixture
def three_cells(contender_result: ContenderResult, report_file: ReportFile) -> Path:
    """A report of three bodies that find fewer slowdowns at 6 than at 7 by about 0, 5 and 27 %."""
    return report_file(
        [
            *aa_results(contender_result, "apple", [0.0, 0.0, 0.0, 0.0]),
            *aa_results(contender_result, "cherry", SPLIT),
            *aa_results(contender_result, "lemon", [0.5, 0.52, 0.54, -0.4]),
        ]
    )


def test_main_when_reports_are_passed_does_print_a_resampled_row_per_gap_of_each_cell(
    contender_result: ContenderResult, report_file: ReportFile, tmp_path: Path
):
    first = report_file(
        [*aa_results(contender_result, "apple", SPLIT), *aa_results(contender_result, "cherry", SPLIT)]
    ).rename(tmp_path / "first.json")
    second = report_file(aa_results(contender_result, "apple", SPLIT))

    out = resample([first, second])

    assert sorted((row["body"], row["runtime"], row["gap"]) for row in resampled_rows(out)) == [
        ("apple", "node", "1 %"),
        ("apple", "node", "5 %"),
        ("cherry", "node", "1 %"),
        ("cherry", "node", "5 %"),
    ]


def test_main_when_b_reads_faster_does_find_no_slowdown(
    contender_result: ContenderResult, report_file: ReportFile
):
    path = report_file(aa_results(contender_result, "apple", [-math.log(2)] * 4))

    out = resample([path])

    assert {estimate(row[column])[0] for row in resampled_rows(out) for column in FOUND} == {0.0}


def test_main_when_ratios_sit_just_under_the_gap_does_add_the_gap_on_the_log_scale(
    contender_result: ContenderResult, report_file: ReportFile
):
    # ln(1.01) is 0.00995: added to each ratio of -0.009975 it leaves them negative, where 0.01 would
    # not.
    path = report_file(aa_results(contender_result, "apple", [-0.009975] * 4))

    out = resample([path])

    found = {row["gap"]: {estimate(row[column])[0] for column in FOUND} for row in resampled_rows(out)}
    assert found == {"1 %": {0.0}, "5 %": {100.0}}


def test_main_when_ratios_read_equal_does_find_the_added_gap(
    contender_result: ContenderResult, report_file: ReportFile
):
    path = report_file(aa_results(contender_result, "apple", [0.0] * 4))

    out = resample([path])

    assert {estimate(row[column])[0] for row in resampled_rows(out) for column in FOUND} == {100.0}


@pytest.mark.parametrize(
    ("column", "expected"),
    [
        # All six agree: 1 / 2⁶.
        pytest.param("rank 6", 1 / 64, id="signed-rank-at-6"),
        # At most one dissents, at rank 1: 8 / 2⁷.
        pytest.param("rank 7", 1 / 16, id="signed-rank-at-7"),
        # The sign test needs all seven: 1 / 2⁷.
        pytest.param("sign 7", 1 / 128, id="sign-at-7"),
        # Every contest found at 6 is found at 7, so 6 less 7 is minus those found at 7 alone.
        pytest.param("6 less 7", -(1 / 16 - 1 / 64), id="difference"),
    ],
)
def test_main_when_ratios_split_evenly_does_find_slowdowns_at_the_rate_the_tests_allow(
    contender_result: ContenderResult,
    report_file: ReportFile,
    column: str,
    expected: float,
):
    path = report_file(aa_results(contender_result, "apple", SPLIT))

    out = resample([path])

    tolerance = 4 * 100 * math.sqrt(abs(expected) * (1 - abs(expected)) / CONTESTS)
    assert [estimate(row[column])[0] for row in resampled_rows(out)] == pytest.approx([100 * expected] * 2, abs=tolerance)


@pytest.mark.parametrize("column", [*FOUND, "6 less 7"])
def test_main_when_ratios_split_evenly_does_print_each_share_with_its_monte_carlo_standard_error(
    contender_result: ContenderResult, report_file: ReportFile, column: str
):
    path = report_file(aa_results(contender_result, "apple", SPLIT))

    out = resample([path])

    # Each contest gives 0 or 1, or for 6 less 7 here 0 or -1: the sample SD is sqrt(p(1 - p)) at n - 1.
    printed = [estimate(row[column]) for row in resampled_rows(out)]
    expected = [100 * math.sqrt(abs(value) / 100 * (1 - abs(value) / 100) / (CONTESTS - 1)) for value, _ in printed]
    assert [se for _, se in printed] == pytest.approx(expected, abs=0.006)


def test_main_when_reports_are_passed_does_summarize_each_gap_by_the_mean_over_cells_of_6_less_7(
    three_cells: Path
):
    out = resample([three_cells])

    differences = {
        gap: [estimate(row["6 less 7"])[0] for row in resampled_rows(out) if row["gap"] == f"{gap} %"]
        for gap in ("1", "5")
    }
    assert {gap: float(match["mean"]) for gap, match in summaries(out).items()} == {
        gap: pytest.approx(sum(values) / len(values), abs=0.01) for gap, values in differences.items()
    }


def test_main_when_reports_are_passed_does_summarize_each_gap_with_the_standard_error_over_cells(
    three_cells: Path
):
    out = resample([three_cells])

    differences = {
        gap: [estimate(row["6 less 7"])[0] for row in resampled_rows(out) if row["gap"] == f"{gap} %"]
        for gap in ("1", "5")
    }
    assert {gap: float(match["se"]) for gap, match in summaries(out).items()} == {
        gap: pytest.approx(statistics.stdev(values) / math.sqrt(len(values)), abs=0.02)
        for gap, values in differences.items()
    }


def test_main_when_reports_are_passed_does_print_a_level_corrected_for_every_summary_line(
    three_cells: Path
):
    out = resample([three_cells])

    # Two summary lines share 5 %.
    assert {float(match["level"]) for match in summaries(out).values()} == {97.5}


def test_main_when_reports_are_passed_does_summarize_each_gap_with_a_student_t_interval(
    three_cells: Path
):
    out = resample([three_cells])

    # Three cells leave 2 degrees of freedom; a 97.5 % interval leaves 1.25 % in each tail.
    quantile = scipy.stats.t.ppf(1 - 0.025 / 2, df=2)
    lines = summaries(out).values()
    assert [(float(match["low"]), float(match["high"])) for match in lines] == [
        pytest.approx(
            (float(match["mean"]) - quantile * float(match["se"]), float(match["mean"]) + quantile * float(match["se"])),
            abs=0.04,
        )
        for match in lines
    ]


def test_main_when_no_report_is_passed_does_print_no_resampled_table(default_run: str):
    titles = [block.partition("\n")[0] for block in default_run.split("\n\n")]
    assert not [title for title in titles if "resampled" in title]


def test_main_when_tables_are_selected_does_print_the_resampled_table_as_among_all_tables(
    contender_result: ContenderResult, report_file: ReportFile, capsys: pytest.CaptureFixture[str]
):
    path = str(report_file(aa_results(contender_result, "apple", SPLIT)))
    simulate.main(["--simulations", "40", path])
    among_all = resampled_lines(capsys.readouterr().out)

    simulate.main(["--simulations", "40", "--table", "resampled", path])

    assert resampled_lines(capsys.readouterr().out) == among_all


def test_main_when_reports_are_passed_does_keep_lines_within_100_characters(
    contender_result: ContenderResult, report_file: ReportFile
):
    path = report_file(
        [
            *aa_results(contender_result, "allocate-and-discard", SPLIT),
            *aa_results(contender_result, "apple", [0.0] * 4),
        ]
    )

    out = resample([path])

    assert max(len(line) for line in out.splitlines()) <= 100


def test_main_when_a_file_is_not_a_report_does_exit_2_naming_the_path(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
):
    path = tmp_path / "banana.json"
    path.write_text(json.dumps({"fruit": "banana"}), encoding="utf8")

    code = simulate.main(["--simulations", "40", str(path)])

    assert code == 2
    assert str(path) in capsys.readouterr().err
