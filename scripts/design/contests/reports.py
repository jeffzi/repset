# A script directory on the import path, not a package: it holds no __init__.py.
# ruff: noqa: INP001
"""Loads repset JSON reports into the processes the contest statistics read.

A two-contender contest's contenders each run one process per repetition. This module keeps, per
body, runtime and contender, each repetition's process median and its position in the repetition,
and pairs the two contenders' processes of one repetition. It also reads each process's settled
calls per sample and the report's timer resolution, for the scripts that compare readings by
count. It also holds what the contest scripts share around those pairs: their argument parsing,
the table and percent formatting they print with, and the run that turns a `ReportError` into exit
status 2.
"""

import argparse
import gzip
import json
import math
import sys
import zlib
from collections import defaultdict
from contextlib import contextmanager
from dataclasses import dataclass
from pathlib import Path
from typing import TYPE_CHECKING, Any

import numpy as np
from scipy import stats

if TYPE_CHECKING:
    from collections.abc import (
        Callable,
        Collection,
        Generator,
        Iterable,
        Iterator,
        Mapping,
        Sequence,
    )

    from numpy.typing import NDArray

REPORT_SCHEMA = 1
DEFAULT_REPETITIONS = 7
# The two-sided level every contest test runs at.
ALPHA = 0.05
# A spread or an effect over a body's repetitions needs two or more of them.
MIN_REPETITIONS = 2
# A pair needs exactly two contenders.
PAIR = 2
# What a table prints where a statistic has no value.
NOT_AVAILABLE = "n/a"
# The signed-rank test needs two nonzero log ratios to rank.
MIN_NONZERO = 2


def _null_distribution(weights: NDArray[np.int64]) -> NDArray[np.float64]:
    mass = np.ones(1)
    for weight in weights:
        share = mass / 2
        mass = np.zeros(len(share) + weight)
        mass[: len(share)] = share
        mass[weight:] += share
    return mass


def signed_rank_p(log_ratios: NDArray[np.float64]) -> float:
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
    if len(nonzero) < MIN_NONZERO:
        return 1.0
    ranks = (2 * stats.rankdata(np.abs(nonzero))).astype(np.int64)
    observed = int(ranks[nonzero > 0].sum())
    mass = _null_distribution(ranks)
    lower = np.cumsum(mass[: observed + 1])[-1]
    upper = np.cumsum(mass[observed:])[-1]
    return float(min(1.0, 2 * min(lower, upper)))


class ReportError(Exception):
    """A file that is not a readable repset report, or reports that hold nothing to analyze."""


@dataclass(frozen=True, slots=True)
class Process:
    """One contender's process of a repetition: its median per call and its position in it."""

    median: float
    position: int


@dataclass(frozen=True, slots=True)
class Pair:
    """The processes of contenders `a` and `b` in one repetition."""

    a: Process
    b: Process

    @property
    def log_ratio(self) -> float:
        """The repetition's statistic, ln(median_b / median_a)."""
        return math.log(self.b.median / self.a.median)

    @property
    def second_over_first(self) -> float:
        """ln(median of the process that ran second / median of the one that ran first)."""
        first, second = (self.a, self.b) if self.a.position < self.b.position else (self.b, self.a)
        return math.log(second.median / first.median)


@dataclass(frozen=True, slots=True, order=True)
class Cell:
    """The processes of one contender of one body on one runtime."""

    body: str
    runtime: str
    contender: str


@dataclass(frozen=True, slots=True, order=True)
class Repetition:
    """A repetition: the index of its report among those loaded, and its number in that report."""

    report: int
    number: int


@dataclass(frozen=True, slots=True)
class SampledProcess:
    """A process's settled calls per sample, per-call median and timer resolution in ns."""

    calls: int
    median: float
    timer_resolution_ns: float


type Processes = dict[Cell, dict[Repetition, Process]]
type Paired = dict[tuple[str, str], list[Pair]]


def _not_a_report(path: Path, reason: str | None = None) -> ReportError:
    return ReportError(
        f"{path} is not a repset report" + (f": {reason}" if reason is not None else "")
    )


