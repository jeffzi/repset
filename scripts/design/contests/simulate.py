"""Prints how often the contest tests find gaps and make false claims, by simulation.

The noise model draws each process's log median independently. The two processes of a repetition
also share some noise, but that shared term is the same in both and cancels in the log ratio
ln(b / a), so the model leaves it out. A process's log median is

    sd × (z + k × slow),

with z standard normal and `slow` 1 for a share p of processes (`--slow-share`) and 0 otherwise, so
a slow process reads k (`--slow-shift`) of the normal part's standard deviation sd slower. Without
contamination, p = 0. One process's variance is sd² × (1 + k² × p × (1 - p)) and a log ratio's
is twice that, so sd = s / sqrt(2 × (1 + k² × p × (1 - p))) gives a repetition's log ratio the
standard deviation s, its spread, with or without contamination. Both processes of a repetition
draw from the same distribution, so the log ratio stays symmetric; contender b's reading is then
multiplied by 1 + gap. Every table shows the normal model beside the contaminated one, and every
test runs at a two-sided level of 0.05.

Four tables:

- **Record 1**: one process per contender, a rank called when the two readings differ by more than
  a floor, |ln(b / a)| > ln(1 + floor). How often a rank is called, and called with b, the slower
  contender, as the faster, at a quiet and a noisy spread, with and without a gap.
- **Record 4**: how often the exact signed-rank test and the sign test reject, for identical
  contenders and for a gap, and the sign test at its own spread and repetition count.
- **Record 5**: a contest of several contenders, the first identical and then staggered by a step.
  How often any "X is faster than Y" claim is false, and the share of real gaps claimed, with no
  correction, with Holm over every pair, and with Holm over neighbors after sorting by median.
- **Record 8**: the signed-rank and sign tests' rejection rates at the default repetition count and
  at a smaller one.

Usage: uv run --locked scripts/design/contests/simulate.py [--seed 7] [--simulations 2000] [...]
"""

import argparse
import itertools
import math
import sys
from collections.abc import Callable, Iterable, Iterator, Sequence
from dataclasses import dataclass

import numpy as np
from numpy.typing import NDArray
from scipy import stats

import reports

ALPHA = 0.05
SEED = 7
SIMULATIONS = 2000
# SLOW_SHARE and SLOW_SHIFT are provisional: never measured. Do not set them from noise.py's
# slow-process shape: it counts robust SDs of the whole log median, shared noise included, not SDs
# of the model's normal part.
SLOW_SHARE = 0.05
SLOW_SHIFT = 5.0
SPREAD = 0.03
GAP = 0.05
REPETITIONS = reports.DEFAULT_REPETITIONS
FEWER_REPETITIONS = 6
SIGN_SPREAD = 0.06
SIGN_REPETITIONS = 8
LOW_FLOOR = 0.05
HIGH_FLOOR = 0.142
NOISY_SPREAD = 0.089
FLOOR_GAP = 0.10
CONTENDERS = 4
GROUP_REPETITIONS = 8
STEP = 0.05
NO_CORRECTION = "none"
HOLM_EVERY_PAIR = "Holm, every pair"
HOLM_NEIGHBORS = "Holm, neighbors"
RULES = (NO_CORRECTION, HOLM_EVERY_PAIR, HOLM_NEIGHBORS)

type Floats = NDArray[np.float64]
type Claim = tuple[int, int]


@dataclass(frozen=True, slots=True)
class Noise:
    """The noise of one process's log median, scaled so a repetition's log ratio has SD `spread`.

    `slow_share` of processes read `slow_shift` standard deviations of the normal part slower.
    """

    spread: float
    slow_share: float = 0.0
    slow_shift: float = 0.0

    @property
    def process_sd(self) -> float:
        """The standard deviation of the normal part of one process's log median."""
        contamination = self.slow_shift**2 * self.slow_share * (1 - self.slow_share)
        return self.spread / math.sqrt(2 * (1 + contamination))

    def draw(self, rng: np.random.Generator, size: int | tuple[int, ...]) -> Floats:
        """Draws independent processes' log medians, centered on the normal part."""
        normal = rng.standard_normal(size)
        slow = rng.random(size) < self.slow_share
        return self.process_sd * (normal + self.slow_shift * slow)


@dataclass(frozen=True, slots=True)
class FloorCalls:
    """How many log ratios called a rank past a floor, and how many called b the faster."""

    called: int
    wrong_way: int


