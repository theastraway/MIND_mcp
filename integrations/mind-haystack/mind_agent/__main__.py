"""python -m mind_agent "your message" -- one turn with the MIND memory agent."""

import sys

from haystack.dataclasses import ChatMessage

from .agent import build_agent
from .agent import mind_toolset


def main() -> int:
    prompt = " ".join(sys.argv[1:]) or "What do you remember about me?"
    toolset = mind_toolset()
    try:
        result = build_agent(toolset).run(messages=[ChatMessage.from_user(prompt)])
        print(result["last_message"].text)
    finally:
        toolset.close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
