import importlib.util
import json
import math
import random
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
FIXTURE = ROOT / "tests" / "fixtures" / "signed-rank.json"


def _generator():
    """The fixtures generator, loaded from its path: its hyphenated name cannot be imported."""
    spec = importlib.util.spec_from_file_location(
        "signed_rank_fixtures", ROOT / "scripts" / "signed-rank-fixtures.py"
    )
    assert spec is not None
    assert spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_main_when_given_an_output_path_does_write_the_committed_fixture(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    out = tmp_path / "signed-rank.json"
    monkeypatch.setattr("sys.argv", ["signed-rank-fixtures.py", str(out)])

    _generator().main()

    assert json.loads(out.read_text()) == json.loads(FIXTURE.read_text())


@pytest.mark.parametrize("name", ["_sin", "_cos", "_log"])
def test_main_when_the_math_library_rounds_differently_does_write_the_committed_fixture(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, name: str
):
    exact = getattr(random, name)

    def one_ulp_up(x: float) -> float:
        return math.nextafter(exact(x), math.inf)

    monkeypatch.setattr(random, name, one_ulp_up)
    out = tmp_path / "signed-rank.json"
    monkeypatch.setattr("sys.argv", ["signed-rank-fixtures.py", str(out)])

    _generator().main()

    assert json.loads(out.read_text()) == json.loads(FIXTURE.read_text())


def test_scipy_untied_p_when_no_ranks_sum_to_c_does_raise():
    generator = _generator()

    with pytest.raises(ValueError, match=r"\b7\b.*\b3\b"):
        generator.scipy_untied_p(3, 7)