def draw_log_ratios(
    rng: np.random.Generator, noise: Noise, gap: float, size: int | tuple[int, ...]
) -> Floats:
    """Draws ln(b / a) for repetitions whose contender b is `gap` slower than a."""
    a = noise.draw(rng, size)
    b = noise.draw(rng, size) + math.log1p(gap)
    return b - a


def _null_distribution(weights: NDArray[np.int64]) -> Floats:
    mass = np.ones(1)
    for weight in weights:
        share = mass / 2
        mass = np.zeros(len(share) + weight)
        mass[: len(share)] = share
        mass[weight:] += share
    return mass


def signed_rank_p(log_ratios: Floats) -> float:
    """The exact two-sided signed-rank p, as repset's judge computes it.

    Equal magnitudes share their average rank. Every rank is doubled so those averages stay
    integers, and the null distribution of the positive ranks' sum is built over the doubled ranks
    one weight at a time, so its cost grows with n times the ranks' total, not 2^n. Each tail is
    summed in ascending order, as the judge sums it, so the two return the same float.

    Args:
        log_ratios: The log ratios; zeros are dropped.

    Returns:
        The p value, 1 when fewer than two log ratios are nonzero.
    """
    nonzero = log_ratios[log_ratios != 0]
    if len(nonzero) < 2:
        return 1.0
    ranks = (2 * stats.rankdata(np.abs(nonzero))).astype(np.int64)
    observed = int(ranks[nonzero > 0].sum())
    mass = _null_distribution(ranks)
    lower = np.cumsum(mass[: observed + 1])[-1]
    upper = np.cumsum(mass[observed:])[-1]
    return float(min(1.0, 2 * min(lower, upper)))


def sign_p(log_ratios: Floats) -> float:
    """The exact two-sided sign-test p.

    Args:
        log_ratios: The log ratios; zeros are dropped.

    Returns:
        The p value, 1 when every log ratio is zero.
    """
    nonzero = log_ratios[log_ratios != 0]
    if len(nonzero) == 0:
        return 1.0
    return float(stats.binomtest(int(np.sum(nonzero > 0)), len(nonzero)).pvalue)


def floor_calls(log_ratios: Floats, floor: float) -> FloorCalls:
    """Counts the one-run ranks called past `floor`, and those calling b, the slower, faster."""
    threshold = math.log1p(floor)
    return FloorCalls(
        called=int(np.sum(np.abs(log_ratios) > threshold)),
        wrong_way=int(np.sum(log_ratios < -threshold)),
    )


def holm_rejects(p_values: Sequence[float], alpha: float = ALPHA) -> list[bool]:
    """Holm's step-down: rejects the smallest p values in turn until one misses its threshold.

    Args:
        p_values: One p value per hypothesis.
        alpha: The familywise significance level; the smallest p is held to alpha / n, the next to
            alpha / (n - 1), and so on.

    Returns:
        One flag per entry of `p_values`, in the same order: True where that hypothesis is rejected.
    """
    rejects = [False] * len(p_values)
    for step, index in enumerate(sorted(range(len(p_values)), key=p_values.__getitem__)):
        if p_values[index] > alpha / (len(p_values) - step):
            break
        rejects[index] = True
    return rejects


def false_claim(claims: Iterable[Claim], gaps: Sequence[float]) -> bool:
    """Whether any (faster, slower) claim names a faster contender that is not truly faster."""
    return any(gaps[faster] >= gaps[slower] for faster, slower in claims)


def found_share(claims: set[Claim], gaps: Sequence[float]) -> float:
    """The share of truly (faster, slower) pairs among `claims`.

    Args:
        claims: The (faster, slower) claims a rule makes.
        gaps: Each contender's true gap; a lower gap is faster.

    Returns:
        The share of the truly (faster, slower) pairs that `claims` holds, NaN when no pair truly
        differs.
    """
    real = [(f, s) for f in range(len(gaps)) for s in range(len(gaps)) if gaps[f] < gaps[s]]
    return sum(pair in claims for pair in real) / len(real) if real else math.nan


def _ratios(readings: Floats, a: int, b: int) -> Floats:
    return readings[:, b] - readings[:, a]


def _claims(readings: Floats, pairs: Sequence[Claim], rejects: Sequence[bool]) -> set[Claim]:
    claims: set[Claim] = set()
    for (a, b), reject in zip(pairs, rejects, strict=True):
        if reject:
            slower_b = np.median(_ratios(readings, a, b)) > 0
            claims.add((a, b) if slower_b else (b, a))
    return claims


