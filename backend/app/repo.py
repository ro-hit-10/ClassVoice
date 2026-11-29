"""Data access. Lookups are exact (case-insensitive): mapping what the teacher
said to a real class or subject is the agent's job, using the lists below."""

import uuid

from . import db
from .db import jsonb


PORTAL_TYPES = {"attendance", "marks", "achievement", "lesson", "remark"}  # "note" never leaves the school


class AppError(Exception):
    def __init__(self, status: int, message: str, code: str | None = None):
        super().__init__(message)
        self.status, self.message, self.code = status, message, code


def _key(text) -> str:
    return " ".join(str(text or "").split()).casefold()


# ---------- settings ----------
async def get_settings() -> dict:
    return {r["key"]: r["value"] for r in await db.fetch("SELECT key, value FROM settings")}


async def save_settings(values: dict) -> dict:
    for key, value in values.items():
        await db.execute(
            "INSERT INTO settings (key, value) VALUES (%s, %s) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value",
            key, jsonb(value),
        )
    return await get_settings()


# ---------- classes & students ----------
async def list_classes() -> list[dict]:
    return await db.fetch(
        """SELECT c.id, c.name, count(s.id) FILTER (WHERE s.active)::int AS student_count
           FROM classes c LEFT JOIN students s ON s.class_id = c.id
           GROUP BY c.id ORDER BY c.name"""
    )


async def find_class(name: str) -> dict | None:
    key = _key(name)
    return next((c for c in await list_classes() if _key(c["name"]) == key), None)


async def get_class(class_id: int) -> dict:
    cls = next((c for c in await list_classes() if c["id"] == class_id), None)
    if not cls:
        raise AppError(404, "Class not found")
    return cls


async def create_class(name: str) -> dict:
    name = (name or "").strip()
    if not name:
        raise AppError(400, "Class name is required")
    if await find_class(name):
        raise AppError(409, f"Class {name} already exists")
    return await db.fetchone("INSERT INTO classes (name) VALUES (%s) RETURNING id, name", name)


async def rename_class(class_id: int, name: str) -> dict:
    row = await db.fetchone("UPDATE classes SET name = %s WHERE id = %s RETURNING id, name", name.strip(), class_id)
    if not row:
        raise AppError(404, "Class not found")
    return row


async def delete_class(class_id: int) -> None:
    await db.execute("DELETE FROM classes WHERE id = %s", class_id)


async def get_roster(class_id: int) -> list[dict]:
    return await db.fetch(
        """SELECT id, roll_no, name, guardian_phone, support_needs
           FROM students WHERE class_id = %s AND active ORDER BY roll_no""", class_id
    )


async def get_student(class_id: int, roll_no: int) -> dict:
    row = await db.fetchone(
        """SELECT s.id, s.roll_no, s.name, s.guardian_phone, s.support_needs, s.class_id, c.name AS class_name
           FROM students s JOIN classes c ON c.id = s.class_id
           WHERE s.class_id = %s AND s.roll_no = %s AND s.active""", class_id, roll_no,
    )
    if not row:
        raise AppError(404, f"Roll {roll_no} is not in this class")
    return row


async def update_student(class_id: int, roll_no: int, values: dict) -> dict:
    student = await get_student(class_id, roll_no)
    fields = {k: (str(v).strip() or None) if v is not None else None
              for k, v in values.items() if k in ("name", "guardian_phone", "support_needs")}
    for key, value in fields.items():
        await db.execute(f"UPDATE students SET {key} = %s WHERE id = %s", value, student["id"])  # key is whitelisted
    return await get_student(class_id, roll_no)


async def upsert_students(class_id: int, students: list[dict]) -> None:
    async with db.transaction() as conn:
        for s in students:
            roll = s.get("roll_no")
            if not isinstance(roll, int) or roll < 1:
                raise AppError(400, f"Invalid roll number: {roll}")
            await conn.execute(
                """INSERT INTO students (class_id, roll_no, name, guardian_phone, active) VALUES (%s, %s, %s, %s, true)
                   ON CONFLICT (class_id, roll_no) DO UPDATE SET name = EXCLUDED.name, active = true,
                     guardian_phone = COALESCE(EXCLUDED.guardian_phone, students.guardian_phone)""",
                (class_id, roll, (s.get("name") or "").strip() or None, (s.get("guardian_phone") or "").strip() or None),
            )


