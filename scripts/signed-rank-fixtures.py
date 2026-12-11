# A script directory on the import path, not a package: it holds no __init__.py.
# ruff: noqa: INP001
"""Writes tests/fixtures/signed-rank.json, the expected values tests/signed-rank.test.ts checks.

Each case holds its differences beside `p`, the two-sided exact signed-rank p value with zeros
dropped (the untied null rounded once and checked against scipy's exact `wilcoxon`, or an exact
`permutation_test` when magnitudes tie), `estimate`, the Hodges-Lehmann estimate, and `intervals`,
the exact interval at level 0.95. scipy has no Hodges-Lehmann estimate or interval, so both are
computed here from the Walsh averages, with the critical value from the untied null checked
against scipy.

There is one case per path the TypeScript code takes: untied, tied, with zeros, and past 53
differences. scipy's exact `wilcoxon` returns 0.0 for p values under about 1e-16 once n passes 53,
so the case past 53 keeps p above 1e-6.
"""

import json
import pathlib
import random
import statistics
import sys
from fractions import Fraction
from functools import cache
from typing import TypedDict

import numpy as np
from scipy import stats

LEVEL = 0.95
SCIPY_EXACT_MAX_N = 53
MIN_P_PAST_EXACT_MAX_N = 1e-6
SCIPY_AGREEMENT_RTOL = 1e-12


class Interval(TypedDict):
    """One exact Hodges-Lehmann interval, `[low, high]`, at confidence `level`."""

    level: float
    low: float
    high: float


class Case(TypedDict):
    """One fixture case: its differences and the expected p value, estimate and intervals."""

    name: str
    differences: list[float]
    p: float
    estimate: float
    intervals: list[Interval]


def walsh(d: list[float]) -> list[float]:
    """Returns the sorted Walsh averages (d[i] + d[j]) / 2 for i <= j."""
    return sorted((d[i] + d[j]) / 2 for i in range(len(d)) for j in range(i, len(d)))


@cache
def untied_counts(n: int) -> list[int]:
    """counts[t] = number of sign assignments of ranks 1..n whose positive rank sum is t."""
    counts = [1]
    for r in range(1, n + 1):
        nxt = counts + [0] * r
        for t, c in enumerate(counts):
            nxt[t + r] += c
        counts = nxt
    return counts


def untied_cdf(n: int, c: int) -> Fraction:
    """Returns P(positive rank sum <= c) under the untied null for n differences."""
    counts = untied_counts(n)
    return Fraction(sum(counts[: c + 1]), 2**n)


def scipy_untied_p(n: int, c: int) -> float:
    """Returns scipy's exact two-sided p for ranks 1..n whose negative rank sum is c.

    Args:
        n: The number of ranks.
        c: The negative rank sum.

    Returns:
        scipy's exact two-sided `wilcoxon` p value for those signed ranks.

    Raises:
        ValueError: When no subset of ranks 1..n sums to c.
    """
    values = list(range(1, n + 1))
    remaining = c
    for r in range(n, 0, -1):
        if r <= remaining:
            values[r - 1] = -r
            remaining -= r
    if remaining != 0:
        msg = f"{c} is not a sum of distinct ranks up to {n}"
        raise ValueError(msg)
    return float(stats.wilcoxon(values, method="exact").pvalue)


