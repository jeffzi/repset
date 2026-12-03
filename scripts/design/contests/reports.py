"""Loads repset JSON reports into the processes the contest statistics read.

A two-contender contest's contenders each run one process per repetition. This module keeps, per
body, runtime and contender, each repetition's process median and its position in the repetition,
and pairs the two contenders' processes of one repetition. It also holds what the contest scripts
share around those pairs: their argument parsing, the table and percent formatting they print with,
and the run that turns a `ReportError` into exit status 2.
"""

import argparse
import gzip
import json
import math
import sys
import zlib
from collections import defaultdict
from collections.abc import Callable, Iterable, Iterator, Mapping, Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Any

REPORT_SCHEMA = 1
DEFAULT_REPETITIONS = 7
# A spread or an effect over a body's repetitions needs two or more of them.
MIN_REPETITIONS = 2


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


type Processes = dict[Cell, dict[Repetition, Process]]
type Paired = dict[tuple[str, str], list[Pair]]


def _not_a_report(path: Path, reason: str | None = None) -> ReportError:
    return ReportError(f"{path} is not a repset report" + (f": {reason}" if reason is not None else ""))


def _read(path: Path) -> bytes:
    try:
        content = path.read_bytes()
    except OSError as error:
        raise ReportError(f"cannot read {path}: {error.strerror}") from error
    if path.suffix != ".gz":
        return content
    try:
        return gzip.decompress(content)
    except (gzip.BadGzipFile, EOFError, zlib.error) as error:
        raise _not_a_report(path, f"it is not gzip ({error})") from error


def _results(path: Path) -> list[Any]:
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
        raise ReportError(f"{path} is an interrupted run: the stop signal ended it before every case ran")
    return document["results"]


def _whole(measurement: Mapping[str, Any], field: str) -> int:
    value = measurement[field]
    if isinstance(value, bool) or not isinstance(value, int):
        raise ValueError(f"a measurement's {field} {value!r} is not a whole number")
    return value


def _median(time: Mapping[str, Any]) -> float:
    median = time["stats"]["median"]
    is_number = isinstance(median, (int, float)) and not isinstance(median, bool)
    if not (is_number and math.isfinite(median) and median > 0):
        raise ValueError(f"a measurement's median {median!r} is not a finite number above 0")
    return median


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
            Repetition(index, _whole(measurement, "repetition")),
            Process(_median(time), _whole(measurement, "orderInRepetition")),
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
    """
    cells: defaultdict[Cell, dict[Repetition, Process]] = defaultdict(dict)
    for index, path in enumerate(paths):
        results = _results(path)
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
    return "n/a" if math.isnan(value) else f"{100 * value:.{digits}f} %"


def fraction(text: str) -> float:
    """An argument strictly between 0 and 1, for a level or a quantile.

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
        raise argparse.ArgumentTypeError(f"{text} is not between 0 and 1")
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
        raise argparse.ArgumentTypeError(f"{text} is not above 0")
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
        raise argparse.ArgumentTypeError(f"{text} is below {least}")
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


def parser(doc: str | None) -> argparse.ArgumentParser:
    """An argument parser taking one or more report paths, described by the first line of `doc`.

    Args:
        doc: The script's module docstring.

    Returns:
        The parser.
    """
    arguments = described(doc)
    arguments.add_argument(
        "reports", nargs="+", type=Path, metavar="report", help="a repset JSON report"
    )
    return arguments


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
        SystemExit: With status 2 when argparse rejects the arguments.
    """
    options = arguments.parse_args(argv)
    try:
        tables = list(report(options))
    except ReportError as error:
        print(f"{arguments.prog}: error: {error}", file=sys.stderr)
        return 2
    print("\n\n".join(tables))
    return 0


def require_pairs(cells: Processes, paths: Sequence[Path]) -> Paired:
    """Pairs the processes of each repetition both contenders of a two-contender body ran in `cells`.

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
        if len(names) != 2:
            continue
        a, b = (cells[Cell(body, runtime, name)] for name in names)
        shared = sorted(a.keys() & b.keys())
        if shared:
            paired[body, runtime] = [Pair(a[r], b[r]) for r in shared]
    if not paired:
        raise ReportError(
            "no repetition holds both contenders of a two-contender body in"
            f" {', '.join(map(str, paths))}"
        )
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


def too_few_repetitions(runtime: str) -> ReportError:
    """The error for a runtime where no body ran enough repetitions of both contenders.

    Args:
        runtime: The runtime the message names.

    Returns:
        The error, for the caller to raise.
    """
    return ReportError(f"no body on {runtime} ran two or more repetitions of both contenders")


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
        raise too_few_repetitions(runtime)
    return kept