async def remove_student(class_id: int, roll_no: int) -> None:
    await db.execute("UPDATE students SET active = false WHERE class_id = %s AND roll_no = %s", class_id, roll_no)


# ---------- subjects & assessments ----------
async def list_subjects() -> list[dict]:
    return await db.fetch("SELECT id, name, aliases FROM subjects ORDER BY name")


async def find_subject(name: str) -> dict | None:
    key = _key(name)
    for s in await list_subjects():
        if key in {_key(n) for n in [s["name"], *(s["aliases"] or [])]}:
            return s
    return None


async def create_subject(name: str, aliases: list[str]) -> dict:
    return await db.fetchone(
        """INSERT INTO subjects (name, aliases) VALUES (%s, %s)
           ON CONFLICT (name) DO UPDATE SET aliases = EXCLUDED.aliases RETURNING id, name, aliases""",
        name.strip(), aliases,
    )


async def delete_subject(subject_id: int) -> None:
    await db.execute("DELETE FROM subjects WHERE id = %s", subject_id)


async def list_assessments(class_id: int | None = None) -> list[dict]:
    return await db.fetch(
        """SELECT a.id, a.name, a.max_marks, a.held_on, s.name AS subject, c.name AS class_name,
                  count(m.id)::int AS entries
           FROM assessments a
           JOIN subjects s ON s.id = a.subject_id
           JOIN classes c ON c.id = a.class_id
           LEFT JOIN marks m ON m.assessment_id = a.id
           WHERE (%s::int IS NULL OR a.class_id = %s::int)
           GROUP BY a.id, s.name, c.name
           ORDER BY a.held_on DESC, a.id DESC""",
        class_id, class_id,
    )


async def find_assessment(class_id: int, subject_id: int, test_name: str) -> dict | None:
    rows = await db.fetch(
        "SELECT * FROM assessments WHERE class_id = %s AND subject_id = %s ORDER BY held_on DESC, id DESC",
        class_id, subject_id,
    )
    key = _key(test_name)
    return next((a for a in rows if _key(a["name"]) == key), None)


async def marks_sheet(assessment_id: int) -> dict:
    assessment = await db.fetchone(
        """SELECT a.*, s.name AS subject, c.name AS class_name FROM assessments a
           JOIN subjects s ON s.id = a.subject_id JOIN classes c ON c.id = a.class_id WHERE a.id = %s""",
        assessment_id,
    )
    if not assessment:
        raise AppError(404, "Assessment not found")
    rows = await db.fetch(
        """SELECT st.roll_no, st.name, m.marks, m.absent
           FROM students st LEFT JOIN marks m ON m.student_id = st.id AND m.assessment_id = %s
           WHERE st.class_id = %s AND st.active ORDER BY st.roll_no""",
        assessment_id, assessment["class_id"],
    )
    return {"assessment": assessment, "rows": rows}


# ---------- drafts ----------
async def create_draft(*, session_id: str, type: str, payload: dict, summary: dict, transcript: str | None,
                       dedupe_key: str | None = None, replaces: list[str] | None = None) -> dict:
    """Creates a waiting draft. Several drafts can wait at once; a draft for the same record
    (same dedupe_key, e.g. the same class and date) or one named in `replaces` is superseded.
    Returns the draft with "_superseded": ids of drafts it replaced."""
    draft_id = str(uuid.uuid4())
    superseded = await db.fetch(
        """UPDATE drafts SET status = 'superseded', decided_at = now()
           WHERE session_id = %s AND status = 'pending'
             AND ((%s::text IS NOT NULL AND dedupe_key = %s::text) OR id::text = ANY(%s::text[]))
           RETURNING id""",
        session_id, dedupe_key, dedupe_key, replaces or [],
    )
    await db.execute(
        """INSERT INTO drafts (id, session_id, type, payload, summary, transcript, dedupe_key)
           VALUES (%s, %s, %s, %s, %s, %s, %s)""",
        draft_id, session_id, type, jsonb(payload), jsonb(summary), transcript, dedupe_key,
    )
    draft = await get_draft(draft_id)
    return {**draft, "_superseded": [str(r["id"]) for r in superseded]}


async def get_draft(draft_id: str) -> dict | None:
    return await db.fetchone("SELECT * FROM drafts WHERE id = %s", draft_id)


