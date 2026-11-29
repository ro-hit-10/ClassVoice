"""One-shot writing jobs for buttons in the app (no conversation needed).

Each job gathers facts from saved records, then makes ONE model call with a
structured output: the morning briefing, report-card remarks, reading a
government circular (photo or PDF), a parent message, and documents such as
the weekly report, a substitute-teacher handover or a reply to a data request.
The model decides what matters and how to say it; the facts come from the database."""

import base64
import json
import logging
from datetime import date as Date
from datetime import timedelta

from langchain.chat_models import init_chat_model
from langchain_core.messages import HumanMessage, SystemMessage
from pydantic import BaseModel, Field

from .. import insights, repo
from ..config import settings

log = logging.getLogger("classvoice.writer")
LANGUAGE_NAMES = {"en-IN": "English", "hi-IN": "Hindi (Devanagari)", "mr-IN": "Marathi (Devanagari)"}
_model = None


def _get_model():
    global _model
    if not settings.assistant_ready:
        raise repo.AppError(503, "Assistant key not set", "assistant_not_configured")
    if _model is None:
        kwargs = {"temperature": 0.4, "max_retries": settings.llm_max_retries, "timeout": max(60, settings.llm_timeout_seconds)}
        if settings.llm_provider == "google_genai":
            kwargs["google_api_key"] = settings.gemini_api_key
        _model = init_chat_model(settings.model_name, model_provider=settings.llm_provider, **kwargs)
    return _model


async def _ask(schema, system: str, content):
    try:
        return await _get_model().with_structured_output(schema).ainvoke([SystemMessage(system), HumanMessage(content)])
    except repo.AppError:
        raise
    except Exception as exc:  # provider errors, quota, timeouts
        log.exception("writer call failed")
        raise repo.AppError(503, "Assistant is busy, please try again", "assistant_busy") from exc


def _lang(code: str | None) -> tuple[str, str]:
    code = code if code in LANGUAGE_NAMES else settings.default_language
    return code, LANGUAGE_NAMES.get(code, code)


def _facts(data) -> str:
    return json.dumps(data, ensure_ascii=False, default=str, indent=1)


async def _profile() -> dict:
    s = await repo.get_settings()
    return {"teacher": s.get("teacher_name") or "the teacher", "school": s.get("school_name") or ""}


# ---------------------------------------------------------------- morning briefing
class Briefing(BaseModel):
    text: str = Field(description="The briefing to be read aloud: 2 to 4 short spoken sentences")
    highlights: list[str] = Field(description="The same points as 1 to 4 very short lines for the screen, most important first")


async def briefing(language: str | None, today: str, hour: int, refresh: bool = False) -> dict:
    code, lang_name = _lang(language)
    _get_model()  # same "key not set" answer as every other AI feature, even if a briefing was cached earlier
    if not refresh:
        cached = await repo.find_briefing(today, code)
        if cached:
            return {"text": cached["body"], "highlights": cached["meta"].get("highlights", []), "date": today, "language": code}
    soon = (Date.fromisoformat(today) + timedelta(days=3)).isoformat()
    classes = await insights.meals_for_date(today)
    tests = [t for t in await repo.list_assessments() if t["held_on"] >= (Date.fromisoformat(today) - timedelta(days=30)).isoformat()]
    counts = {c["name"]: c["student_count"] for c in await repo.list_classes()}
    facts = {
        **await _profile(), "today": today, "weekday": Date.fromisoformat(today).strftime("%A"), "local_hour": hour,
        "attendance_today": [{"class": c["class_name"], "marked": bool(c["marked"])} for c in classes],
        "needs_attention": [{"class": r["class_name"], "roll": r["roll"], "reasons": r["reasons"]}
                            for r in (await insights.needs_attention(None, today))[:6]],
        "tests_with_missing_marks": [{"class": t["class_name"], "test": f"{t['subject']} {t['name']}",
                                      "missing": counts.get(t["class_name"], 0) - t["entries"]}
                                     for t in tests if counts.get(t["class_name"], 0) - t["entries"] > 0][:4],
        "reminders_due": [{"text": r["text"], "due": r["due_date"]} for r in await repo.list_reminders()
                          if r["due_date"] and r["due_date"] <= soon][:5],
        "syllabus_behind": [{"class": s["class_name"], "subject": s["subject"], "done_percent": s["percent"],
                             "expected_percent": s["expected_percent"]}
                            for s in await insights.syllabus_progress(None, today) if s["status"] == "behind"],
        "drafts_waiting_for_confirmation": (await repo.dashboard_stats(today))["pending_drafts"],
    }
    out = await _ask(Briefing, (
        f"You are ClassVoice, a teacher's assistant. Write the teacher's daily briefing in {lang_name}, to be read aloud. "
        "Greet them by name for the time of day. Mention at most three things, most important first, with exact numbers "
        "and roll numbers from the facts (students who need attention, attendance not yet marked, missing marks, reminders "
        "due, syllabus behind). If nothing is urgent, say so warmly in one sentence. Never invent facts."), _facts(facts))
    await repo.save_document("briefing", "Briefing", out.text, code, {"date": today, "highlights": out.highlights})
    return {"text": out.text, "highlights": out.highlights, "date": today, "language": code}


