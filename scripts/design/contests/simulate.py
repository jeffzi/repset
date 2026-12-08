"""Prints how often the contest tests find gaps and make false claims, by simulation.

The noise model draws each process's log median independently. The two processes of a repetition
also share some noise, but that shared term is the same in both and cancels in the log ratio
ln(b / a), so the model leaves it out. A process's log median is

    sd × (z + k × slow),

with z standard normal and `slow` 1 for a share p of processes (`--slow-share`) and 0 otherwise, so
a slow process reads k (`--slow-shift`) of the normal part's standard deviation sd slower. Without
contamination, p = 0. The normal parts of a log ratio's two processes add their variances, so
sd = s / sqrt(2) gives the normal part of a repetition's log ratio the standard deviation s, its
normal spread (`--normal-spread`), with or without contamination. Slow processes add on top: one
process's variance is sd² × (1 + k² × p × (1 - p)) and a log ratio's is twice that, so a log ratio's
total spread is s × sqrt(1 + k² × p × (1 - p)). Both processes of a repetition draw from the same
distribution, so the log ratio stays symmetric; contender b's reading is then multiplied by 1 + gap.
Records 1, 4, 5 and 8 show the normal model beside the contaminated one and print each row's total
spread; every test runs at a two-sided level of 0.05. A claim calls slower the contender
the Hodges–Lehmann estimate of the pair's log ratios names, as repset's judge does.

Each table draws from its own random stream, derived from `--seed` (default 7) and the table's
name, so printing, leaving out or reordering one table changes no other table's figures.
`--simulations` sets the contests each row draws (default 2000). A case two tables
share keeps the rows of the first table that lists it.

Four tables, which `--table` names by record number:

- **Record 1**: one process per contender, a rank called when the two readings differ by more than
  a floor, |ln(b / a)| > ln(1 + floor). How often a rank is called, and called with b, the slower
  contender, as the faster, at a quiet and a noisy normal spread, with and without a gap.
- **Record 4**: how often the exact signed-rank test and the sign test reject, for identical
  contenders and for a gap, and the sign test at its own normal spread and repetition count.
- **Record 5**: a contest of several contenders, with no correction, with Holm over every pair, and
  with Holm over neighbors after sorting by median, at each grid point `--point` names (a normal
  part, a slow share and a slow shift, printed on a line above the point's rows) and under the
  normal model of that point's normal part. Without `--point`, the default grid below. With
  identical contenders, how often a rule
  claims any order, all of them false; with contenders each 1 % and each 5 % slower than the one
  before, the share of truly ordered pairs it claims, over every such pair and
  over the pairs it tests.
- **Record 8**: the signed-rank and sign tests' rejection rates at the default repetition count and
  at a smaller one.

A fifth table, `--table resampled`, prints only when A/A reports are passed: record 8's comparison
on measured noise instead of a model. Each cell, a body on one runtime, holds the log ratios
ln(b / a) its repetitions measured. Each contest draws the default repetition count of them with
replacement and adds a gap on the log scale, ln(1 + gap). Per gap, a row prints the share of
contests in which the signed-rank test finds b slower on the first `--fewer-repetitions` ratios and
on all of them, and the sign test on all of them, each with its Monte Carlo standard error; then the
share at the smaller count less the share at the default, with the standard error of the
per-contest differences. A slowdown is found when p < 0.05 and the Hodges–Lehmann estimate is
positive. Under the table, one line per gap averages that difference over the cells, with a
Student's t interval whose level is Bonferroni-corrected over the summary lines printed.

The defaults read from the committed A/A outputs, under `scripts/design/tables/`:

- **Record 5's default grid**: from the slow-shape table of `noise-aa-m2-light-1-slow-shape.txt`
  and of `noise-aa-runner-slow-shape.txt`, the cells printing no `n/a`; in each set the lowest
  robust SD, the lower median and the highest, and the cell with the largest far share. A point is
  the cell's robust SD as the normal part, and its 1-proc share and 1-proc dist as the slow share
  and shift. In `aa-m2-light-1` three cells print the lowest robust SD, 0.02 %, and each is a point;
  the lower median falls among them, and `node aa-each` has the largest far share.
- **Record 1's floors**: `--low-floor` and `--high-floor` are the per-runtime one-run floors of
  `noise-aa-m2-light-1-floor.txt`, Bun's 1.9 % and Node's 6.2 %.

Usage: uv run --locked scripts/design/contests/simulate.py [--seed 7] [--table 4] [...] [report ...]
"""

