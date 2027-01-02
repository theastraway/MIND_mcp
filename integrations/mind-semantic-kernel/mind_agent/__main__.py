"""python -m mind_agent "your message" -- one turn with the MIND memory agent."""

import asyncio
import sys

from .agent import build_agent
from .agent import mind_plugin


async def run(prompt: str) -> str:
    async with mind_plugin() as mind:
        response = await build_agent(mind).get_response(messages=prompt)
        return str(response.content)


def main() -> int:
    prompt = " ".join(sys.argv[1:]) or "What do you remember about me?"
    print(asyncio.run(run(prompt)))
    return 0


if __name__ == "__main__":
    sys.exit(main())