def critical(n: int, level: float) -> int:
    """Finds the exact Hodges-Lehmann interval's critical value from the untied null.

    Checks the untied tail at the critical value and the one below it against scipy's exact
    `wilcoxon`.

    Args:
        n: The number of differences.
        level: The confidence level, such as 0.95.

    Returns:
        The largest c whose two-sided untied tail stays within 1 - level, or 0 when no exact
        interval exists at this n and level.

    Raises:
        RuntimeError: When scipy's exact p value disagrees with the untied tail.
    """
    alpha = 1 - level
    found = 0
    for c in range(1, n * (n + 1) // 2 + 1):
        if 2 * untied_cdf(n, c - 1) <= alpha:
            found = c
        else:
            break
    if found:
        for c in (found - 1, found):
            ours = min(1.0, float(2 * untied_cdf(n, c)))
            theirs = scipy_untied_p(n, c)
            if abs(ours - theirs) > SCIPY_AGREEMENT_RTOL * theirs:
                msg = f"n = {n}, c = {c}: our p {ours} disagrees with scipy's {theirs}"
                raise RuntimeError(msg)
    return found


def p_value(d: list[float]) -> float:
    """Returns the two-sided exact signed-rank p value with zeros dropped.

    Distinct magnitudes use the untied null, summed as a fraction and rounded once, so the value
    is the correctly rounded p, checked against scipy's exact `wilcoxon`. scipy sums its tail in
    floats and can land one unit in the last place away. Tied magnitudes use an exact
    `permutation_test`.

    Args:
        d: The differences.

    Returns:
        The two-sided exact p value, or 1.0 when every difference is zero.

    Raises:
        RuntimeError: When n is past `SCIPY_EXACT_MAX_N` and scipy's p is not above
            `MIN_P_PAST_EXACT_MAX_N`, or when the untied p disagrees with scipy's.
    """
    nonzero = np.array([x for x in d if x != 0])
    if len(nonzero) == 0:
        return 1.0
    magnitudes = np.abs(nonzero)
    ranks = stats.rankdata(magnitudes)
    if len(np.unique(magnitudes)) == len(magnitudes):
        n = len(nonzero)
        theirs = float(stats.wilcoxon(nonzero, method="exact").pvalue)
        if n > SCIPY_EXACT_MAX_N and theirs <= MIN_P_PAST_EXACT_MAX_N:
            msg = f"scipy's exact p {theirs} at n = {n} is too small to trust"
            raise RuntimeError(msg)
        positive = int(ranks[nonzero > 0].sum())
        tail = untied_cdf(n, min(positive, n * (n + 1) // 2 - positive))
        ours = float(min(Fraction(1), 2 * tail))
        if abs(ours - theirs) > SCIPY_AGREEMENT_RTOL * theirs:
            msg = f"n = {n}: the untied p {ours} disagrees with scipy's {theirs}"
            raise RuntimeError(msg)
        return ours

    def statistic(x: np.ndarray, axis: int) -> np.ndarray:
        return np.sum(np.where(x > 0, ranks, 0), axis=axis)

    # scipy documents n_resamples=np.inf as the exact test; scipy-stubs types it as int only.
    result = stats.permutation_test(  # pyrefly: ignore[no-matching-overload]
        (nonzero,),
        statistic,
        permutation_type="samples",
        vectorized=True,
        n_resamples=np.inf,
        alternative="two-sided",
    )
    return float(result.pvalue)


def case(name: str, d: list[float]) -> Case:
    """Builds one fixture case: its p value, Hodges-Lehmann estimate and exact intervals.

    Args:
        name: The case's name.
        d: The case's differences.

    Returns:
        The case, with its interval at `LEVEL` when an exact one exists at this n.

    Raises:
        RuntimeError: When scipy's exact p value disagrees with the untied tail at a critical
            value, or when n is past `SCIPY_EXACT_MAX_N` and scipy's p is not above
            `MIN_P_PAST_EXACT_MAX_N`.
    """
    w = walsh(d)
    m = len(w)
    intervals: list[Interval] = []
    c = critical(len(d), LEVEL)
    if c:
        intervals.append({"level": LEVEL, "low": w[c - 1], "high": w[m - c]})
    return {
        "name": name,
        "differences": d,
        "p": p_value(d),
        "estimate": statistics.median(w),
        "intervals": intervals,
    }


def main() -> None:
    """Writes the fixture cases as JSON to the path in argv[1]."""
    out = sys.argv[1]
    # The fixed seed keeps the fixture cases the same from one run to the next.
    rng = random.Random(20261119)  # noqa: S311 - fixture data, not a secret

    # Each draw is the sum of 12 uniforms less 6, near normal with variance 1. It takes only
    # additions and multiplications, which round alike everywhere: `rng.gauss` calls the C
    # library's sin, cos and log, whose last bit differs between macOS and glibc.
    def draws(n: int, mean: float, sd: float = 0.05) -> list[float]:
        return [mean + sd * (sum(rng.random() for _ in range(12)) - 6) for _ in range(n)]

    def on_grid(values: list[float]) -> list[float]:
        return [round(round(v / 0.01) * 0.01, 2) for v in values]

    cases = [
        case("untied, n = 6", draws(6, 0.02)),
        case("ties, n = 10", on_grid(draws(10, 0.02, 0.03))),
        case("zeros, n = 12", [0.0, 0.0, 0.0, *draws(9, 0.03)]),
        case("untied, n = 54", draws(54, 0.01)),
    ]
    with pathlib.Path(out).open("w") as f:
        json.dump(
            {
                "generator": "scripts/signed-rank-fixtures.py",
                "cases": cases,
            },
            f,
        )


if __name__ == "__main__":
    main()
