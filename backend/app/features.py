"""API for the teacher-centred features: insights, students, syllabus and
lessons, report-card remarks, documents, parent messages, the morning
briefing, circulars and reminders."""

import re
from datetime import date as Date
from datetime import datetime, timedelta
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Request
from pydantic import BaseModel

from . import db, insights, repo
from .agent import writer
from .agent.tools import today
from .config import settings

router = APIRouter()
MAX_UPLOAD_BYTES = 12 * 1024 * 1024
ISO = re.compile(r"^\d{4}-\d{2}-\d{2}$")


def _iso(value: str | None) -> str | None:
    if not value:
        return None
    if not ISO.match(value):
        raise repo.AppError(400, "Dates must be YYYY-MM-DD")
    return value


# ---------------------------------------------------------------- insights (school today)
@router.get("/insights")
async def school_insights():
    day = today()
    meals = await insights.meals_for_date(day)
    classes = {c["id"]: c for c in await repo.list_classes()}
    start = (Date.fromisoformat(day) - timedelta(days=13)).isoformat()
    trend = await db.fetch(
        """SELECT a.date, count(*) FILTER (WHERE a.status = 'P')::int AS present, count(*)::int AS marked
           FROM attendance a WHERE a.date BETWEEN %s AND %s GROUP BY a.date ORDER BY a.date""", start, day)
    tests = [t for t in await repo.list_assessments() if t["held_on"] >= (Date.fromisoformat(day) - timedelta(days=45)).isoformat()]
    counts = {c["name"]: c["student_count"] for c in classes.values()}
    return {
        "today": day,
        "classes": [{"class_id": m["class_id"], "class_name": m["class_name"], "students": classes[m["class_id"]]["student_count"],
                     "marked": bool(m["marked"]), "present": m["present"], "absent": m["marked"] - m["present"],
                     "meals": m["present"] if settings.meals_enabled else None} for m in meals],
        "meals_today": sum(m["present"] for m in meals) if settings.meals_enabled else None,
        "trend": [{"date": t["date"], "percent": round(t["present"] / t["marked"] * 100) if t["marked"] else None} for t in trend],
        "needs_attention": await insights.needs_attention(None, day),
        "syllabus": await insights.syllabus_progress(None, day),
        "tests_missing": [{"id": t["id"], "class_name": t["class_name"], "subject": t["subject"], "name": t["name"],
                           "missing": counts.get(t["class_name"], 0) - t["entries"]}
                          for t in tests if counts.get(t["class_name"], 0) - t["entries"] > 0],
        "time_saved": await insights.time_saved(day),
        "reminders": await repo.list_reminders(),
        "meals_enabled": settings.meals_enabled,
    }


@router.get("/time-saved")
async def time_saved():
    return await insights.time_saved(today())


@router.get("/meals")
async def meals(date_from: str | None = None, date_to: str | None = None):
    end = _iso(date_to) or today()
    start = _iso(date_from) or end[:8] + "01"
    return {"from": start, "to": end, "rows": await insights.meals_register(start, end)}


@router.get("/attention")
async def attention(class_id: int | None = None):
    return await insights.needs_attention(class_id, today())


# ---------------------------------------------------------------- students
@router.get("/students/{class_id}")
async def class_students(class_id: int):
    """Roster with attendance %, latest marks and note counts, for the Students page."""
    day = today()
    roster = await repo.get_roster(class_id)
    since = (Date.fromisoformat(day) - timedelta(days=settings.risk_window_days)).isoformat()
    att = insights._attendance_stats(await repo.attendance_range(class_id, since, day))
    marks = insights._marks_by_student(await repo.marks_for_class(class_id))
    notes = await repo.list_notes(class_id, limit=2000)
    flagged = {r["roll"]: r["reasons"] for r in await insights.needs_attention(class_id, day)}
    return [{
        "roll": s["roll_no"], "name": s["name"], "guardian_phone": s["guardian_phone"], "support_needs": s["support_needs"],
        "attendance_percent": att.get(s["roll_no"], {}).get("percent"),
        "last_marks": next((m for m in marks.get(s["roll_no"], []) if m["percent"] is not None), None),
        "notes": sum(n["roll_no"] == s["roll_no"] for n in notes), "reasons": flagged.get(s["roll_no"], []),
    } for s in roster]


@router.get("/students/{class_id}/{roll}")
async def student_profile(class_id: int, roll: int):
    return await insights.student_profile(class_id, roll, today())


class StudentUpdate(BaseModel):
    name: str | None = None
    guardian_phone: str | None = None
    support_needs: str | None = None


@router.put("/students/{class_id}/{roll}")
async def update_student(class_id: int, roll: int, body: StudentUpdate):
    return await repo.update_student(class_id, roll, body.model_dump(exclude_unset=True))


@router.get("/notes")
async def notes(class_id: int | None = None):
    return await repo.list_notes(class_id)


@router.delete("/notes/{note_id}")
async def delete_note(note_id: int):
    await repo.delete_note(note_id)
    return {"ok": True}


# ---------------------------------------------------------------- syllabus & lessons
@router.get("/syllabus")
async def syllabus(class_id: int | None = None):
    return await insights.syllabus_progress(class_id, today())


class SyllabusBody(BaseModel):
    class_id: int
    subject_id: int
    units: list[str] | str
    start_date: str | None = None
    target_date: str | None = None


