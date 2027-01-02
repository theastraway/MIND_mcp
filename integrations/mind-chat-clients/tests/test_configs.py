"""Offline checks: every config snippet in this repo parses and has the shape its client expects."""
import json
import pathlib
import re

import yaml

ROOT = pathlib.Path(__file__).resolve().parent.parent
MIND_URL = "https://m-i-n-d.ai/mcp"
MEMORY_TOOLS = {"mind_query", "mind_remember", "mind_context"}
KEY_PATTERN = re.compile(r"mind_[A-Za-z0-9]{20,}")


def load_json(rel):
    return json.loads((ROOT / rel).read_text())


def load_yaml(rel):
    return yaml.safe_load((ROOT / rel).read_text())


def test_librechat_shared_key():
    cfg = load_yaml("librechat/librechat.yaml")
    assert cfg["version"] == "1.3.19"
    mind = cfg["mcpServers"]["mind"]
    assert mind["type"] == "streamable-http"
    assert mind["url"] == MIND_URL
    assert mind["headers"]["X-API-Key"] == "${MIND_API_KEY}"
    # Without this LibreChat detects OAuth from the 401 probe and never sends the key.
    assert mind["requiresOAuth"] is False
    assert set(mind["toolFilter"]["include"]) == MEMORY_TOOLS


def test_librechat_per_user():
    mind = load_yaml("librechat/librechat-per-user.yaml")["mcpServers"]["mind"]
    assert mind["headers"]["X-API-Key"] == "{{MIND_API_KEY}}"
    var = mind["customUserVars"]["MIND_API_KEY"]
    assert var["title"] and var["description"]
    assert mind["requiresOAuth"] is False


def test_librechat_override_mounts_yaml():
    vols = load_yaml("librechat/docker-compose.override.yml")["services"]["api"]["volumes"]
    assert any(v["target"] == "/app/librechat.yaml" for v in vols)


def test_anythingllm_configs():
    for rel in ("anythingllm/anythingllm_mcp_servers.json", "anythingllm/anythingllm_mcp_servers.all-tools.json"):
        mind = load_json(rel)["mcpServers"]["mind"]
        # No type means SSE in AnythingLLM, which fails against MIND.
        assert mind["type"] in ("streamable", "http")
        assert mind["url"] == MIND_URL
        assert "X-API-Key" in mind["headers"]
        assert mind["anythingllm"]["autoStart"] is True


def test_anythingllm_suppressed_tools_keep_memory_core():
    suppressed = load_json("anythingllm/anythingllm_mcp_servers.json")["mcpServers"]["mind"]["anythingllm"][
        "suppressedTools"
    ]
    assert not MEMORY_TOOLS & set(suppressed)
    assert len(suppressed) == len(set(suppressed))
    assert all(name.startswith("mind_") for name in suppressed)


def test_cherry_studio_import_shape():
    servers = load_json("cherry-studio/mind.json")["mcpServers"]
    mind = servers["MIND"]
    assert mind["type"] == "streamableHttp"
    assert mind["url"] == MIND_URL
    assert mind["headers"]["Authorization"].startswith("Bearer ")


def test_jan_config_shape():
    mind = load_json("jan/mcp_config.json")["mcpServers"]["mind"]
    # Jan treats "http" and "sse" as remote; anything else needs command/args.
    assert mind["type"] == "http"
    assert mind["url"] == MIND_URL
    assert mind["headers"]["Authorization"].startswith("Bearer ")
    assert mind["active"] is True


def test_no_real_keys_committed():
    for path in ROOT.rglob("*"):
        if path.is_file() and path.suffix in {".json", ".yaml", ".yml", ".md", ".py"} and ".git" not in path.parts:
            assert not KEY_PATTERN.search(path.read_text()), f"possible real MIND key in {path}"