import argparse
import itertools
import math
import sys
from collections.abc import Callable, Iterable, Iterator, Sequence
from dataclasses import dataclass
from pathlib import Path

import numpy as np
from numpy.typing import NDArray
from scipy import stats

import reports

ALPHA = 0.05
SEED = 7
SIMULATIONS = 2000
# SLOW_SHARE and SLOW_SHIFT are provisional: never measured.
SLOW_SHARE = 0.05
SLOW_SHIFT = 5.0
NORMAL_SPREAD = 0.03
GAP = 0.05
REPETITIONS = reports.DEFAULT_REPETITIONS
FEWER_REPETITIONS = 6
SIGN_SPREAD = 0.06
SIGN_REPETITIONS = 8
LOW_FLOOR = 0.019
HIGH_FLOOR = 0.062
NOISY_SPREAD = 0.089
FLOOR_GAP = 0.10
CONTENDERS = 4
GROUP_REPETITIONS = 8
STEPS = (0.01, 0.05)
NO_CORRECTION = "none"
HOLM_EVERY_PAIR = "Holm, every pair"
HOLM_NEIGHBORS = "Holm, neighbors"
RULES = (NO_CORRECTION, HOLM_EVERY_PAIR, HOLM_NEIGHBORS)
FLOOR_TABLE = "1"
SIGNED_RANK_TABLE = "4"
GROUP_TABLE = "5"
REPETITIONS_TABLE = "8"
RESAMPLED_TABLE = "resampled"
TABLES = (FLOOR_TABLE, SIGNED_RANK_TABLE, GROUP_TABLE, REPETITIONS_TABLE, RESAMPLED_TABLE)
RESAMPLED_GAPS = (0.01, 0.05)

type Floats = NDArray[np.float64]
type Claim = tuple[int, int]
type RejectionCell = tuple[float, int, float]


@dataclass(frozen=True, slots=True)
class Noise:
    """The noise of one process's log median: a normal part, and slow processes on top of it.

    The normal part is scaled so that of a repetition's log ratio has SD `normal_spread`, with or
    without slow processes. `slow_share` of processes read `slow_shift` standard deviations of the
    normal part slower.
    """

    normal_spread: float
    slow_share: float = 0.0
    slow_shift: float = 0.0

    @property
    def process_sd(self) -> float:
        """The standard deviation of the normal part of one process's log median."""
        return self.normal_spread / math.sqrt(2)

    @property
    def total_spread(self) -> float:
        """The standard deviation of a repetition's log ratio, slow processes included."""
        contamination = self.slow_shift**2 * self.slow_share * (1 - self.slow_share)
        return self.normal_spread * math.sqrt(1 + contamination)

    def draw(self, rng: np.random.Generator, size: int | tuple[int, ...]) -> Floats:
        """Draws independent processes' log medians, centered on the normal part."""
        normal = rng.standard_normal(size)
        slow = rng.random(size) < self.slow_share
        return self.process_sd * (normal + self.slow_shift * slow)