# ---------------------------------------------------------------- report-card remarks
class Remark(BaseModel):
    roll: int
    remark: str = Field(description="2 or 3 sentences")


class Remarks(BaseModel):
    remarks: list[Remark]


async def report_card_remarks(class_id: int, term: str, language: str | None, today: str) -> list[dict]:
    code, lang_name = _lang(language)
    cls = await repo.get_class(class_id)
    roster = await repo.get_roster(class_id)
    students = []
    for s in roster:
        p = await insights.student_profile(class_id, s["roll_no"], today)
        students.append({
            "roll": s["roll_no"], "support_needs": s["support_needs"],
            "attendance_percent": p["attendance"]["percent"],
            "tests": [{"subject": m["subject"], "test": m["test"], "percent": m["percent"], "absent": m["absent"]} for m in p["marks"][:8]],
            "teacher_notes": [{"area": n["area"], "text": n["text"]} for n in p["notes"][:8]],
        })
    system = (
        f"You write report-card remarks for the Holistic Progress Card (NEP 2020) for class {cls['name']}, term '{term}', "
        f"in {lang_name}. For every student: 2 or 3 sentences; start with a genuine strength, then one specific area to "
        "grow with a practical suggestion; warm, respectful, encouraging; based only on the facts given (marks, attendance, "
        "the teacher's own notes, support needs). Do not mention exact percentages. If there is little data, write a short "
        "general remark. Return one remark for every roll number given.")
    out: dict[int, str] = {}
    for i in range(0, len(students), 20):  # keep each answer a manageable size
        batch = students[i:i + 20]
        result = await _ask(Remarks, system, _facts(batch))
        out.update({r.roll: r.remark.strip() for r in result.remarks if any(b["roll"] == r.roll for b in batch)})
    await repo.save_document("remarks", f"Report-card remarks · {cls['name']} · {term}", f"{len(out)} remarks written", code,
                             {"class_id": class_id, "term": term})
    return [{"roll": s["roll_no"], "name": s["name"], "text": out.get(s["roll_no"], "")} for s in roster]


# ---------------------------------------------------------------- circulars
class CircularAction(BaseModel):
    task: str = Field(description="What the teacher must do, one short line in the teacher's language")
    due_date: str | None = Field(default=None, description="YYYY-MM-DD if a date is given or implied, else null")


class CircularRead(BaseModel):
    title: str = Field(description="Short title in the teacher's language")
    issued_by: str | None = Field(default=None, description="Office or officer that issued it, if stated")
    summary: str = Field(description="2 to 4 plain sentences in the teacher's language: what it is about and what it means for this teacher")
    actions: list[CircularAction] = Field(description="Concrete things the teacher must do; empty if it is only for information")
    data_requested: list[str] = Field(description="Each piece of data the teacher must send, one per item; empty if none")
    deadline: str | None = Field(default=None, description="Main deadline as YYYY-MM-DD, if any")