def _read(path: Path) -> bytes:
    try:
        content = path.read_bytes()
    except OSError as error:
        msg = f"cannot read {path}: {error.strerror}"
        raise ReportError(msg) from error
    if path.suffix != ".gz":
        return content
    try:
        return gzip.decompress(content)
    except (gzip.BadGzipFile, EOFError, zlib.error) as error:
        raise _not_a_report(path, f"it is not gzip ({error})") from error


def read_results(path: Path) -> list[Any]:
    """Reads the `results` of the report at `path`.

    Args:
        path: The report file; a path ending in `.gz` is read as a gzipped report.

    Returns:
        The report's results, as its JSON holds them.

    Raises:
        ReportError: The file cannot be read, is not a repset report, or is the report of an
            interrupted run.
    """
    return read_report(path)["results"]


def read_report(path: Path) -> dict[str, Any]:
    """Reads the report at `path`, for a script that reads more of it than its `results`.

    Args:
        path: The report file; a path ending in `.gz` is read as a gzipped report.

    Returns:
        The report, as its JSON holds it.

    Raises:
        ReportError: The file cannot be read, is not a repset report, or is the report of an
            interrupted run.
    """  # noqa: DOC501 - _not_a_report builds the ReportError the docstring names
    content = _read(path)
    try:
        document = json.loads(content.decode("utf8"))
    except ValueError as error:
        raise _not_a_report(path, "it is not JSON") from error
    if not (
        isinstance(document, dict)
        and document.get("schema") == REPORT_SCHEMA
        and isinstance(document.get("results"), list)
        and isinstance(document.get("contests"), list)
    ):
        raise _not_a_report(path)
    if document.get("interrupted"):
        msg = f"{path} is an interrupted run: the stop signal ended it before every case ran"
        raise ReportError(msg)
    return document


@contextmanager
def fields_of(path: Path) -> Generator[None]:
    """Reads the fields of the report at `path`, naming the file when one is missing or malformed.

    Args:
        path: The report file whose fields the block reads.

    Raises:
        ReportError: The block raised `KeyError` for a field a result lacks, or `TypeError` or
            `ValueError` for a field of the wrong type or out of range.
    """  # noqa: DOC501 - _not_a_report builds the ReportError the docstring names
    try:
        yield
    except KeyError as error:
        raise _not_a_report(path, f"a result lacks {error}") from error
    except (TypeError, ValueError) as error:
        raise _not_a_report(path, f"{error}") from error


def whole(value: object, field: str) -> int:
    """Checks that a measurement's field is a whole number.

    Args:
        value: The field's value as the report holds it.
        field: The field's name, which the error names.

    Returns:
        `value`.

    Raises:
        ValueError: `value` is not an integer; a boolean is not one.
    """
    if isinstance(value, bool) or not isinstance(value, int):
        msg = f"a measurement's {field} {value!r} is not a whole number"
        raise ValueError(msg)  # noqa: TRY004 - a report value of the wrong type is bad data, which callers catch as ValueError
    return value


def finite(value: object, name: str) -> float:
    """Checks that a value is a finite number.

    Args:
        value: The value as the report holds it.
        name: What the value is, which the error names.

    Returns:
        `value` as a float.

    Raises:
        ValueError: `value` is not an integer or a float, or is not finite; a boolean is not a
            number.
    """
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
        msg = f"{name} {value!r} is not a finite number"
        raise ValueError(msg)
    return float(value)


def above_zero(value: object, field: str) -> float:
    """Checks that a measurement's field is a finite number above 0.

    Args:
        value: The field's value as the report holds it.
        field: The field's name, which the error names.

    Returns:
        `value`.

    Raises:
        ValueError: `value` is not an integer or a float, is not finite, or is not above 0; a
            boolean is not a number.
    """
    is_number = isinstance(value, (int, float)) and not isinstance(value, bool)
    if not (is_number and math.isfinite(value) and value > 0):
        msg = f"a measurement's {field} {value!r} is not a finite number above 0"
        raise ValueError(msg)
    return value