# Each (set, runtime, body) cell's robust SD, 1-proc share and 1-proc dist, as printed.
DEFAULT_POINTS = (
    Noise(0.0002, 0.217, 39.4),  # aa-m2-light-1, bun aa-setup-per-call: lowest (tied)
    Noise(0.0002, 0.226, 117.5),  # aa-m2-light-1, node aa-50ns: lowest (tied)
    Noise(0.0002, 0.313, 598.0),  # aa-m2-light-1, node aa-each: lowest (tied), largest far share
    Noise(0.0071, 0.226, 20.3),  # aa-m2-light-1, node aa-inlined: highest
    Noise(0.0075, 0.036, 5.7),  # aa-runner, node aa-1us: lowest
    Noise(0.0172, 0.005, 4.4),  # aa-runner, node aa-setup-per-call: lower median
    Noise(0.0793, 0.005, 4.4),  # aa-runner, node aa-each: highest
    Noise(0.0091, 0.161, 12.4),  # aa-runner, node aa-allocating: largest far share
)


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


def found_share(
    claims: set[Claim], gaps: Sequence[float], tested: Iterable[Claim] | None = None
) -> float:
    """The share of truly (faster, slower) pairs that `claims` finds.

    Args:
        claims: The (faster, slower) claims a rule makes.
        gaps: Each contender's true gap; a lower gap is faster.
        tested: The pairs the rule tests, in either order, or `None` for every pair.

    Returns:
        The share of the truly (faster, slower) pairs among `tested` that `claims` holds, NaN when
        no such pair truly differs.
    """
    pairs = (
        itertools.permutations(range(len(gaps)), 2)
        if tested is None
        else (pair for a, b in tested for pair in ((a, b), (b, a)))
    )
    real = [(f, s) for f, s in pairs if gaps[f] < gaps[s]]
    return sum(pair in claims for pair in real) / len(real) if real else math.nan


def _ratios(readings: Floats, a: int, b: int) -> Floats:
    return readings[:, b] - readings[:, a]


def hodges_lehmann(log_ratios: Floats) -> float:
    """The median of `log_ratios`' Walsh averages, each value with itself included, as judged."""
    first, second = np.triu_indices(len(log_ratios))
    return float(np.median((log_ratios[first] + log_ratios[second]) / 2))


def _claims(readings: Floats, pairs: Sequence[Claim], rejects: Sequence[bool]) -> set[Claim]:
    claims: set[Claim] = set()
    for (a, b), reject in zip(pairs, rejects, strict=True):
        if reject:
            slower_b = hodges_lehmann(_ratios(readings, a, b)) > 0
            claims.add((a, b) if slower_b else (b, a))
    return claims


def tested_pairs(readings: Floats) -> dict[str, list[Claim]]:
    """The pairs each rule tests in one simulated contest.

    Args:
        readings: Log readings, one row per repetition and one column per contender.

    Returns:
        The pairs, keyed by rule: every pair for "none" and "Holm, every pair", and the neighbors
        after sorting by median for "Holm, neighbors".
    """
    every = list(itertools.combinations(range(readings.shape[1]), 2))
    order = np.argsort(np.median(readings, axis=0))
    neighbors = [(int(a), int(b)) for a, b in itertools.pairwise(order)]
    return {NO_CORRECTION: every, HOLM_EVERY_PAIR: every, HOLM_NEIGHBORS: neighbors}


def contest_claims(readings: Floats) -> dict[str, set[Claim]]:
    """The claims of one simulated contest, per rule.

    Args:
        readings: Log readings, one row per repetition and one column per contender.

    Returns:
        The (faster, slower) claims each rule makes, keyed by rule: "none", "Holm, every pair" and
        "Holm, neighbors".
    """
    tested = tested_pairs(readings)
    every = tested[HOLM_EVERY_PAIR]
    p_every = [signed_rank_p(_ratios(readings, a, b)) for a, b in every]
    neighbors = tested[HOLM_NEIGHBORS]
    p_neighbors = [signed_rank_p(_ratios(readings, a, b)) for a, b in neighbors]
    return {
        NO_CORRECTION: _claims(readings, every, [p < ALPHA for p in p_every]),
        HOLM_EVERY_PAIR: _claims(readings, every, holm_rejects(p_every)),
        HOLM_NEIGHBORS: _claims(readings, neighbors, holm_rejects(p_neighbors)),
    }