@router.put("/syllabus")
async def save_syllabus(body: SyllabusBody):
    units = body.units.splitlines() if isinstance(body.units, str) else body.units
    # One chapter per line; a leading "1." or "Ch 1 -" is the teacher's numbering, not part of the title.
    units = [re.sub(r"^\s*(?:ch(?:apter)?\.?\s*)?\d+\s*[.):\-]\s*", "", u, flags=re.I).strip() for u in units]
    units = [u for u in units if u]
    if not units:
        raise repo.AppError(400, "Add at least one chapter, one per line")
    return await repo.save_syllabus(body.class_id, body.subject_id, units, _iso(body.start_date), _iso(body.target_date))


@router.delete("/syllabus/{syllabus_id}")
async def delete_syllabus(syllabus_id: int):
    await repo.delete_syllabus(syllabus_id)
    return {"ok": True}


@router.get("/lessons")
async def lessons(class_id: int | None = None):
    return await repo.list_lessons(class_id)


@router.delete("/lessons/{lesson_id}")
async def delete_lesson(lesson_id: int):
    await repo.delete_lesson(lesson_id)
    return {"ok": True}


# ---------------------------------------------------------------- report-card remarks
@router.get("/remarks")
async def remarks(class_id: int, term: str):
    return await repo.list_remarks(class_id, term)


class RemarksGenerate(BaseModel):
    class_id: int
    term: str
    language: str | None = None


@router.post("/remarks/generate")
async def generate_remarks(body: RemarksGenerate):
    return await writer.report_card_remarks(body.class_id, body.term.strip() or "Term 1", body.language, today())


class RemarksSave(BaseModel):
    class_id: int
    term: str
    items: list[dict]


@router.put("/remarks")
async def save_remarks(body: RemarksSave):
    await repo.save_remarks(body.class_id, body.term.strip(), body.items)
    return await repo.list_remarks(body.class_id, body.term.strip())


# ---------------------------------------------------------------- documents & parent messages
@router.get("/documents")
async def documents(kind: str | None = None):
    return await repo.list_documents(kind)


class DocumentRequest(BaseModel):
    kind: str
    class_id: int | None = None
    language: str | None = None
    circular_id: int | None = None


@router.post("/documents")
async def create_document(body: DocumentRequest):
    extra = None
    if body.circular_id:
        c = await repo.get_circular(body.circular_id)
        extra = f"{c['title']}\n{c['summary']}\nData requested: " + "; ".join(c["data_requested"] or [])
    return await writer.document(body.kind, body.class_id, body.language, today(), extra)


@router.delete("/documents/{doc_id}")
async def delete_document(doc_id: int):
    await repo.delete_document(doc_id)
    return {"ok": True}


class ParentMessageRequest(BaseModel):
    class_id: int
    roll: int
    purpose: str
    language: str | None = None


@router.post("/parent-message")
async def parent_message(body: ParentMessageRequest):
    return await writer.parent_message(body.class_id, body.roll, body.purpose, body.language, today())


# ---------------------------------------------------------------- morning briefing
@router.get("/briefing")
async def briefing(language: str | None = None, refresh: bool = False):
    hour = datetime.now(ZoneInfo(settings.app_timezone)).hour
    return await writer.briefing(language, today(), hour, refresh)


# ---------------------------------------------------------------- circulars & reminders
@router.get("/circulars")
async def circulars():
    return await repo.list_circulars()


@router.post("/circulars")
async def upload_circular(request: Request, filename: str | None = None, language: str | None = None):
    """Body: the photo or PDF itself (Content-Type image/* or application/pdf), or JSON {"text": "..."} for a pasted message."""
    ctype = (request.headers.get("content-type") or "").split(";")[0].strip()
    body = await request.body()
    if not body:
        raise repo.AppError(400, "Upload a photo or PDF, or paste the text")
    if len(body) > MAX_UPLOAD_BYTES:
        raise repo.AppError(413, "File is too large (max 12 MB)")
    if ctype == "application/json":
        data = await request.json()
        text = str(data.get("text") or "").strip()
        if not text:
            raise repo.AppError(400, "Paste the text of the circular")
        return await writer.read_circular(None, None, text, data.get("language") or language, today(), None)
    if not (ctype.startswith("image/") or ctype == "application/pdf"):
        raise repo.AppError(415, "Use a photo (JPG/PNG) or a PDF")
    return await writer.read_circular(body, ctype, None, language, today(), filename)


@router.delete("/circulars/{circular_id}")
async def delete_circular(circular_id: int):
    await repo.delete_circular(circular_id)
    return {"ok": True}


@router.get("/reminders")
async def reminders(include_done: bool = False):
    return await repo.list_reminders(include_done)


class ReminderBody(BaseModel):
    text: str
    due_date: str | None = None


@router.post("/reminders", status_code=201)
async def add_reminder(body: ReminderBody):
    if not body.text.strip():
        raise repo.AppError(400, "Reminder text is required")
    return await repo.add_reminder(body.text, _iso(body.due_date))


@router.put("/reminders/{reminder_id}")
async def update_reminder(reminder_id: int, body: dict):
    await repo.set_reminder_done(reminder_id, bool(body.get("done")))
    return {"ok": True}


@router.delete("/reminders/{reminder_id}")
async def delete_reminder(reminder_id: int):
    await repo.delete_reminder(reminder_id)
    return {"ok": True}
