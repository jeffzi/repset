import math

import numpy as np
import pytest

import simulate
from simulate import Noise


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


def test_sign_p_when_ratios_are_nonzero_does_return_the_two_sided_binomial_p():
    log_ratios = np.array([0.1, 0.2, 0.3, 0.4, 0.5, 0.6, -0.7])

    p = simulate.sign_p(log_ratios)

    # 6 of 7 ratios positive: 2 * (C(7, 6) + C(7, 7)) / 2**7.
    assert p == pytest.approx(16 / 128)


def test_signed_rank_p_when_the_smallest_rank_dissents_does_count_four_patterns_of_two_to_the_n():
    log_ratios = np.array([0.2, 0.3, 0.4, 0.5, 0.6, 0.7, -0.1])

    p = simulate.signed_rank_p(log_ratios)

    assert p == pytest.approx(4 / 2**7)


# ---------------------------------------------------------------------------
# one-run floor
# ---------------------------------------------------------------------------


@pytest.fixture
def straddling_ratios():
    """Log ratios, three of them beyond a floor of 0.1 and one of those the wrong way."""
    return np.log([1.2, 0.85, 1.05, 1 / 1.05, 1.3])


def test_floor_calls_when_ratios_straddle_the_floor_does_count_calls(straddling_ratios):
    calls = simulate.floor_calls(straddling_ratios, floor=0.1)

    assert calls.called == 3


def test_floor_calls_when_ratios_straddle_the_floor_does_count_wrong_way_calls(straddling_ratios):
    calls = simulate.floor_calls(straddling_ratios, floor=0.1)

    assert calls.wrong_way == 1


# ---------------------------------------------------------------------------
# contests of several contenders
# ---------------------------------------------------------------------------


def test_holm_rejects_when_a_step_fails_does_stop_there():
    p_values = [0.04, 0.01, 0.03]

    rejects = simulate.holm_rejects(p_values, level=0.05)

    assert rejects == [False, True, False]


@pytest.mark.parametrize(
    ("claims", "expected"),
    [
        pytest.param({(0, 2)}, False, id="faster-claimed-faster"),
        pytest.param({(2, 0)}, True, id="slower-claimed-faster"),
        pytest.param({(0, 2), (0, 1)}, True, id="equal-claimed-faster"),
    ],
)
def test_false_claim_when_claimed_faster_is_not_truly_faster_does_count_it(claims, expected):
    gaps = [0.0, 0.0, 0.1]

    claimed_falsely = simulate.false_claim(claims, gaps)

    assert claimed_falsely is expected


# ---------------------------------------------------------------------------
# main
# ---------------------------------------------------------------------------


def test_main_when_flags_are_valid_does_exit_0():
    code = simulate.main(["--simulations", "20"])

    assert code == 0


def test_main_when_simulations_is_zero_does_exit_2_naming_the_flag(capsys):
    with pytest.raises(SystemExit) as exit_info:
        simulate.main(["--simulations", "0"])

    assert exit_info.value.code == 2
    assert "--simulations" in capsys.readouterr().err


@pytest.fixture
def readings():
    """Log readings over 8 repetitions: contender 1 is fastest, then 2, then 0, every pair the same way in all of them."""
    repetitions = 8
    steps = np.arange(repetitions)
    return np.column_stack([2 + 0.01 * steps, np.zeros(repetitions), 1 + 0.02 * steps])


def test_contest_claims_when_index_order_differs_from_speed_does_claim_by_direction(readings):
    # Each pair's p is 2 / 256 and Holm rejects all three.
    claims = simulate.contest_claims(readings)

    assert {name: claims[name] for name in ("none", "Holm, every pair")} == {
        "none": {(1, 0), (2, 0), (1, 2)},
        "Holm, every pair": {(1, 0), (2, 0), (1, 2)},
    }


def test_contest_claims_when_index_order_differs_from_speed_does_claim_sorted_neighbors(readings):
    claims = simulate.contest_claims(readings)

    assert claims["Holm, neighbors"] == {(1, 2), (2, 0)}