def _median(time: Mapping[str, Any]) -> float:
    return above_zero(time["stats"]["median"], "median")


def _body(result: Mapping[str, Any]) -> str:
    params = result["params"]
    if not params:
        return result["name"]
    return f"{result['name']} {json.dumps(params, sort_keys=True, separators=(',', ':'))}"


def _processes(result: Mapping[str, Any], index: int) -> Iterator[tuple[Cell, Repetition, Process]]:
    contender = result["contender"]
    # The TypeScript reader drops a failed contender too; both must count the same contests.
    if contender is None or result.get("status") == "failed":
        return
    cell = Cell(_body(result), result["runtime"]["name"], contender)
    for measurement in result["measurements"]:
        time = measurement["time"]
        if measurement["repetition"] is None or time is None:
            continue
        yield (
            cell,
            Repetition(index, whole(measurement["repetition"], "repetition")),
            Process(_median(time), whole(measurement["orderInRepetition"], "orderInRepetition")),
        )


def load(paths: Sequence[Path]) -> Processes:
    """Reads the contest processes of `paths`.

    Results that are not a contest's contender, a failed contender's results, and measurements with
    no repetition or no time reading, are left out.

    Args:
        paths: The report files, read in order; a repetition is keyed by its report's index here. A
            path ending in `.gz` is read as a gzipped report.

    Returns:
        Per body, runtime and contender, each repetition's process.

    Raises:
        ReportError: A file cannot be read, is not a repset report, holds a median that is not a
            finite number above 0 or a repetition or position that is not a whole number, or is the
            report of an interrupted run.
    """  # noqa: DOC501 - _not_a_report builds the ReportError the docstring names
    cells: defaultdict[Cell, dict[Repetition, Process]] = defaultdict(dict)
    for index, path in enumerate(paths):
        results = read_results(path)
        try:
            for result in results:
                for cell, repetition, process in _processes(result, index):
                    cells[cell][repetition] = process
        except KeyError as error:
            raise _not_a_report(path, f"a result lacks {error}") from error
        except TypeError as error:
            raise _not_a_report(
                path, f"a result holds a value of the wrong type ({error})"
            ) from error
        except ValueError as error:
            raise _not_a_report(path, f"{error}") from error
    return dict(cells)


def _sampled(
    result: Mapping[str, Any], index: int, cells: Processes
) -> Iterator[tuple[Cell, SampledProcess]]:
    contender = result["contender"]
    if contender is None:
        return
    cell = Cell(_body(result), result["runtime"]["name"], contender)
    repetitions = cells.get(cell, {})
    for measurement in result["measurements"]:
        process = repetitions.get(Repetition(index, measurement["repetition"]))
        sampling = (measurement["time"] or {}).get("sampling")
        if process is not None and sampling is not None:
            yield (
                cell,
                SampledProcess(
                    whole(sampling["callsPerSample"], "callsPerSample"),
                    process.median,
                    above_zero(sampling["timerResolutionNs"], "timerResolutionNs"),
                ),
            )


def load_sampling(paths: Sequence[Path], cells: Processes) -> dict[Cell, list[SampledProcess]]:
    """Reads the calls per sample and timer resolution of the processes `load` read.

    Processes `cells` left out, and measurements with no `sampling`, are skipped.

    Args:
        paths: The report files `cells` was loaded from, in the same order.
        cells: The processes `load` read from `paths`.

    Returns:
        Per cell, its processes that carry their sampling.

    Raises:
        ReportError: A file cannot be read, is not a repset report, or is the report of an
            interrupted run; or a measurement's sampling lacks a field, holds calls per sample that
            are not a whole number, or a timer resolution that is not a finite number above 0.
    """  # noqa: DOC501 - _not_a_report builds the ReportError the docstring names
    sampled: defaultdict[Cell, list[SampledProcess]] = defaultdict(list)
    for index, path in enumerate(paths):
        try:
            for result in read_results(path):
                for cell, process in _sampled(result, index, cells):
                    sampled[cell].append(process)
        except (KeyError, TypeError) as error:
            msg = f"{path} holds a measurement whose sampling lacks {error}"
            raise ReportError(msg) from error
        except ValueError as error:
            raise _not_a_report(path, f"{error}") from error
    return dict(sampled)