def contest_claims(readings: Floats) -> dict[str, set[Claim]]:
    """The claims of one simulated contest, per rule.

    Args:
        readings: Log readings, one row per repetition and one column per contender.

    Returns:
        The (faster, slower) claims each rule makes, keyed by rule: "none", "Holm, every pair" and
        "Holm, neighbors".
    """
    contenders = readings.shape[1]
    every = list(itertools.combinations(range(contenders), 2))
    p_every = [signed_rank_p(_ratios(readings, a, b)) for a, b in every]
    order = np.argsort(np.median(readings, axis=0))
    neighbors = [(int(a), int(b)) for a, b in itertools.pairwise(order)]
    p_neighbors = [signed_rank_p(_ratios(readings, a, b)) for a, b in neighbors]
    return {
        NO_CORRECTION: _claims(readings, every, [p < ALPHA for p in p_every]),
        HOLM_EVERY_PAIR: _claims(readings, every, holm_rejects(p_every)),
        HOLM_NEIGHBORS: _claims(readings, neighbors, holm_rejects(p_neighbors)),
    }


def _models(options: argparse.Namespace, spread: float) -> dict[str, Noise]:
    return {
        "normal": Noise(spread),
        "contaminated": Noise(spread, options.slow_share, options.slow_shift),
    }


def _rejection_row(
    options: argparse.Namespace, rng: np.random.Generator, spread: float, n: int, gap: float
) -> list[str]:
    row = [reports.percent(spread, 1), str(n), reports.percent(gap, 0)]
    for noise in _models(options, spread).values():
        draws = draw_log_ratios(rng, noise, gap, (options.simulations, n))
        rank = np.mean([signed_rank_p(d) < ALPHA for d in draws])
        sign = np.mean([sign_p(d) < ALPHA for d in draws])
        row += [reports.percent(float(rank), 0), reports.percent(float(sign), 0)]
    return row


_REJECTION_HEADER = [
    "spread",
    "repetitions",
    "gap",
    "signed rank, normal",
    "sign, normal",
    "signed rank, contaminated",
    "sign, contaminated",
]


def _floor_table(options: argparse.Namespace, rng: np.random.Generator) -> str:
    rows = []
    for floor, spread, gap in itertools.product(
        (options.low_floor, options.high_floor),
        (options.spread, options.noisy_spread),
        (0.0, options.floor_gap),
    ):
        row = [
            reports.percent(floor, 1),
            reports.percent(spread, 1),
            reports.percent(gap, 0),
        ]
        for noise in _models(options, spread).values():
            calls = floor_calls(draw_log_ratios(rng, noise, gap, options.simulations), floor)
            wrong_way = calls.wrong_way / options.simulations if gap > 0 else math.nan
            row += [
                reports.percent(calls.called / options.simulations, 0),
                reports.percent(wrong_way, 1),
            ]
        rows.append(row)
    header = [
        "floor",
        "spread",
        "gap",
        "called, normal",
        "wrong way, normal",
        "called, contaminated",
        "wrong way, contaminated",
    ]
    return reports.table("Record 1: a rank from one run, called past a floor", header, rows)


def _group_table(options: argparse.Namespace, rng: np.random.Generator) -> str:
    shapes = {
        "identical": [0.0] * options.contenders,
        f"staggered by {reports.percent(options.step, 0)}": [
            index * options.step for index in range(options.contenders)
        ],
    }
    rows = []
    for (model, noise), (shape, gaps) in itertools.product(
        _models(options, options.spread).items(), shapes.items()
    ):
        false_claims = dict.fromkeys(RULES, 0)
        found_shares = dict.fromkeys(RULES, 0.0)
        for _ in range(options.simulations):
            readings = noise.draw(rng, (options.group_repetitions, len(gaps))) + np.log1p(gaps)
            for rule, claims in contest_claims(readings).items():
                false_claims[rule] += false_claim(claims, gaps)
                found_shares[rule] += found_share(claims, gaps)
        row = [model, shape]
        for rule in RULES:
            row += [
                reports.percent(false_claims[rule] / options.simulations, 1),
                reports.percent(found_shares[rule] / options.simulations, 0),
            ]
        rows.append(row)
    header = ["model", "gaps"] + [
        f"{column}, {rule}" for rule in RULES for column in ("false", "found")
    ]
    title = (
        f"Record 5: {options.contenders} contenders at {options.group_repetitions} repetitions"
        f" and a {reports.percent(options.spread, 1)} spread"
    )
    return reports.table(title, header, rows)