def _models(options: argparse.Namespace, normal_spread: float) -> dict[str, Noise]:
    return {
        "normal": Noise(normal_spread),
        "contaminated": Noise(normal_spread, options.slow_share, options.slow_shift),
    }


def table_stream(seed: int, table: str) -> np.random.Generator:
    """The random stream of `table`, derived from `seed` and the table's name alone."""
    return np.random.default_rng([seed, *table.encode()])


def _floor_table(options: argparse.Namespace) -> str:
    rng = table_stream(options.seed, FLOOR_TABLE)
    rows = []
    for floor, normal_spread, gap in itertools.product(
        (options.low_floor, options.high_floor),
        (options.normal_spread, options.noisy_spread),
        (0.0, options.floor_gap),
    ):
        for model, noise in _models(options, normal_spread).items():
            calls = floor_calls(draw_log_ratios(rng, noise, gap, options.simulations), floor)
            wrong_way = calls.wrong_way / options.simulations if gap > 0 else math.nan
            rows.append([
                model,
                reports.percent(floor, 1),
                reports.percent(normal_spread, 1),
                reports.percent(noise.total_spread, 1),
                reports.percent(gap, 0),
                reports.percent(calls.called / options.simulations, 0),
                reports.percent(wrong_way, 1),
            ])
    header = ["model", "floor", "normal spread", "total spread", "gap", "called", "wrong way"]
    return reports.table("Record 1: a rank from one run, called past a floor", header, rows)


def staggered_gaps(contenders: int, step: float) -> list[float]:
    """Each contender's gap over the first, each `step` slower than the one before it."""
    return [(1 + step) ** index - 1 for index in range(contenders)]


def _point_cells(
    options: argparse.Namespace, rng: np.random.Generator, noise: Noise
) -> dict[str, list[str]]:
    """Simulates one grid point under one model, and returns each rule's cells.

    Args:
        options: The parsed arguments.
        rng: The table's random stream.
        noise: The model at the grid point.

    Returns:
        Per rule, its false-verdict rate among identical contenders, then at each of `STEPS` its
        found share over every truly ordered pair and over the pairs it tests.
    """
    cells: dict[str, list[str]] = {rule: [] for rule in RULES}
    identical = [0.0] * options.contenders
    verdicts = dict.fromkeys(RULES, 0)
    for _ in range(options.simulations):
        readings = noise.draw(rng, (options.group_repetitions, options.contenders))
        for rule, claims in contest_claims(readings).items():
            verdicts[rule] += false_claim(claims, identical)
    for rule in RULES:
        cells[rule].append(reports.percent(verdicts[rule] / options.simulations, 1))
    for step in STEPS:
        gaps = staggered_gaps(options.contenders, step)
        found_all = dict.fromkeys(RULES, 0.0)
        found_tested = dict.fromkeys(RULES, 0.0)
        for _ in range(options.simulations):
            readings = noise.draw(rng, (options.group_repetitions, len(gaps))) + np.log1p(gaps)
            tested = tested_pairs(readings)
            for rule, claims in contest_claims(readings).items():
                found_all[rule] += found_share(claims, gaps)
                found_tested[rule] += found_share(claims, gaps, tested[rule])
        for rule in RULES:
            cells[rule] += [
                reports.percent(found_all[rule] / options.simulations, 0),
                reports.percent(found_tested[rule] / options.simulations, 0),
            ]
    return cells