def by_runtime[T](values: Mapping[tuple[str, str], T]) -> dict[str, dict[str, T]]:
    """Regroups values keyed by (body, runtime) as runtime, then body."""
    grouped: dict[str, dict[str, T]] = defaultdict(dict)
    for (body, runtime), value in values.items():
        grouped[runtime][body] = value
    return dict(grouped)


def table(title: str, header: Sequence[str], rows: Iterable[Sequence[str]]) -> str:
    """Formats `rows` under `header` in aligned columns, below `title`."""
    lines = [list(header), *(list(row) for row in rows)]
    widths = [max(len(line[column]) for line in lines) for column in range(len(header))]
    body = [
        "  ".join(text.ljust(width) for text, width in zip(line, widths, strict=True)).rstrip()
        for line in lines
    ]
    return "\n".join([title, *body])


def percent(value: float, digits: int = 2) -> str:
    """Formats a fraction as a percentage.

    Args:
        value: The fraction; NaN formats as "n/a".
        digits: The decimals shown.

    Returns:
        The percentage, such as "12.34 %", or "n/a".
    """
    return NOT_AVAILABLE if math.isnan(value) else f"{100 * value:.{digits}f} %"


def figure(value: float | None, spec: str) -> str:
    """Formats `value` with the format spec `spec`; `None` and NaN format as "n/a"."""
    if value is None or math.isnan(value):
        return NOT_AVAILABLE
    return format(value, spec)


def fraction(text: str) -> float:
    """An argument strictly between 0 and 1, for a share such as a `--point`'s slow share.

    Args:
        text: The argument as given.

    Returns:
        The value.

    Raises:
        ArgumentTypeError: When the value is not strictly between 0 and 1.
        ValueError: When `text` is not a number.
    """
    value = float(text)
    if not 0 < value < 1:
        msg = f"{text} is not between 0 and 1"
        raise argparse.ArgumentTypeError(msg)
    return value


def positive(text: str) -> float:
    """An argument above 0.

    Args:
        text: The argument as given.

    Returns:
        The value.

    Raises:
        ArgumentTypeError: When the value is not above 0.
        ValueError: When `text` is not a number.
    """
    value = float(text)
    if not value > 0:
        msg = f"{text} is not above 0"
        raise argparse.ArgumentTypeError(msg)
    return value


def at_least(text: str, least: int) -> int:
    """An integer argument of `least` or more.

    Args:
        text: The argument as given.
        least: The smallest value accepted.

    Returns:
        The value.

    Raises:
        ArgumentTypeError: When the value is below `least`.
        ValueError: When `text` is not an integer.
    """
    value = int(text)
    if value < least:
        msg = f"{text} is below {least}"
        raise argparse.ArgumentTypeError(msg)
    return value


def count(text: str) -> int:
    """An integer argument of 0 or more.

    Args:
        text: The argument as given.

    Returns:
        The value.

    Raises:
        ArgumentTypeError: When the value is below 0.
        ValueError: When `text` is not an integer.
    """
    return at_least(text, 0)


def described(doc: str | None) -> argparse.ArgumentParser:
    """An argument parser described by the first line of `doc`.

    Args:
        doc: The script's module docstring.

    Returns:
        The parser, with no arguments added.
    """
    return argparse.ArgumentParser(description=doc.splitlines()[0] if doc else None)


def parser(doc: str | None, tables: Collection[str]) -> argparse.ArgumentParser:
    """An argument parser taking report paths and `--table`, described by the first line of `doc`.

    Args:
        doc: The script's module docstring.
        tables: The names `--table` may take, in the order they print.

    Returns:
        The parser, taking one or more report paths and an optional `--table`.
    """
    arguments = described(doc)
    arguments.add_argument(
        "reports", nargs="+", type=Path, metavar="report", help="a repset JSON report"
    )
    arguments.add_argument("--table", choices=tables, help="print this table alone")
    return arguments


