"""Postgres connection pool, schema bootstrap and demo seed."""

import asyncio
import json
import logging
import random
from contextlib import asynccontextmanager
from datetime import datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

from psycopg.rows import dict_row
from psycopg.types.json import Jsonb
from psycopg.types.numeric import FloatLoader
from psycopg.types.string import TextLoader
from psycopg_pool import AsyncConnectionPool

from .config import settings

log = logging.getLogger("classvoice.db")
HERE = Path(__file__).parent

async def _configure(conn) -> None:
    # DATE as 'YYYY-MM-DD' strings and NUMERIC as floats: no timezone shifts,
    # and values serialise to JSON for the API and the agent unchanged.
    conn.adapters.register_loader("date", TextLoader)
    conn.adapters.register_loader("numeric", FloatLoader)


# Shared by the app and the LangGraph checkpointer. autocommit and
# prepare_threshold=0 are what the Postgres checkpointer requires.
pool = AsyncConnectionPool(
    conninfo=settings.database_url,
    open=False,
    min_size=1,
    max_size=10,
    configure=_configure,
    kwargs={"autocommit": True, "prepare_threshold": 0, "row_factory": dict_row},
)


async def fetch(sql: str, *params) -> list[dict]:
    async with pool.connection() as conn:
        cur = await conn.execute(sql, params or None)
        return await cur.fetchall() if cur.description else []


async def fetchone(sql: str, *params) -> dict | None:
    rows = await fetch(sql, *params)
    return rows[0] if rows else None


async def execute(sql: str, *params) -> None:
    async with pool.connection() as conn:
        await conn.execute(sql, params or None)


@asynccontextmanager
async def transaction():
    async with pool.connection() as conn:
        async with conn.transaction():
            yield conn


def jsonb(value) -> Jsonb:
    return Jsonb(value)


async def _wait_for_database(retries: int = 30) -> None:
    for attempt in range(1, retries + 1):
        try:
            await fetch("SELECT 1")
            return
        except Exception as exc:  # noqa: BLE001 - any connection error means "not up yet"
            log.info("waiting for database (%s/%s): %s", attempt, retries, exc)
            await asyncio.sleep(2)
    raise RuntimeError("Database not reachable. Check DATABASE_URL.")


async def _seed_demo_data() -> None:
    row = await fetchone("SELECT count(*)::int AS n FROM classes")
    if row["n"]:
        return
    seed = json.loads((HERE / "seed" / "demo.json").read_text(encoding="utf-8"))
    async with transaction() as conn:
        for key, value in seed.get("settings", {}).items():
            await conn.execute(
                "INSERT INTO settings (key, value) VALUES (%s, %s) ON CONFLICT (key) DO NOTHING", (key, Jsonb(value))
            )
        for s in seed.get("subjects", []):
            await conn.execute(
                "INSERT INTO subjects (name, aliases) VALUES (%s, %s) ON CONFLICT (name) DO NOTHING",
                (s["name"], s.get("aliases", [])),
            )
        for cls in seed.get("classes", []):
            cur = await conn.execute("INSERT INTO classes (name) VALUES (%s) RETURNING id", (cls["name"],))
            class_id = (await cur.fetchone())["id"]
            for i, name in enumerate(cls["students"], start=1):
                await conn.execute(
                    "INSERT INTO students (class_id, roll_no, name) VALUES (%s, %s, %s)", (class_id, i, name)
                )
    log.info("demo data seeded")


async def _seed_demo_extras() -> None:
    """Demo syllabus and a few weeks of past attendance and lessons, so insights,
    syllabus progress and "needs attention" have something to show. Only fills gaps."""
    seed = json.loads((HERE / "seed" / "demo.json").read_text(encoding="utf-8"))
    classes = {r["name"]: r["id"] for r in await fetch("SELECT id, name FROM classes")}
    subjects = {r["name"]: r["id"] for r in await fetch("SELECT id, name FROM subjects")}

    if not (await fetchone("SELECT count(*)::int AS n FROM syllabus"))["n"]:
        for y in seed.get("syllabus", []):
            if y["class"] in classes and y["subject"] in subjects:
                await execute(
                    """INSERT INTO syllabus (class_id, subject_id, units, start_date, target_date) VALUES (%s, %s, %s, %s, %s)
                       ON CONFLICT DO NOTHING""",
                    classes[y["class"]], subjects[y["subject"]], Jsonb(y["units"]), y["start"], y["target"],
                )

    history = seed.get("history")
    if not history or (await fetchone("SELECT count(*)::int AS n FROM lessons"))["n"]:
        return  # already seeded (or the teacher is using it for real); existing attendance is never overwritten
    tz_today = datetime.now(ZoneInfo(settings.app_timezone)).date()
    days, d = [], tz_today
    while len(days) < history["school_days"]:
        d -= timedelta(days=1)
        if d.weekday() != 6:  # Sunday is a holiday
            days.append(d)
    days.reverse()
    rng = random.Random(42)
    async with transaction() as conn:
        for cls_name, class_id in classes.items():
            chronic = set(history.get("chronic_absentees", {}).get(cls_name, []))
            students = await (await conn.execute(
                "SELECT id, roll_no FROM students WHERE class_id = %s AND active", (class_id,))).fetchall()
            for i, day in enumerate(days):
                recent = i >= len(days) - 4
                for s in students:
                    if s["roll_no"] in chronic:
                        status = "A" if recent or rng.random() < 0.35 else "P"
                    else:
                        status = "A" if rng.random() < history["absence_rate"] else "P"
                    await conn.execute(
                        "INSERT INTO attendance (student_id, date, status) VALUES (%s, %s, %s) ON CONFLICT DO NOTHING",
                        (s["id"], day.isoformat(), status),
                    )
        for key, count in history.get("lessons_done", {}).items():
            cls_name, subject = key.split("|")
            if cls_name not in classes or subject not in subjects:
                continue
            syl = next((y for y in seed.get("syllabus", []) if y["class"] == cls_name and y["subject"] == subject), None)
            for n in range(1, count + 1):
                day = days[min(len(days) - 1, (n * len(days)) // (count + 1))]
                title = syl["units"][n - 1] if syl and n <= len(syl["units"]) else f"Chapter {n}"
                await conn.execute(
                    """INSERT INTO lessons (class_id, subject_id, date, topic, units_completed)
                       VALUES (%s, %s, %s, %s, %s)""",
                    (classes[cls_name], subjects[subject], day.isoformat(), f"Completed: {title}", [n]),
                )
    log.info("demo history seeded")


async def init_database() -> None:
    await pool.open()
    await _wait_for_database()
    # Multi-statement script: must run unprepared (simple query protocol).
    async with pool.connection() as conn:
        await conn.execute((HERE / "schema.sql").read_text(encoding="utf-8"), prepare=False)
    if settings.seed_demo_data:
        await _seed_demo_data()
        await _seed_demo_extras()
    log.info("database ready")
