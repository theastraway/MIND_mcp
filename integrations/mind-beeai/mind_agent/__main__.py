"""python -m mind_agent "your message" -- one turn with the MIND memory agent."""

import asyncio
import sys

from .agent import build_agent
from .agent import mind_tools


async def run(prompt: str) -> str:
    async with mind_tools() as tools:
        output = await build_agent(tools).run(prompt)
        return output.last_message.text


def main() -> int:
    prompt = " ".join(sys.argv[1:]) or "What do you remember about me?"
    print(asyncio.run(run(prompt)))
    return 0


if __name__ == "__main__":
    sys.exit(main())
