"""Demo school portal: a stand-in for the official education portal until
schools or authorities grant API access. It receives records over an
authenticated API, as a real integration would, and streams them live to
the portal page, which fills its forms on screen."""

import asyncio
import json

from fastapi import APIRouter, Header, HTTPException, Request
from fastapi.responses import StreamingResponse

from . import db
from .config import settings
from .db import jsonb

router = APIRouter()
_listeners: set[asyncio.Queue] = set()


def _broadcast(event: str, data) -> None:
    message = f"event: {event}\ndata: {json.dumps(data, default=str, ensure_ascii=False)}\n\n"
    for q in list(_listeners):
        q.put_nowait(message)


@router.post("/records")
async def receive(request: Request, authorization: str | None = Header(default=None)):
    if authorization != f"Bearer {settings.portal_api_token}":
        raise HTTPException(401, "Invalid portal token")
    body = await request.json()
    if not all(body.get(k) for k in ("source_ref", "type", "payload")):
        raise HTTPException(400, "source_ref, type and payload are required")
    row = await db.fetchone(
        """INSERT INTO portal_records (source_ref, type, payload) VALUES (%s, %s, %s)
           ON CONFLICT (source_ref) DO UPDATE SET payload = EXCLUDED.payload RETURNING *""",
        str(body["source_ref"]), body["type"], jsonb(body["payload"]),
    )
    _broadcast("record", row)
    return {"ok": True, "id": row["id"]}


@router.get("/records")
async def records():
    return await db.fetch("SELECT * FROM portal_records ORDER BY id DESC LIMIT 100")


@router.delete("/records")
async def clear():
    await db.execute("DELETE FROM portal_records")
    _broadcast("reset", {})
    return {"ok": True}


@router.get("/stream")
async def stream(request: Request):
    queue: asyncio.Queue = asyncio.Queue()
    _listeners.add(queue)

    async def events():
        try:
            yield "event: hello\ndata: {}\n\n"
            while not await request.is_disconnected():
                try:
                    yield await asyncio.wait_for(queue.get(), timeout=25)
                except asyncio.TimeoutError:
                    yield ": ping\n\n"
        finally:
            _listeners.discard(queue)

    return StreamingResponse(events(), media_type="text/event-stream", headers={"Cache-Control": "no-cache"})
