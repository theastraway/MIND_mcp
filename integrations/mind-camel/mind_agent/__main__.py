"""python -m mind_agent "Remember that I prefer window seats." """

from __future__ import annotations

import sys

from .agent import build_agent
from .agent import mind_toolkit


def main(argv: list[str]) -> int:
    prompt = " ".join(argv).strip()
    if not prompt:
        print('usage: python -m mind_agent "<message>"', file=sys.stderr)
        return 2
    with mind_toolkit() as toolkit:
        response = build_agent(toolkit).step(prompt)
    for call in response.info.get("tool_calls", []):
        print(f"[tool] {call.tool_name}")
    print(response.msgs[0].content if response.msgs else "")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