def _group_table(options: argparse.Namespace) -> str:
    rng = table_stream(options.seed, GROUP_TABLE)
    points = options.point or DEFAULT_POINTS
    labels = []
    rows = []
    for noise in points:
        # The slow-shape table's precision, so each point reads as the cell it came from.
        spread = reports.percent(noise.normal_spread)
        share = reports.percent(noise.slow_share, 1)
        labels.append(f"point {spread}, {share}, {noise.slow_shift:.1f}")
        models = {"contaminated": noise, "normal": Noise(noise.normal_spread)}
        cells = {name: _point_cells(options, rng, model) for name, model in models.items()}
        rows += [
            [model, reports.percent(models[model].total_spread), rule, *cells[model][rule]]
            for rule in RULES
            for model in models
        ]
    header = ["model", "total spread", "rule", "false"]
    for step in STEPS:
        header += [f"all {reports.percent(step, 0)}", f"tested {reports.percent(step, 0)}"]
    title = (
        f"Record 5: {options.contenders} contenders at {options.group_repetitions} repetitions;"
        " point: normal part, slow share, slow shift in SDs"
    )
    # The point goes on a line of its own above its rows, which keeps every row within 100
    # characters; one table formats all rows so the columns align across points.
    title, header_line, *lines = reports.table(title, header, rows).splitlines()
    per_point = len(rows) // len(points)
    grouped = (
        line
        for label, point_lines in zip(labels, itertools.batched(lines, per_point), strict=True)
        for line in (label, *point_lines)
    )
    return "\n".join([title, header_line, *grouped])


def _rejection_rows(
    options: argparse.Namespace, rng: np.random.Generator, normal_spread: float, n: int, gap: float
) -> list[list[str]]:
    rows = []
    for model, noise in _models(options, normal_spread).items():
        draws = draw_log_ratios(rng, noise, gap, (options.simulations, n))
        rank = np.mean([signed_rank_p(d) < ALPHA for d in draws])
        sign = np.mean([sign_p(d) < ALPHA for d in draws])
        rows.append([
            model,
            reports.percent(normal_spread, 1),
            reports.percent(noise.total_spread, 1),
            str(n),
            reports.percent(gap, 0),
            reports.percent(float(rank), 0),
            reports.percent(float(sign), 0),
        ])
    return rows


def _rejection_tables(options: argparse.Namespace) -> dict[str, str]:
    """Draws records 4 and 8, each case from the stream of the first of them that lists it.

    Both tables are drawn together, so a case they share reads the same rates whichever of them
    prints.

    Args:
        options: The parsed arguments.

    Returns:
        Each table's text, by table name.
    """
    tables = {
        SIGNED_RANK_TABLE: (
            "Record 4: rejection rates of the signed-rank and sign tests",
            [
                (options.normal_spread, options.repetitions, 0.0),
                (options.normal_spread, options.repetitions, options.gap),
                (options.sign_spread, options.sign_repetitions, options.gap),
            ],
        ),
        REPETITIONS_TABLE: (
            "Record 8: rejection rates at the default repetition count and a smaller one",
            [
                (options.normal_spread, options.fewer_repetitions, options.gap),
                (options.normal_spread, options.repetitions, options.gap),
            ],
        ),
    }
    header = [
        "model",
        "normal spread",
        "total spread",
        "repetitions",
        "gap",
        "signed rank",
        "sign",
    ]
    drawn: dict[RejectionCell, list[list[str]]] = {}
    texts = {}
    for name, (title, cells) in tables.items():
        rng = table_stream(options.seed, name)
        for cell in cells:
            if cell not in drawn:
                drawn[cell] = _rejection_rows(options, rng, *cell)
        texts[name] = reports.table(title, header, [row for cell in cells for row in drawn[cell]])
    return texts


def _found(log_ratios: Floats, p_value: Callable[[Floats], float]) -> bool:
    """Whether a test finds b slower: p below alpha, and the Hodges–Lehmann estimate above 0."""
    return p_value(log_ratios) < ALPHA and hodges_lehmann(log_ratios) > 0