async def read_circular(content: bytes | None, mime: str | None, text: str | None, language: str | None, today: str,
                        filename: str | None) -> dict:
    code, lang_name = _lang(language)
    parts: list = [{"type": "text", "text": f"Today is {today}. Read this circular / message."}]
    if content:
        block = "image" if (mime or "").startswith("image/") else "file"
        parts.append({"type": block, "base64": base64.b64encode(content).decode(), "mime_type": mime or "application/pdf"})
    if text:
        parts.append({"type": "text", "text": text})
    result = await _ask(CircularRead, (
        "You read government and school circulars, notices and data requests (often in Marathi, Hindi or English) for a "
        f"school teacher, and explain them in {lang_name}. Extract only what the document says; resolve relative dates "
        "using today's date."), parts)
    data = result.model_dump()
    for key in ("deadline",):
        data[key] = _iso_or_none(data.get(key))
    for action in data["actions"]:
        action["due_date"] = _iso_or_none(action.get("due_date"))
    return dict(await repo.save_circular(data, filename, code))


def _iso_or_none(value: str | None) -> str | None:
    try:
        return Date.fromisoformat(value).isoformat() if value else None
    except ValueError:
        return None


# ---------------------------------------------------------------- parent message
class ParentMessage(BaseModel):
    message: str = Field(description="The WhatsApp message, ready to send")


async def parent_message(class_id: int, roll: int, purpose: str, language: str | None, today: str) -> dict:
    code, lang_name = _lang(language)
    p = await insights.student_profile(class_id, roll, today)
    s = p["student"]
    facts = {**await _profile(), "class": s["class_name"], "roll": roll,
             "student_name": s["name"] if settings.agent_share_student_names else None,
             "purpose": purpose, "attendance": p["attendance"], "recent_marks": p["marks"][:4], "recent_notes": p["notes"][:4]}
    out = await _ask(ParentMessage, (
        f"Write a short WhatsApp message from the teacher to a student's parent in {lang_name}, about the purpose given. "
        "Warm and respectful, simple words a parent with little schooling understands, 2 to 4 sentences, specific facts "
        "only from the data, end with a polite request or invitation and the teacher's name. No emojis."), _facts(facts))
    title = f"{s['class_name']} · Roll {roll}" + (f" · {s['name']}" if s["name"] else "")
    doc = await repo.save_document("parent_message", title, out.message.strip(), code, {"class_id": class_id, "roll": roll})
    return {"id": doc["id"], "title": title, "body": doc["body"], "language": code, "phone": s["guardian_phone"]}


# ---------------------------------------------------------------- documents
class Document(BaseModel):
    title: str
    body: str = Field(description="Plain text, no markdown symbols. Each heading on its own line, followed by short "
                                  "lines; separate sections with a blank line (use real line breaks).")


DOC_BRIEFS = {
    "weekly_report": "a weekly report from the teacher to the head teacher covering the last 7 days for each class: "
                     "attendance and meals, lessons taught and syllabus progress, tests, students who need attention and "
                     "the action taken or planned",
    "handover": "a handover note for a substitute teacher who takes the classes tomorrow: for each class where they are "
                "in the syllabus and what to teach next, pending tests, students who need attention or support (by roll "
                "number), and routines such as marking attendance",
    "data_reply": "a reply to the data request below, filling in every figure the records support and clearly marking "
                  "any figure the records do not contain as 'to be filled'",
}


async def document(kind: str, class_id: int | None, language: str | None, today: str, extra: str | None = None) -> dict:
    if kind not in DOC_BRIEFS:
        raise repo.AppError(400, "Unknown document type")
    code, lang_name = _lang(language)
    start = (Date.fromisoformat(today) - timedelta(days=29 if kind == "data_reply" else 6)).isoformat()
    classes = [await repo.get_class(class_id)] if class_id else await repo.list_classes()
    facts = {**await _profile(), "today": today,
             "classes": [await insights.class_overview(c["id"], start, today, today) for c in classes],
             "reminders": [{"text": r["text"], "due": r["due_date"]} for r in await repo.list_reminders()][:8]}
    if extra:
        facts["request"] = extra
    out = await _ask(Document, (
        f"You are ClassVoice, a teacher's assistant. Write {DOC_BRIEFS[kind]}, in {lang_name}. Formal but simple, "
        "organised as sections: a heading line, then one fact per line, and a blank line between sections. Use only the "
        "facts given. Refer to students by roll number."), _facts(facts))
    doc = await repo.save_document(kind, out.title.strip(), out.body.strip(), code, {"class_id": class_id})
    return {"id": doc["id"], "kind": kind, "title": doc["title"], "body": doc["body"], "language": code}
