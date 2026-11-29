"""REST API used by the web app."""

import calendar
import re

from fastapi import APIRouter, Query, Request
from fastapi.responses import Response
from pydantic import BaseModel

from . import exports, repo, sync
from .agent import service
from .agent.tools import today
from .config import settings
from .speech import sarvam

router = APIRouter()
ISO_DATE = re.compile(r"^\d{4}-\d{2}-\d{2}$")


def _date(value: str | None, name: str) -> str:
    value = value or today()
    if not ISO_DATE.match(value):
        raise repo.AppError(400, f"{name} must be YYYY-MM-DD")
    return value


# ---------- status ----------
@router.get("/status")
async def status():
    # Capabilities only; providers and model names stay on the server.
    return {
        "app": settings.app_name,
        "today": today(),
        "assistant": {"ready": settings.assistant_ready},
        "stt": "sarvam" if settings.sarvam_enabled else "browser",
        "tts": "sarvam" if settings.sarvam_enabled else "browser",
        "languages": {"supported": settings.languages, "default": settings.default_language,
                      "ui": settings.ui_language, "browserRecognition": settings.browser_stt_language},
        "voice": {"maxRecordSeconds": settings.voice_max_record_seconds, "silenceStopMs": settings.voice_silence_stop_ms,
                  "autoListenForConfirm": settings.voice_auto_listen_confirm,
                  "rollcallMaxSeconds": settings.voice_rollcall_max_seconds,
                  "rollcallEndSilenceMs": settings.voice_rollcall_end_silence_ms,
                  "chunkMaxSeconds": settings.voice_chunk_max_seconds},
        "meals": settings.meals_enabled,
        "portal": {"enabled": settings.demo_portal_enabled, "autoSync": settings.portal_auto_sync},
    }


@router.get("/dashboard")
async def dashboard():
    day = today()
    classes = []
    for c in await repo.list_classes():
        rows = await repo.attendance_for_date(c["id"], day)
        classes.append({**c, "marked": any(r["status"] for r in rows), "absent": sum(r["status"] == "A" for r in rows)})
    recent = await repo.list_drafts("committed", 8)
    return {"today": day, "stats": await repo.dashboard_stats(day), "classes": classes, "recent": [repo.public_draft(d) for d in recent]}


# ---------- settings ----------
SETTING_KEYS = ("teacher_name", "school_name", "udise_code", "academic_year", "current_term", "ui_language")


@router.get("/settings")
async def get_settings():
    return await repo.get_settings()


@router.put("/settings")
async def put_settings(body: dict):
    return await repo.save_settings({k: v for k, v in body.items() if k in SETTING_KEYS})


# ---------- classes & roster ----------
class NewClass(BaseModel):
    name: str
    student_count: int = 0


@router.get("/classes")
async def classes():
    return await repo.list_classes()


@router.post("/classes", status_code=201)
async def create_class(body: NewClass):
    cls = await repo.create_class(body.name)
    if body.student_count > 0:
        await repo.upsert_students(cls["id"], [{"roll_no": i} for i in range(1, body.student_count + 1)])
    return cls


@router.put("/classes/{class_id}")
async def rename_class(class_id: int, body: dict):
    return await repo.rename_class(class_id, str(body.get("name", "")))


@router.delete("/classes/{class_id}")
async def delete_class(class_id: int):
    await repo.delete_class(class_id)
    return {"ok": True}


@router.get("/classes/{class_id}/students")
async def roster(class_id: int):
    return await repo.get_roster(class_id)


@router.post("/classes/{class_id}/students")
async def add_students(class_id: int, body: dict):
    # Accepts [{roll_no, name, guardian_phone}] or {"text": "1, Name, 98xxxxxxxx\n2, Name"} pasted from a
    # register or spreadsheet (the parent's phone number is optional).
    students = body.get("students")
    if students is None and isinstance(body.get("text"), str):
        students = []
        for line in body["text"].splitlines():
            m = re.match(r"^\s*(\d+)[\s,.\-:)\t]+(.*)$", line)
            if not m:
                continue
            rest = m.group(2).strip()
            phone = re.search(r"[,\t]\s*(\+?[\d\s-]{10,})\s*$", rest)
            name = rest[:phone.start()].strip(" ,\t") if phone else rest
            students.append({"roll_no": int(m.group(1)), "name": name,
                             "guardian_phone": re.sub(r"[^\d+]", "", phone.group(1)) if phone else None})
    if not students:
        raise repo.AppError(400, 'No students found. Use one "roll, name" per line.')
    await repo.upsert_students(class_id, students)
    return await repo.get_roster(class_id)


@router.delete("/classes/{class_id}/students/{roll_no}")
async def remove_student(class_id: int, roll_no: int):
    await repo.remove_student(class_id, roll_no)
    return {"ok": True}


# ---------- subjects & assessments ----------
@router.get("/subjects")
async def subjects():
    return await repo.list_subjects()


@router.post("/subjects", status_code=201)
async def create_subject(body: dict):
    name = str(body.get("name") or "").strip()
    if not name:
        raise repo.AppError(400, "Subject name is required")
    aliases = body.get("aliases") or []
    if isinstance(aliases, str):
        aliases = [a.strip() for a in aliases.split(",") if a.strip()]
    return await repo.create_subject(name, aliases)


