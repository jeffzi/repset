import importlib.util
import json
from pathlib import Path
from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from types import ModuleType

    import pytest

ROOT = Path(__file__).resolve().parents[2]
FIXTURE = ROOT / "tests" / "fixtures" / "signed-rank.json"


def _generator() -> ModuleType:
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