async def get_drafts(ids: list[str]) -> list[dict]:
    if not ids:
        return []
    rows = await db.fetch("SELECT * FROM drafts WHERE id::text = ANY(%s::text[])", list(ids))
    order = {i: n for n, i in enumerate(ids)}
    return sorted(rows, key=lambda d: order.get(str(d["id"]), 0))


async def list_drafts(status: str | None, limit: int = 50) -> list[dict]:
    return await db.fetch(
        "SELECT * FROM drafts WHERE (%s::text IS NULL OR status = %s::text) ORDER BY created_at DESC LIMIT %s",
        status, status, limit,
    )


async def cancel_draft(draft_id: str) -> dict | None:
    return await db.fetchone(
        "UPDATE drafts SET status = 'cancelled', decided_at = now() WHERE id = %s AND status = 'pending' RETURNING *",
        draft_id,
    )


async def commit_draft(draft_id: str) -> dict:
    """Writes a confirmed draft into the official records and queues portal sync."""
    async with db.transaction() as conn:
        draft = await (await conn.execute("SELECT * FROM drafts WHERE id = %s FOR UPDATE", (draft_id,))).fetchone()
        if not draft:
            raise AppError(404, "Draft not found")
        if draft["status"] != "pending":
            raise AppError(409, f"Draft is already {draft['status']}")
        p = draft["payload"]

        if draft["type"] == "attendance":
            for r in p["records"]:
                await conn.execute(
                    """INSERT INTO attendance (student_id, date, status, draft_id) VALUES (%s, %s, %s, %s)
                       ON CONFLICT (student_id, date) DO UPDATE
                       SET status = EXCLUDED.status, draft_id = EXCLUDED.draft_id, updated_at = now()""",
                    (r["student_id"], p["date"], r["status"], draft_id),
                )
        elif draft["type"] == "marks":
            if not p.get("assessment_id"):
                cur = await conn.execute(
                    """INSERT INTO assessments (class_id, subject_id, name, max_marks, held_on)
                       VALUES (%s, %s, %s, %s, %s)
                       ON CONFLICT (class_id, subject_id, name, held_on) DO UPDATE SET max_marks = EXCLUDED.max_marks
                       RETURNING id""",
                    (p["class_id"], p["subject_id"], p["test_name"], p["max_marks"], p["date"]),
                )
                p["assessment_id"] = (await cur.fetchone())["id"]
            for e in p["entries"]:
                await conn.execute(
                    """INSERT INTO marks (assessment_id, student_id, marks, absent, draft_id)
                       VALUES (%s, %s, %s, %s, %s)
                       ON CONFLICT (assessment_id, student_id) DO UPDATE
                       SET marks = EXCLUDED.marks, absent = EXCLUDED.absent, draft_id = EXCLUDED.draft_id, updated_at = now()""",
                    (p["assessment_id"], e["student_id"], None if e["absent"] else e["marks"], e["absent"], draft_id),
                )
        elif draft["type"] == "achievement":
            await conn.execute(
                """INSERT INTO achievements (date, text, category, class_id, students_count, draft_id)
                   VALUES (%s, %s, %s, %s, %s, %s)""",
                (p["date"], p["text"], p["category"], p.get("class_id"), p.get("students_count"), draft_id),
            )
        elif draft["type"] == "note":
            for student_id in p["student_ids"]:
                await conn.execute(
                    "INSERT INTO student_notes (student_id, date, text, area, draft_id) VALUES (%s, %s, %s, %s, %s)",
                    (student_id, p["date"], p["text"], p["area"], draft_id),
                )
        elif draft["type"] == "remark":
            await conn.execute(
                """INSERT INTO remarks (student_id, term, text) VALUES (%s, %s, %s)
                   ON CONFLICT (student_id, term) DO UPDATE SET text = EXCLUDED.text, updated_at = now()""",
                (p["student_id"], p["term"], p["text"]),
            )
        elif draft["type"] == "lesson":
            await conn.execute(
                """INSERT INTO lessons (class_id, subject_id, date, topic, units_completed, draft_id)
                   VALUES (%s, %s, %s, %s, %s, %s)""",
                (p["class_id"], p.get("subject_id"), p["date"], p["topic"], p.get("units_completed") or [], draft_id),
            )

        updated = await (await conn.execute(
            "UPDATE drafts SET status = 'committed', decided_at = now(), payload = %s WHERE id = %s RETURNING *",
            (jsonb(p), draft_id),
        )).fetchone()
        # Official records go to the school portal; private observations about a child stay here.
        if draft["type"] in PORTAL_TYPES:
            await conn.execute(
                "INSERT INTO sync_queue (draft_id, type, payload) VALUES (%s, %s, %s)",
                (draft_id, draft["type"], jsonb({**p, "summary": draft["summary"]})),
            )
        return updated