@router.delete("/subjects/{subject_id}")
async def delete_subject(subject_id: int):
    await repo.delete_subject(subject_id)
    return {"ok": True}


@router.get("/assessments")
async def assessments(class_id: int | None = None):
    return await repo.list_assessments(class_id)


@router.get("/assessments/{assessment_id}")
async def assessment(assessment_id: int):
    return await repo.marks_sheet(assessment_id)


# ---------- records ----------
@router.get("/attendance")
async def attendance(class_id: int, date: str | None = None):
    day = _date(date, "date")
    return {"date": day, "rows": await repo.attendance_for_date(class_id, day)}


@router.get("/attendance/register")
async def attendance_register(class_id: int, month: str | None = None):
    month = month if month and re.match(r"^\d{4}-\d{2}$", month) else today()[:7]
    year, mon = map(int, month.split("-"))
    days = calendar.monthrange(year, mon)[1]
    roster = await repo.get_roster(class_id)
    records = await repo.attendance_range(class_id, f"{month}-01", f"{month}-{days:02d}")
    return {"month": month, "days": days, "roster": [{"roll_no": s["roll_no"], "name": s["name"]} for s in roster], "records": records}


@router.get("/attendance/days")
async def attendance_days(class_id: int):
    return await repo.attendance_days(class_id)


@router.get("/achievements")
async def achievements(date_from: str | None = Query(None, alias="from"), date_to: str | None = Query(None, alias="to")):
    return await repo.list_achievements(date_from, date_to)


@router.delete("/achievements/{achievement_id}")
async def delete_achievement(achievement_id: int):
    await repo.delete_achievement(achievement_id)
    return {"ok": True}


# ---------- the agent ----------
class AgentMessage(BaseModel):
    session_id: str
    text: str
    mode: str | None = None
    language: str | None = None


@router.post("/agent/message")
async def agent_message(body: AgentMessage):
    if not body.text.strip():
        raise repo.AppError(400, "text is required")
    return await service.handle_message(body.session_id, body.text.strip(), body.mode, body.language)


# ---------- drafts (confirm / discard by tap, review list) ----------
@router.get("/drafts")
async def drafts(status: str | None = None):
    return [repo.public_draft(d) for d in await repo.list_drafts(status)]


@router.post("/drafts/{draft_id}/confirm")
async def confirm_draft(draft_id: str):
    return repo.public_draft(await repo.commit_draft(draft_id))


@router.post("/drafts/{draft_id}/cancel")
async def cancel_draft(draft_id: str):
    draft = await repo.cancel_draft(draft_id)
    if not draft:
        raise repo.AppError(409, "Draft is not pending")
    return repo.public_draft(draft)


# ---------- speech ----------
@router.post("/stt")
async def speech_to_text(request: Request, language: str | None = None):
    if not settings.sarvam_enabled:
        raise repo.AppError(503, "SARVAM_API_KEY not set - using browser speech recognition")
    audio = await request.body()
    if not audio:
        raise repo.AppError(400, "Empty audio")
    keyterms = [c["name"] for c in await repo.list_classes()] + [s["name"] for s in await repo.list_subjects()]
    return await sarvam.transcribe(audio, request.headers.get("content-type", "audio/wav"), language, keyterms)


@router.post("/tts")
async def text_to_speech(body: dict):
    if not settings.sarvam_enabled:
        raise repo.AppError(503, "SARVAM_API_KEY not set - using browser voice")
    text = str(body.get("text") or "").strip()
    if not text:
        raise repo.AppError(400, "text is required")
    return await sarvam.synthesize(text, body.get("language"))


# ---------- exports ----------
@router.get("/export/{kind}")
async def export(kind: str, format: str = "csv", class_id: int | None = None, assessment_id: int | None = None,
                 term: str | None = None,
                 date_from: str | None = Query(None, alias="from"), date_to: str | None = Query(None, alias="to")):
    fmt = "xlsx" if format == "xlsx" else "csv"
    if kind == "attendance":
        if class_id is None:
            raise repo.AppError(400, "class_id is required")
        body, ctype, name = await exports.attendance(class_id, _date(date_from, "from"), _date(date_to, "to"), fmt)
    elif kind == "marks":
        if assessment_id is None:
            raise repo.AppError(400, "assessment_id is required")
        body, ctype, name = await exports.marks(assessment_id, fmt)
    elif kind == "achievements":
        teacher = (await repo.get_settings()).get("teacher_name")
        body, ctype, name = await exports.achievements(date_from, date_to, fmt, teacher)
    elif kind == "meals":
        end = _date(date_to, "to")
        body, ctype, name = await exports.meals(_date(date_from or end[:8] + "01", "from"), end, fmt)
    elif kind == "remarks":
        if class_id is None or not term:
            raise repo.AppError(400, "class_id and term are required")
        body, ctype, name = await exports.remarks(class_id, term, fmt)
    else:
        raise repo.AppError(404, "Unknown export")
    return Response(body, media_type=ctype, headers={"Content-Disposition": f'attachment; filename="{name}"'})


# ---------- portal sync ----------
@router.get("/sync")
async def sync_status():
    return await sync.status()


@router.post("/sync/run")
async def sync_run():
    await sync.retry_failed()
    return await sync.process_queue()