def build_tables[**P](
    tables: Mapping[str, Callable[P, str]], name: str | None, *args: P.args, **kwargs: P.kwargs
) -> Iterator[str]:
    """Builds the table `name` names, or every table of `tables` in order when `name` is `None`.

    Args:
        tables: Each table's builder, by name.
        name: The `--table` the user gave, or `None`.
        *args: The arguments every builder takes.
        **kwargs: The keyword arguments every builder takes.

    Yields:
        Each table's text, built as it is read.

    Raises:
        KeyError: `name` is not one of `tables`.
    """
    for table_name in [name] if name else tables:
        yield tables[table_name](*args, **kwargs)


def run(
    arguments: argparse.ArgumentParser,
    report: Callable[[argparse.Namespace], Iterable[str]],
    argv: Sequence[str] | None,
) -> int:
    """Parses `argv`, then prints the tables `report` returns, separated by blank lines.

    Args:
        arguments: The script's parser.
        report: Builds the tables from the parsed arguments.
        argv: The arguments, or `None` for the process's own.

    Returns:
        0 when every table printed, 2 when `report` raised `ReportError`, which goes to stderr.

    Raises:
        SystemExit: With status 0 after `--help`, and with status 2 when argparse rejects the
            arguments.
    """
    options = arguments.parse_args(argv)
    try:
        tables = list(report(options))
    except ReportError as error:
        sys.stderr.write(f"{arguments.prog}: error: {error}\n")
        return 2
    sys.stdout.write("\n\n".join(tables) + "\n")
    return 0


def require_pairs(cells: Processes, paths: Sequence[Path]) -> Paired:
    """Pairs the processes of each repetition both contenders of a two-contender body ran.

    A body's contenders pair in name order, so the first is `a` and the second `b`: the bench files
    name them that way (`a` before `b`, `base` before `slow`).

    Args:
        cells: Processes as `load` returns them.
        paths: The report files they came from, named when no pair is found.

    Returns:
        Per (body, runtime), the pairs in repetition order; a body with no shared repetition, or
        with other than two contenders, is left out.

    Raises:
        ReportError: No repetition holds both contenders of a two-contender body.
    """
    contenders: defaultdict[tuple[str, str], list[str]] = defaultdict(list)
    for cell in sorted(cells):
        contenders[cell.body, cell.runtime].append(cell.contender)
    paired: Paired = {}
    for (body, runtime), names in contenders.items():
        if len(names) != PAIR:
            continue
        a, b = (cells[Cell(body, runtime, name)] for name in names)
        shared = sorted(a.keys() & b.keys())
        if shared:
            paired[body, runtime] = [Pair(a[r], b[r]) for r in shared]
    if not paired:
        msg = (
            "no repetition holds both contenders of a two-contender body in"
            f" {', '.join(map(str, paths))}"
        )
        raise ReportError(msg)
    return paired


def load_pairs(paths: Sequence[Path]) -> Paired:
    """Reads the contest processes of `paths` and pairs them.

    Args:
        paths: The report files, as `load` takes them.

    Returns:
        Per (body, runtime), the pairs in repetition order.

    Raises:
        ReportError: A file cannot be read, is not a repset report, holds a median that is not a
            finite number above 0 or a repetition or position that is not a whole number, or is the
            report of an interrupted run; or no repetition holds both contenders of a two-contender
            body.
    """
    return require_pairs(load(paths), paths)


def repeated(runtime: str, bodies: Mapping[str, Sequence[Pair]]) -> dict[str, Sequence[Pair]]:
    """The bodies of one runtime that ran enough repetitions of both contenders.

    Args:
        runtime: The runtime the error names.
        bodies: Each body's pairs on that runtime.

    Returns:
        The bodies with `MIN_REPETITIONS` or more pairs, in the order given.

    Raises:
        ReportError: No body has `MIN_REPETITIONS` or more pairs.
    """
    kept = {body: pairs for body, pairs in bodies.items() if len(pairs) >= MIN_REPETITIONS}
    if not kept:
        msg = f"no body on {runtime} ran two or more repetitions of both contenders"
        raise ReportError(msg)
    return kept