# ---------- record queries ----------
async def attendance_for_date(class_id: int, date: str) -> list[dict]:
    return await db.fetch(
        """SELECT s.roll_no, s.name, a.status
           FROM students s LEFT JOIN attendance a ON a.student_id = s.id AND a.date = %s
           WHERE s.class_id = %s AND s.active ORDER BY s.roll_no""",
        date, class_id,
    )


async def attendance_range(class_id: int, date_from: str, date_to: str) -> list[dict]:
    return await db.fetch(
        """SELECT s.roll_no, s.name, a.date, a.status
           FROM students s JOIN attendance a ON a.student_id = s.id
           WHERE s.class_id = %s AND a.date BETWEEN %s AND %s
           ORDER BY a.date, s.roll_no""",
        class_id, date_from, date_to,
    )


async def attendance_days(class_id: int, limit: int = 30) -> list[dict]:
    return await db.fetch(
        """SELECT a.date, count(*) FILTER (WHERE a.status = 'P')::int AS present,
                  count(*) FILTER (WHERE a.status = 'A')::int AS absent
           FROM attendance a JOIN students s ON s.id = a.student_id
           WHERE s.class_id = %s GROUP BY a.date ORDER BY a.date DESC LIMIT %s""",
        class_id, limit,
    )


async def list_achievements(date_from: str | None = None, date_to: str | None = None, limit: int = 500) -> list[dict]:
    return await db.fetch(
        """SELECT a.id, a.date, a.text, a.category, a.students_count, c.name AS class_name, a.created_at
           FROM achievements a LEFT JOIN classes c ON c.id = a.class_id
           WHERE (%s::date IS NULL OR a.date >= %s::date) AND (%s::date IS NULL OR a.date <= %s::date)
           ORDER BY a.date DESC, a.id DESC LIMIT %s""",
        date_from, date_from, date_to, date_to, limit,
    )


async def delete_achievement(achievement_id: int) -> None:
    await db.execute("DELETE FROM achievements WHERE id = %s", achievement_id)


async def dashboard_stats(today: str) -> dict:
    return await db.fetchone(
        """SELECT
             (SELECT count(*)::int FROM classes) AS classes,
             (SELECT count(*)::int FROM students WHERE active) AS students,
             (SELECT count(*)::int FROM attendance WHERE date = %s AND status = 'A') AS absent_today,
             (SELECT count(*)::int FROM marks) AS marks_entries,
             (SELECT count(*)::int FROM achievements) AS achievements,
             (SELECT count(*)::int FROM drafts WHERE status = 'pending') AS pending_drafts,
             (SELECT count(*)::int FROM drafts WHERE status = 'committed') AS voice_entries_saved,
             (SELECT count(*)::int FROM sync_queue WHERE status = 'pending') AS sync_pending,
             (SELECT count(*)::int FROM sync_queue WHERE status = 'synced') AS synced""",
        today,
    )


def public_draft(d: dict | None) -> dict | None:
    if not d:
        return None
    return {k: d[k] for k in ("id", "type", "status", "summary", "transcript", "created_at")} | {"id": str(d["id"])}


# ---------- student notes ----------
async def list_notes(class_id: int | None = None, student_id: int | None = None, limit: int = 200) -> list[dict]:
    return await db.fetch(
        """SELECT n.id, n.date, n.text, n.area, s.roll_no, s.name, c.name AS class_name, s.class_id
           FROM student_notes n JOIN students s ON s.id = n.student_id JOIN classes c ON c.id = s.class_id
           WHERE (%s::int IS NULL OR s.class_id = %s::int) AND (%s::int IS NULL OR s.id = %s::int)
           ORDER BY n.date DESC, n.id DESC LIMIT %s""",
        class_id, class_id, student_id, student_id, limit,
    )


async def delete_note(note_id: int) -> None:
    await db.execute("DELETE FROM student_notes WHERE id = %s", note_id)


