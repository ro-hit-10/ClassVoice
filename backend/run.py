"""Local development launcher: `python backend/run.py` (from the project root, inside the venv).

psycopg's async driver needs a selector event loop, which is not the default
on Windows, so the server is started on one explicitly. Docker uses uvicorn directly.
"""

import asyncio
import sys
from pathlib import Path

import uvicorn

sys.path.insert(0, str(Path(__file__).parent))

from app.config import settings  # noqa: E402


def main() -> None:
    server = uvicorn.Server(uvicorn.Config("app.main:app", host="127.0.0.1", port=settings.port, reload=False))
    if sys.platform == "win32":
        asyncio.run(server.serve(), loop_factory=asyncio.SelectorEventLoop)
    else:
        asyncio.run(server.serve())


if __name__ == "__main__":
    main()
