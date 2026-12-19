"""Checks on render.yaml. PyYAML comes with uvicorn[standard]; skip if it is ever missing."""
from pathlib import Path

import pytest

yaml = pytest.importorskip("yaml")
ROOT = Path(__file__).resolve().parents[2]
SECRETS = {"APP_PIN", "SESSION_SECRET", "DATABASE_URL", "GEMINI_API_KEY"}


def test_render_yaml_has_no_secret_values():
    service = yaml.safe_load((ROOT / "render.yaml").read_text())["services"][0]
    env = {item["key"]: item for item in service["envVars"]}
    assert SECRETS <= env.keys()
    for name in SECRETS:
        assert "value" not in env[name], f"{name} must not have a value in render.yaml"
    assert service["plan"] == "free"
    assert service["healthCheckPath"] == "/api/health"
    assert "$PORT" in service["startCommand"]
