"""python -m mind_agent "your message" -- one turn with the MIND memory agent."""

import sys

from .agent import build_agent
from .agent import mind_tools


def main() -> int:
    prompt = " ".join(sys.argv[1:]) or "What do you remember about me?"
    with mind_tools() as tools:
        print(build_agent(tools).run(prompt))
    return 0


if __name__ == "__main__":
    sys.exit(main())