# ---------- syllabus & lessons ----------
async def list_syllabus(class_id: int | None = None) -> list[dict]:
    return await db.fetch(
        """SELECT y.id, y.class_id, y.subject_id, y.units, y.start_date, y.target_date, s.name AS subject, c.name AS class_name
           FROM syllabus y JOIN subjects s ON s.id = y.subject_id JOIN classes c ON c.id = y.class_id
           WHERE (%s::int IS NULL OR y.class_id = %s::int) ORDER BY c.name, s.name""",
        class_id, class_id,
    )


async def get_syllabus(class_id: int, subject_id: int) -> dict | None:
    return await db.fetchone("SELECT * FROM syllabus WHERE class_id = %s AND subject_id = %s", class_id, subject_id)


async def save_syllabus(class_id: int, subject_id: int, units: list[str], start_date: str | None, target_date: str | None) -> dict:
    return await db.fetchone(
        """INSERT INTO syllabus (class_id, subject_id, units, start_date, target_date) VALUES (%s, %s, %s, %s, %s)
           ON CONFLICT (class_id, subject_id) DO UPDATE
           SET units = EXCLUDED.units, start_date = EXCLUDED.start_date, target_date = EXCLUDED.target_date
           RETURNING *""",
        class_id, subject_id, jsonb(units), start_date, target_date,
    )


async def delete_syllabus(syllabus_id: int) -> None:
    await db.execute("DELETE FROM syllabus WHERE id = %s", syllabus_id)


async def list_lessons(class_id: int | None = None, date_from: str | None = None, date_to: str | None = None,
                       limit: int = 200) -> list[dict]:
    return await db.fetch(
        """SELECT l.id, l.class_id, l.subject_id, l.date, l.topic, l.units_completed, s.name AS subject, c.name AS class_name
           FROM lessons l JOIN classes c ON c.id = l.class_id LEFT JOIN subjects s ON s.id = l.subject_id
           WHERE (%s::int IS NULL OR l.class_id = %s::int)
             AND (%s::date IS NULL OR l.date >= %s::date) AND (%s::date IS NULL OR l.date <= %s::date)
           ORDER BY l.date DESC, l.id DESC LIMIT %s""",
        class_id, class_id, date_from, date_from, date_to, date_to, limit,
    )


async def delete_lesson(lesson_id: int) -> None:
    await db.execute("DELETE FROM lessons WHERE id = %s", lesson_id)


# ---------- report-card remarks ----------
async def list_remarks(class_id: int, term: str) -> list[dict]:
    return await db.fetch(
        """SELECT s.roll_no, s.name, r.text, r.updated_at FROM students s
           LEFT JOIN remarks r ON r.student_id = s.id AND r.term = %s
           WHERE s.class_id = %s AND s.active ORDER BY s.roll_no""",
        term, class_id,
    )


async def save_remarks(class_id: int, term: str, items: list[dict]) -> None:
    roster = {s["roll_no"]: s["id"] for s in await get_roster(class_id)}
    async with db.transaction() as conn:
        for item in items:
            sid = roster.get(int(item.get("roll", 0) or 0))
            text = str(item.get("text") or "").strip()
            if not sid:
                continue
            if text:
                await conn.execute(
                    """INSERT INTO remarks (student_id, term, text) VALUES (%s, %s, %s)
                       ON CONFLICT (student_id, term) DO UPDATE SET text = EXCLUDED.text, updated_at = now()""",
                    (sid, term, text),
                )
            else:
                await conn.execute("DELETE FROM remarks WHERE student_id = %s AND term = %s", (sid, term))


# ---------- documents written by the assistant ----------
async def save_document(kind: str, title: str, body: str, language: str | None, meta: dict | None = None) -> dict:
    return await db.fetchone(
        "INSERT INTO documents (kind, title, body, language, meta) VALUES (%s, %s, %s, %s, %s) RETURNING *",
        kind, title, body, language, jsonb(meta or {}),
    )


async def list_documents(kind: str | None = None, limit: int = 50) -> list[dict]:
    return await db.fetch(
        """SELECT * FROM documents WHERE (%s::text IS NULL OR kind = %s::text) AND kind <> 'briefing'
           ORDER BY created_at DESC LIMIT %s""",
        kind, kind, limit,
    )


