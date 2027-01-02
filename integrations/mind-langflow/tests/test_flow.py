"""Offline checks on the exported flow: it imports cleanly and never carries a key."""

import json
import pathlib
import re

ROOT = pathlib.Path(__file__).resolve().parent.parent
FLOWS = sorted((ROOT / "flows").glob("*.json"))


def test_flows_exist():
    assert FLOWS


def test_flow_shape():
    for path in FLOWS:
        flow = json.loads(path.read_text())
        nodes = {n["id"]: n["data"]["type"] for n in flow["data"]["nodes"]}
        assert "MCPTools" in nodes.values()
        for edge in flow["data"]["edges"]:
            assert edge["source"] in nodes and edge["target"] in nodes


def test_mcp_node_points_at_mind_by_name_only():
    for path in FLOWS:
        flow = json.loads(path.read_text())
        for n in flow["data"]["nodes"]:
            if n["data"]["type"] != "MCPTools":
                continue
            value = n["data"]["node"]["template"]["mcp_server"]["value"]
            assert value["name"] == "mind"
            assert not value.get("config"), "server config (and its key) must not ship in the flow"
            assert n["data"]["node"]["template"]["tool"]["value"] == "mind_remember"


def test_no_secrets_anywhere():
    pattern = re.compile(r"Bearer\s+\S+|mind_[A-Za-z0-9]{24,}")
    for path in [*FLOWS, *(ROOT / "verified").glob("*.json")]:
        assert not pattern.search(path.read_text()), path.name
