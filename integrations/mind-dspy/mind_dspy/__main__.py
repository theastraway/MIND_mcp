"""python -m mind_dspy "Remember that I prefer window seats." """

import asyncio
import sys

import dspy

from .agent import build_agent
from .agent import default_lm
from .agent import mind_session
from .agent import mind_tools


async def ask(question: str) -> str:
    async with mind_session() as session:
        agent = build_agent(await mind_tools(session))
        with dspy.context(lm=default_lm()):
            return (await agent.acall(question=question)).answer


def main() -> int:
    if len(sys.argv) < 2:
        print(__doc__)
        return 2
    print(asyncio.run(ask(" ".join(sys.argv[1:]))))
    return 0


if __name__ == "__main__":
    sys.exit(main())