async def find_briefing(day: str, language: str) -> dict | None:
    return await db.fetchone(
        """SELECT * FROM documents WHERE kind = 'briefing' AND meta->>'date' = %s AND language = %s
           ORDER BY created_at DESC LIMIT 1""",
        day, language,
    )


async def delete_document(doc_id: int) -> None:
    await db.execute("DELETE FROM documents WHERE id = %s", doc_id)


# ---------- circulars & reminders ----------
async def save_circular(data: dict, filename: str | None, language: str | None) -> dict:
    async with db.transaction() as conn:
        circ = await (await conn.execute(
            """INSERT INTO circulars (filename, title, issued_by, summary, actions, data_requested, deadline, language)
               VALUES (%s, %s, %s, %s, %s, %s, %s, %s) RETURNING *""",
            (filename, data["title"], data.get("issued_by"), data["summary"], jsonb(data.get("actions") or []),
             jsonb(data.get("data_requested") or []), data.get("deadline"), language),
        )).fetchone()
        for action in data.get("actions") or []:
            await conn.execute(
                "INSERT INTO reminders (text, due_date, source, circular_id) VALUES (%s, %s, 'circular', %s)",
                (action["task"], action.get("due_date"), circ["id"]),
            )
    return circ


async def list_circulars(limit: int = 50) -> list[dict]:
    return await db.fetch("SELECT * FROM circulars ORDER BY created_at DESC LIMIT %s", limit)


async def get_circular(circular_id: int) -> dict:
    row = await db.fetchone("SELECT * FROM circulars WHERE id = %s", circular_id)
    if not row:
        raise AppError(404, "Circular not found")
    return row


async def delete_circular(circular_id: int) -> None:
    await db.execute("DELETE FROM circulars WHERE id = %s", circular_id)


async def add_reminder(text: str, due_date: str | None, source: str = "teacher") -> dict:
    return await db.fetchone(
        "INSERT INTO reminders (text, due_date, source) VALUES (%s, %s, %s) RETURNING *", text.strip(), due_date, source
    )


async def list_reminders(include_done: bool = False, limit: int = 100) -> list[dict]:
    return await db.fetch(
        """SELECT r.*, c.title AS circular_title FROM reminders r LEFT JOIN circulars c ON c.id = r.circular_id
           WHERE (%s OR NOT r.done) ORDER BY r.done, r.due_date NULLS LAST, r.id LIMIT %s""",
        include_done, limit,
    )


async def set_reminder_done(reminder_id: int, done: bool) -> None:
    await db.execute("UPDATE reminders SET done = %s WHERE id = %s", done, reminder_id)


async def delete_reminder(reminder_id: int) -> None:
    await db.execute("DELETE FROM reminders WHERE id = %s", reminder_id)


# ---------- marks per student (profiles and "needs attention") ----------
async def marks_for_class(class_id: int) -> list[dict]:
    return await db.fetch(
        """SELECT st.id AS student_id, st.roll_no, a.id AS assessment_id, a.name AS test_name, sub.name AS subject,
                  a.max_marks, a.held_on, m.marks, m.absent
           FROM marks m JOIN assessments a ON a.id = m.assessment_id JOIN subjects sub ON sub.id = a.subject_id
           JOIN students st ON st.id = m.student_id
           WHERE a.class_id = %s ORDER BY a.held_on DESC, a.id DESC""",
        class_id,
    )


async def committed_counts(since: str | None) -> dict:
    """What has been saved through ClassVoice since a date (for the time-saved counter)."""
    rows = await db.fetch(
        """SELECT type, count(*)::int AS n,
                  coalesce(sum(CASE WHEN type = 'marks' THEN jsonb_array_length(payload->'entries') ELSE 0 END), 0)::int AS marks_entries
           FROM drafts WHERE status = 'committed' AND (%s::date IS NULL OR decided_at >= %s::date) GROUP BY type""",
        since, since,
    )
    docs = await db.fetch(
        """SELECT kind, count(*)::int AS n FROM documents
           WHERE kind <> 'briefing' AND (%s::date IS NULL OR created_at >= %s::date) GROUP BY kind""",
        since, since,
    )
    circ = await db.fetchone(
        "SELECT count(*)::int AS n FROM circulars WHERE (%s::date IS NULL OR created_at >= %s::date)", since, since
    )
    return {"drafts": {r["type"]: r for r in rows}, "documents": {r["kind"]: r["n"] for r in docs}, "circulars": circ["n"]}