type RejectionCell = tuple[float, int, float]


def _rejection_table(
    options: argparse.Namespace,
    rng: np.random.Generator,
    title: str,
    cells: Sequence[RejectionCell],
    drawn: dict[RejectionCell, list[str]],
) -> str:
    # A cell another record already drew keeps its row, so one case never reads two rates.
    for cell in cells:
        if cell not in drawn:
            drawn[cell] = _rejection_row(options, rng, *cell)
    rows = [drawn[cell] for cell in cells]
    return reports.table(title, _REJECTION_HEADER, rows)


def _report(options: argparse.Namespace) -> Iterator[str]:
    rng = np.random.default_rng(options.seed)
    drawn: dict[RejectionCell, list[str]] = {}
    yield _floor_table(options, rng)
    yield _rejection_table(
        options,
        rng,
        "Record 4: rejection rates of the signed-rank and sign tests",
        [
            (options.spread, options.repetitions, 0.0),
            (options.spread, options.repetitions, options.gap),
            (options.sign_spread, options.sign_repetitions, options.gap),
        ],
        drawn,
    )
    yield _group_table(options, rng)
    yield _rejection_table(
        options,
        rng,
        "Record 8: rejection rates at the default repetition count and a smaller one",
        [
            (options.spread, options.fewer_repetitions, options.gap),
            (options.spread, options.repetitions, options.gap),
        ],
        drawn,
    )


def whole(text: str) -> int:
    """An integer argument of 1 or more.

    Args:
        text: The argument as given.

    Returns:
        The value.

    Raises:
        ArgumentTypeError: When the value is below 1.
        ValueError: When `text` is not an integer.
    """
    return reports.at_least(text, 1)


def _parser() -> argparse.ArgumentParser:
    arguments = reports.described(__doc__)
    flags: list[tuple[str, Callable[[str], object], object, str]] = [
        ("--seed", reports.count, SEED, "seed of the random generator"),
        ("--simulations", whole, SIMULATIONS, "simulated contests per table cell"),
        (
            "--slow-share",
            reports.fraction,
            SLOW_SHARE,
            "share of slow processes; provisional, never measured",
        ),
        (
            "--slow-shift",
            reports.positive,
            SLOW_SHIFT,
            "a slow process's shift in normal-part SDs; provisional, never measured",
        ),
        ("--spread", reports.positive, SPREAD, "spread of a repetition's log ratio"),
        ("--gap", reports.positive, GAP, "gap the tests of records 4 and 8 look for"),
        ("--repetitions", whole, REPETITIONS, "repetitions of records 4 and 8"),
        ("--fewer-repetitions", whole, FEWER_REPETITIONS, "the smaller count of record 8"),
        ("--sign-spread", reports.positive, SIGN_SPREAD, "spread of record 4's sign-test row"),
        ("--sign-repetitions", whole, SIGN_REPETITIONS, "repetitions of record 4's sign-test row"),
        ("--low-floor", reports.fraction, LOW_FLOOR, "lower floor of record 1"),
        (
            "--high-floor",
            reports.fraction,
            HIGH_FLOOR,
            "higher floor of record 1",
        ),
        ("--noisy-spread", reports.positive, NOISY_SPREAD, "noisy spread of record 1"),
        ("--floor-gap", reports.positive, FLOOR_GAP, "gap of record 1"),
        ("--contenders", whole, CONTENDERS, "contenders of record 5"),
        ("--group-repetitions", whole, GROUP_REPETITIONS, "repetitions of record 5"),
        ("--step", reports.positive, STEP, "gap between neighboring contenders of record 5"),
    ]
    for flag, kind, default, text in flags:
        arguments.add_argument(
            flag, type=kind, default=default, help=f"{text} (default: %(default)s)"
        )
    return arguments


def main(argv: Sequence[str] | None = None) -> int:
    """Prints the tables of records 1, 4, 5 and 8.

    Args:
        argv: The command's arguments, or `None` for the process's own.

    Returns:
        0.

    Raises:
        SystemExit: With status 2 when argparse rejects the arguments.
    """
    return reports.run(_parser(), _report, argv)


if __name__ == "__main__":
    sys.exit(main())
