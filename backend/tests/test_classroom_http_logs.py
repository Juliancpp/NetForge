import importlib.util
import logging
from pathlib import Path
from types import ModuleType

import pytest


def load_classroom_apps(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> ModuleType:
    monkeypatch.setenv("NETFORGE_ADMIN_TOKEN", "test-admin-token")
    monkeypatch.setenv("NETFORGE_CLASSROOM_CODE", "test-classroom-code")
    monkeypatch.setenv("NETFORGE_CLASSROOM_ORIGIN", "http://127.0.0.1:5173")
    monkeypatch.setenv("NETFORGE_CLASSROOM_DATA_DIR", str(tmp_path))
    module_path = Path(__file__).parents[2] / "scripts" / "classroom_apps.py"
    spec = importlib.util.spec_from_file_location("classroom_apps_for_test", module_path)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def access_record(method: str, path: str, status_code: int) -> logging.LogRecord:
    return logging.LogRecord(
        "uvicorn.access",
        logging.INFO,
        "",
        0,
        '%s - "%s %s HTTP/%s" %d',
        ("127.0.0.1:12345", method, path, "1.1", status_code),
        None,
    )


def test_http_log_modes_preserve_their_filtering_contract(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    classroom_apps = load_classroom_apps(monkeypatch, tmp_path)
    quiet = classroom_apps.ClassroomHttpAccessFilter("quiet")
    full = classroom_apps.ClassroomHttpAccessFilter("full")
    errors_only = classroom_apps.ClassroomHttpAccessFilter("errors-only")

    routine_poll = access_record("GET", "/api/v1/metrics?window=60", 200)
    error = access_record("GET", "/api/v1/metrics", 503)
    mutation = access_record("POST", "/api/v1/faults", 201)
    connection = access_record("GET", "/ws", 101)
    lifecycle = logging.LogRecord(
        "uvicorn.error", logging.INFO, "", 0, "Application startup complete.", (), None
    )

    assert not quiet.filter(routine_poll)
    assert quiet.filter(error)
    assert quiet.filter(mutation)
    assert quiet.filter(connection)
    assert quiet.filter(lifecycle)

    assert full.filter(routine_poll)
    assert full.filter(mutation)
    assert not errors_only.filter(routine_poll)
    assert errors_only.filter(error)
    assert not errors_only.filter(mutation)
    assert not errors_only.filter(connection)
    assert errors_only.filter(lifecycle)
