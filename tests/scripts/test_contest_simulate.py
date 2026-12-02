import json
import math
from pathlib import Path

import numpy as np
import pytest

import simulate
from simulate import Claim, Floats, Noise


# ---------------------------------------------------------------------------
# noise model
# ---------------------------------------------------------------------------


def test_process_sd_when_contaminated_does_scale_so_log_ratios_have_the_spread():
    # A process is sd·(z + k·B(p)), of variance sd²(1 + k²·p(1 − p)); a ratio of two has twice that.
    noise = Noise(spread=0.03, slow_share=0.05, slow_shift=5.0)

    sd = noise.process_sd

    assert sd == pytest.approx(0.03 / math.sqrt(2 * (1 + 25 * 0.05 * 0.95)), rel=1e-12)


def test_draw_when_contaminated_does_give_log_ratios_the_stated_spread():
    noise = Noise(spread=0.03, slow_share=0.05, slow_shift=5.0)
    rng = np.random.default_rng(7)

    log_ratios = noise.draw(rng, 200_000) - noise.draw(rng, 200_000)

    assert np.std(log_ratios) == pytest.approx(0.03, rel=0.02)


def test_draw_when_contaminated_does_make_the_slow_share_of_processes_slow():
    noise = Noise(spread=0.03, slow_share=0.1, slow_shift=50.0)

    draws = noise.draw(np.random.default_rng(7), 200_000)

    # A 50 SD shift leaves no overlap: the midpoint of the range splits slow processes from the rest.
    midpoint = (draws.min() + draws.max()) / 2
    assert np.mean(draws > midpoint) == pytest.approx(0.1, abs=0.003)


# ---------------------------------------------------------------------------
# tests of one pair
# ---------------------------------------------------------------------------


def test_sign_p_when_ratios_hold_a_zero_does_drop_it():
    log_ratios = np.array([0.1, 0.2, 0.3, 0.4, 0.5, 0.6, -0.7, 0.0])

    p = simulate.sign_p(log_ratios)

    # Without the zero, 6 of 7 ratios are positive: 2 * (C(7, 6) + C(7, 7)) / 2**7.
    assert p == pytest.approx(16 / 128)


def test_signed_rank_p_when_the_smallest_rank_dissents_does_count_four_patterns_of_two_to_the_n():
    log_ratios = np.array([0.2, 0.3, 0.4, 0.5, 0.6, 0.7, -0.1])

    p = simulate.signed_rank_p(log_ratios)

    assert p == pytest.approx(4 / 2**7)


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


def test_signed_rank_p_when_fewer_than_two_ratios_are_nonzero_does_return_1():
    log_ratios = np.array([0.0, 0.3, 0.0])

    p = simulate.signed_rank_p(log_ratios)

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


# ---------------------------------------------------------------------------
# contests of several contenders
# ---------------------------------------------------------------------------


def test_holm_rejects_when_a_step_fails_does_stop_there():
    p_values = [0.04, 0.01, 0.03]

    rejects = simulate.holm_rejects(p_values, alpha=0.05)

    assert rejects == [False, True, False]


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


# ---------------------------------------------------------------------------
# main
# ---------------------------------------------------------------------------


def test_main_when_flags_are_valid_does_exit_0():
    code = simulate.main(["--simulations", "20"])

    assert code == 0


def test_main_when_records_share_a_cell_does_print_the_same_rates_for_it(
    capsys: pytest.CaptureFixture[str],
):
    simulate.main(["--simulations", "40"])
    tables = capsys.readouterr().out.split("\n\n")
    record_4, record_8 = (
        next(table for table in tables if table.startswith(f"Record {record}:")) for record in (4, 8)
    )
    shared = "3.0 %   7            5 %"

    rows = [next(line for line in table.splitlines() if line.startswith(shared)) for table in (record_4, record_8)]

    assert rows[0] == rows[1]


def test_found_share_does_count_the_claimed_share_of_truly_faster_pairs():
    gaps = [0.0, 0.1, 0.2]

    share = simulate.found_share({(0, 1), (2, 0)}, gaps)

    assert share == pytest.approx(1 / 3)


def test_found_share_when_no_pair_truly_differs_does_return_nan():
    share = simulate.found_share({(0, 1)}, [0.0, 0.0])

    assert math.isnan(share)


def test_main_does_print_record_1_rates_as_shares_with_no_wrong_way_rate_without_a_gap(
    capsys: pytest.CaptureFixture[str],
):
    simulate.main(["--simulations", "40"])
    table = next(t for t in capsys.readouterr().out.split("\n\n") if t.startswith("Record 1:"))
    rows = [line.split("  ") for line in table.splitlines()[2:]]
    cells = [[cell.strip() for cell in row if cell.strip()] for row in rows]

    called = [float(row[index].rstrip(" %")) for row in cells for index in (3, 5)]
    no_gap_wrong_way = {row[index] for row in cells if row[2] == "0 %" for index in (4, 6)}

    assert (max(called) <= 100, no_gap_wrong_way) == (True, {"n/a"})


@pytest.fixture
def readings() -> Floats:
    """Log readings over 8 repetitions: contender 1 is fastest, then 2, then 0, every pair the same way in all of them."""
    repetitions = 8
    steps = np.arange(repetitions)
    return np.column_stack([2 + 0.01 * steps, np.zeros(repetitions), 1 + 0.02 * steps])


def test_contest_claims_when_index_order_differs_from_speed_does_claim_by_direction():
    # Contender 1 is fastest, then 2, then 0. Pair (0, 1) agrees in all 8 repetitions, p = 2 / 256;
    # pairs (0, 2) and (1, 2) each dissent once at rank 3, p = 10 / 256, which the uncorrected test
    # rejects and Holm does not.
    fast_to_middle = 0.01 * np.array([1, 2, -3, 4, 5, 6, 7, 8])
    middle_to_slow = 0.01 * np.array([1, 2, 4, 5, 6, -3, 7, 8])
    readings = np.column_stack([fast_to_middle + middle_to_slow, np.zeros(8), fast_to_middle])

    claims = simulate.contest_claims(readings)

    assert {name: claims[name] for name in ("none", "Holm, every pair")} == {
        "none": {(1, 0), (2, 0), (1, 2)},
        "Holm, every pair": {(1, 0)},
    }


def test_contest_claims_when_index_order_differs_from_speed_does_claim_sorted_neighbors(readings: Floats):
    claims = simulate.contest_claims(readings)

    assert claims["Holm, neighbors"] == {(1, 2), (2, 0)}
