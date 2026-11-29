"""Background worker that pushes confirmed records to the school portal.
The queue lives in Postgres, so nothing is lost if the portal is down."""

import asyncio
import logging

import httpx

from . import db
from .config import settings

log = logging.getLogger("classvoice.sync")
_lock = asyncio.Lock()


async def process_queue() -> dict:
    if _lock.locked():
        return {"skipped": True}
    synced = failed = 0
    async with _lock:
        items = await db.fetch(
            "SELECT * FROM sync_queue WHERE status = 'pending' AND attempts < %s ORDER BY id LIMIT 20",
            settings.portal_sync_max_attempts,
        )
        async with httpx.AsyncClient(timeout=10) as client:
            for item in items:
                try:
                    res = await client.post(
                        settings.sync_url,
                        headers={"Authorization": f"Bearer {settings.portal_api_token}"},
                        json={"source_ref": str(item["draft_id"]), "type": item["type"], "payload": item["payload"]},
                    )
                    res.raise_for_status()
                    await db.execute(
                        "UPDATE sync_queue SET status = 'synced', synced_at = now(), attempts = attempts + 1, last_error = NULL WHERE id = %s",
                        item["id"],
                    )
                    synced += 1
                except Exception as exc:  # network or portal error: retry later
                    await db.execute(
                        """UPDATE sync_queue SET attempts = attempts + 1, last_error = %s,
                             status = CASE WHEN attempts + 1 >= %s THEN 'failed' ELSE 'pending' END WHERE id = %s""",
                        str(exc)[:500], settings.portal_sync_max_attempts, item["id"],
                    )
                    failed += 1
    return {"synced": synced, "failed": failed}


async def retry_failed() -> None:
    await db.execute("UPDATE sync_queue SET status = 'pending', attempts = 0 WHERE status = 'failed'")


async def status() -> list[dict]:
    return await db.fetch(
        """SELECT q.id, q.type, q.status, q.attempts, q.last_error, q.created_at, q.synced_at, d.summary
           FROM sync_queue q LEFT JOIN drafts d ON d.id = q.draft_id ORDER BY q.id DESC LIMIT 50"""
    )


async def run_worker() -> None:
    while True:
        await asyncio.sleep(settings.portal_sync_interval_seconds)
        try:
            await process_queue()
        except Exception:
            log.exception("sync failed")
