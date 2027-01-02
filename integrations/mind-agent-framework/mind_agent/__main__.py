"""python -m mind_agent "your message" -- one turn with the MIND memory agent."""

import asyncio
import sys

from .agent import build_agent
from .agent import mind_tool


async def run(prompt: str) -> str:
    async with mind_tool() as mind:
        response = await build_agent(mind).run(prompt)
        return response.text


def main() -> int:
    prompt = " ".join(sys.argv[1:]) or "What do you remember about me?"
    print(asyncio.run(run(prompt)))
    return 0


if __name__ == "__main__":
    sys.exit(main())