def _resampled_contests(
    options: argparse.Namespace, rng: np.random.Generator, log_ratios: Floats
) -> Floats:
    """Resamples contests from one cell's log ratios, its gap already added.

    Args:
        options: The parsed arguments.
        rng: The table's random stream.
        log_ratios: The cell's log ratios, one per measured repetition.

    Returns:
        One row per contest: 1 or 0 for found by the signed-rank test on the first
        `fewer_repetitions` ratios, by it on all `repetitions`, and by the sign test on all of them.
    """
    drawn = rng.choice(
        log_ratios, size=(options.simulations, max(options.repetitions, options.fewer_repetitions))
    )
    return np.array([
        [
            _found(contest[: options.fewer_repetitions], signed_rank_p),
            _found(contest[: options.repetitions], signed_rank_p),
            _found(contest[: options.repetitions], sign_p),
        ]
        for contest in drawn
    ], dtype=np.float64)


def _standard_error(values: Floats) -> float:
    """The standard error of the mean of `values`, NaN for fewer than two."""
    return float(np.std(values, ddof=1) / math.sqrt(len(values))) if len(values) > 1 else math.nan


def _share(outcomes: Floats) -> str:
    return f"{100 * np.mean(outcomes):.2f} ± {100 * _standard_error(outcomes):.2f}"


def _summary(gap: float, differences: Floats, level: float) -> str:
    """One gap's mean over cells of the share at fewer repetitions less the share at the default.

    Args:
        gap: The gap the cells' contests looked for.
        differences: Each cell's share at fewer repetitions less its share at the default.
        level: The confidence level of the Student's t interval.

    Returns:
        The line: the mean, its standard error, and the interval at `level`.
    """
    mean = float(np.mean(differences))
    se = _standard_error(differences)
    half = float(stats.t.ppf(1 - (1 - level) / 2, df=len(differences) - 1)) * se
    return (
        f"gap {reports.percent(gap, 0)}: mean {reports.percent(mean)} ± {reports.percent(se)},"
        f" {reports.percent(level, 1)} interval {reports.percent(mean - half)}"
        f" to {reports.percent(mean + half)}"
    )


def _resampled_table(options: argparse.Namespace, paired: reports.Paired) -> str:
    rng = table_stream(options.seed, RESAMPLED_TABLE)
    fewer, default = options.fewer_repetitions, options.repetitions
    rows = []
    differences: dict[float, list[float]] = {gap: [] for gap in RESAMPLED_GAPS}
    for runtime, bodies in sorted(reports.by_runtime(paired).items()):
        for body, pairs in sorted(reports.repeated(runtime, bodies).items()):
            log_ratios = np.array([pair.log_ratio for pair in pairs])
            for gap in RESAMPLED_GAPS:
                found = _resampled_contests(options, rng, log_ratios + math.log1p(gap))
                difference = found[:, 0] - found[:, 1]
                differences[gap].append(float(np.mean(difference)))
                shares = [_share(column) for column in (*found.T, difference)]
                rows.append([body, runtime, reports.percent(gap, 0), *shares])
    header = [
        "body",
        "runtime",
        "gap",
        f"rank {fewer}",
        f"rank {default}",
        f"sign {default}",
        f"{fewer} less {default}",
    ]
    title = (
        f"Record 8, resampled from A/A reports: slowdowns found in {options.simulations} contests,"
        " in % ± standard error"
    )
    level = 1 - ALPHA / len(RESAMPLED_GAPS)
    summaries = [_summary(gap, np.array(values), level) for gap, values in differences.items()]
    return "\n".join([reports.table(title, header, rows), *summaries])


def _report(options: argparse.Namespace) -> Iterator[str]:
    selected = set(options.table or TABLES)
    paired = reports.load_pairs(options.reports) if options.reports else {}
    rejection_tables = (
        _rejection_tables(options) if {SIGNED_RANK_TABLE, REPETITIONS_TABLE} & selected else {}
    )
    for name in TABLES:
        if name not in selected:
            continue
        if name == FLOOR_TABLE:
            yield _floor_table(options)
        elif name == GROUP_TABLE:
            yield _group_table(options)
        elif name == RESAMPLED_TABLE:
            if paired:
                yield _resampled_table(options, paired)
        else:
            yield rejection_tables[name]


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


def point(text: str) -> Noise:
    """A grid point of record 5: a normal part, a slow share and a slow shift, comma-separated.

    Args:
        text: The argument as given, such as "0.03,0.05,5".

    Returns:
        The contaminated model at that point.

    Raises:
        ArgumentTypeError: When `text` does not hold three parts, or a part is out of range.
        ValueError: When a part is not a number.
    """
    parts = text.split(",")
    if len(parts) != 3:
        raise argparse.ArgumentTypeError(
            f"{text} is not a normal part, a slow share and a slow shift"
        )
    normal_spread, slow_share, slow_shift = parts
    return Noise(
        reports.positive(normal_spread), reports.fraction(slow_share), reports.positive(slow_shift)
    )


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
        (
            "--normal-spread",
            reports.positive,
            NORMAL_SPREAD,
            "SD of the normal part of a repetition's log ratio",
        ),
        ("--gap", reports.positive, GAP, "gap the tests of records 4 and 8 look for"),
        ("--repetitions", whole, REPETITIONS, "repetitions of records 4 and 8"),
        ("--fewer-repetitions", whole, FEWER_REPETITIONS, "the smaller count of record 8"),
        (
            "--sign-spread",
            reports.positive,
            SIGN_SPREAD,
            "normal spread of record 4's sign-test row",
        ),
        ("--sign-repetitions", whole, SIGN_REPETITIONS, "repetitions of record 4's sign-test row"),
        ("--low-floor", reports.fraction, LOW_FLOOR, "lower floor of record 1"),
        ("--high-floor", reports.fraction, HIGH_FLOOR, "higher floor of record 1"),
        ("--noisy-spread", reports.positive, NOISY_SPREAD, "noisy normal spread of record 1"),
        ("--floor-gap", reports.positive, FLOOR_GAP, "gap of record 1"),
        ("--contenders", whole, CONTENDERS, "contenders of record 5"),
        ("--group-repetitions", whole, GROUP_REPETITIONS, "repetitions of record 5"),
    ]
    for flag, kind, default, text in flags:
        arguments.add_argument(
            flag, type=kind, default=default, help=f"{text} (default: %(default)s)"
        )
    arguments.add_argument(
        "--point",
        action="append",
        type=point,
        help=(
            "a grid point of record 5 as normal part,slow share,slow shift; repeat for several"
            " (default: the grid read from the committed A/A outputs)"
        ),
    )
    arguments.add_argument(
        "--table",
        action="append",
        choices=TABLES,
        help="print this record's table; repeat for several (default: every table)",
    )
    arguments.add_argument(
        "reports",
        nargs="*",
        type=Path,
        metavar="report",
        help="an A/A repset JSON report the resampled table draws from; none leaves it out",
    )
    return arguments


def main(argv: Sequence[str] | None = None) -> int:
    """Prints the tables of records 1, 4, 5 and 8, or of those `--table` names, in that order.

    The resampled table follows them when reports are passed and `--table` does not leave it out.

    Args:
        argv: The command's arguments, or `None` for the process's own.

    Returns:
        0 when every table printed; 2 when a report cannot be read, is not a repset report or is of
        an interrupted run, when no repetition holds both contenders of a body, or when no body on a
        runtime ran two or more repetitions of both contenders, with the error on stderr.

    Raises:
        SystemExit: With status 0 after `--help`, and with status 2 when argparse rejects the
            arguments, an unknown `--table` name among them.
    """
    return reports.run(_parser(), _report, argv)


if __name__ == "__main__":
    sys.exit(main())
