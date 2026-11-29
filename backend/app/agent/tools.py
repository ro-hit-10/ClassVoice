"""Tools the ClassVoice agent can call.

Tools never interpret language: the agent resolves what the teacher meant
(class, subject, rolls, dates, language) and passes exact values. Tools
check those values against the database and either act or return an error
with the valid options, so the agent can correct itself.

Several drafts can wait for confirmation at once (an end-of-day debrief can
produce attendance, a lesson and a student note together). Graph state keeps
them in `pending`; parallel tool calls merge through the reducers below.
"""

import json
import re
from datetime import date as Date
from datetime import datetime, timedelta
from difflib import SequenceMatcher
from typing import Annotated, Literal
from urllib.parse import quote
from zoneinfo import ZoneInfo

from langchain_core.messages import ToolMessage
from langchain_core.runnables import RunnableConfig
from langchain_core.tools import InjectedToolCallId, tool
from langgraph.prebuilt import InjectedState
from langgraph.types import Command
from pydantic import BaseModel, Field

from .. import insights, repo
from ..config import settings

Category = Literal["activity", "student_achievement", "training", "event", "duty", "other"]
NoteArea = Literal["academic", "behaviour", "social", "health", "strength", "support", "general"]
DocKind = Literal["weekly_report", "handover", "data_reply", "letter", "other"]


# ---------------------------------------------------------------- state reducers
def pending_list(value) -> list[dict]:
    """Waiting drafts as a list (older checkpoints stored a single dict)."""
    if not value:
        return []
    return [value] if isinstance(value, dict) and "id" in value else list(value)


def merge_pending(left, right):
    """Reducer for state["pending"]: {"add": [...], "remove": [ids]} merges; a list replaces."""
    current = pending_list(left)
    if isinstance(right, dict) and ("add" in right or "remove" in right):
        removed = set(right.get("remove") or [])
        out = [p for p in current if p["id"] not in removed]
        known = {p["id"] for p in out}
        return out + [p for p in right.get("add") or [] if p["id"] not in known]
    return pending_list(right)


def merge_cards(left, right):
    """Reducer for state["cards"] (documents and messages shown on screen): None resets."""
    if right is None:
        return []
    return [*(left or []), *right]


# ---------------------------------------------------------------- helpers
def today() -> str:
    return datetime.now(ZoneInfo(settings.app_timezone)).date().isoformat()


def _json(data) -> str:
    return json.dumps(data, ensure_ascii=False, default=str)


def _session(config: RunnableConfig) -> str:
    return config["configurable"]["thread_id"]


def _last_human_text(state: dict) -> str | None:
    for m in reversed(state.get("messages", [])):
        if m.type == "human":
            return m.text if isinstance(m.text, str) else str(m.content)
    return None


def _resolve_date(value: str | None) -> str:
    if not value:
        return today()
    return Date.fromisoformat(value).isoformat()  # raises on bad input; the agent sees the error


async def _class_or_error(name: str | None):
    cls = await repo.find_class(name) if name else None
    if cls:
        return cls, None
    names = [c["name"] for c in await repo.list_classes()]
    return None, _json({"error": f"Class '{name}' not found. Use one of these exact names.", "classes": names})


async def _subject_or_error(name: str):
    subj = await repo.find_subject(name)
    if subj:
        return subj, None
    subjects = [{"subject": s["name"], "also_called": s["aliases"]} for s in await repo.list_subjects()]
    return None, _json({"error": f"Subject '{name}' not found. Use one of these.", "subjects": subjects})


def _name(student: dict) -> str | None:
    return student.get("name") if settings.agent_share_student_names else None


def _draft_command(tool_call_id: str, draft: dict, for_agent: dict) -> Command:
    """Adds the draft to the waiting list in graph state; the graph then pauses for the teacher."""
    return Command(update={
        "pending": {"add": [{"id": str(draft["id"]), "type": draft["type"]}], "remove": draft.get("_superseded") or []},
        "reviewed": False,
        "messages": [ToolMessage(_json({
            "draft_ready": True, "draft_id": str(draft["id"]), **for_agent,
            "replaced_drafts": draft.get("_superseded") or None,
            "next": "Read all waiting drafts back to the teacher in their language with the exact numbers, and ask them to confirm.",
        }), tool_call_id=tool_call_id)],
    })


def _whatsapp_url(phone: str | None, text: str) -> str:
    digits = re.sub(r"\D", "", phone or "")
    if len(digits) == 10:
        digits = "91" + digits
    return f"https://wa.me/{digits}?text={quote(text)}" if digits else f"https://wa.me/?text={quote(text)}"


class MarkEntry(BaseModel):
    roll: int = Field(description="Roll number")
    marks: float | None = Field(default=None, description="Marks obtained; omit when absent")
    absent: bool = Field(default=False, description="True if the student was absent for the test")


# ---------------------------------------------------------------- look-ups
@tool
async def list_classes() -> str:
    """List the teacher's classes (exact names) with student counts."""
    return _json([{"class_name": c["name"], "students": c["student_count"]} for c in await repo.list_classes()])


@tool
async def get_class_roster(class_name: str) -> str:
    """Get the roll numbers of a class, and student names when sharing names is enabled.
    Use it to check roll numbers or to find a student's roll number by name."""
    cls, err = await _class_or_error(class_name)
    if err:
        return err
    roster = await repo.get_roster(cls["id"])
    out = {"class_name": cls["name"], "total": len(roster), "roll_numbers": [s["roll_no"] for s in roster]}
    if settings.agent_share_student_names:
        out["students"] = [{"roll": s["roll_no"], "name": s["name"]} for s in roster]
    return _json(out)


@tool
async def list_subjects_and_tests(class_name: str | None = None) -> str:
    """List subjects (with the other names teachers use for them). For a class, also its recent tests with
    maximum marks and its syllabus chapters (numbered), which draft_lesson uses."""
    subjects = [{"subject": s["name"], "also_called": s["aliases"]} for s in await repo.list_subjects()]
    tests, syllabus = [], []
    if class_name:
        cls = await repo.find_class(class_name)
        if cls:
            tests = [{"subject": a["subject"], "test_name": a["name"], "max_marks": a["max_marks"], "date": a["held_on"]}
                     for a in (await repo.list_assessments(cls["id"]))[:15]]
            syllabus = [{"subject": s["subject"], "chapters": {i + 1: u for i, u in enumerate(s["units"])},
                         "completed": s["done_units"]} for s in await insights.syllabus_progress(cls["id"], today())]
    return _json({"subjects": subjects, "recent_tests": tests, "syllabus": syllabus})


# ---------------------------------------------------------------- drafts (official records)
@tool
async def draft_attendance(
    class_name: str,
    tool_call_id: Annotated[str, InjectedToolCallId],
    state: Annotated[dict, InjectedState],
    config: RunnableConfig,
    absent_rolls: list[int] | None = None,
    present_rolls: list[int] | None = None,
    unsure_rolls: list[int] | None = None,
    mark_rest_as: Literal["present", "absent"] = "present",
    date: str | None = None,
) -> Command | str:
    """Prepare attendance for one class and date (YYYY-MM-DD, default today) for the teacher to confirm.
    Usually only absent rolls are given and everyone else is present. If the teacher lists who is
    present, pass present_rolls with mark_rest_as="absent". unsure_rolls: rolls whose status you could
    not tell (for example no clear reply in a roll call); they are counted as present until the teacher
    says otherwise, so ask about them. Calling it again for the same class and date replaces that draft."""
    cls, err = await _class_or_error(class_name)
    if err:
        return err
    day = _resolve_date(date)
    roster = await repo.get_roster(cls["id"])
    rolls = {s["roll_no"] for s in roster}
    rest = "A" if mark_rest_as == "absent" else "P"
    status = {s["roll_no"]: rest for s in roster}
    unknown = sorted({r for r in (absent_rolls or []) + (present_rolls or []) + (unsure_rolls or []) if r not in rolls})
    for r in (present_rolls or []) + (unsure_rolls or []):
        if r in rolls:
            status[r] = "P"
    for r in absent_rolls or []:
        if r in rolls:
            status[r] = "A"
    unsure = sorted({r for r in unsure_rolls or [] if r in rolls and status[r] == "P"})

    existing = await repo.attendance_for_date(cls["id"], day)
    absent = sorted(r for r, s in status.items() if s == "A")
    names = {s["roll_no"]: s["name"] for s in roster}
    summary = {
        "class_name": cls["name"], "date": day, "total": len(roster), "all_rolls": sorted(rolls),
        "absent_count": len(absent), "present_count": len(roster) - len(absent), "absent_rolls": absent,
        "absent_students": [{"roll": r, "name": names[r]} for r in absent], "unsure_rolls": unsure,
        "unknown_rolls": unknown, "overwrite": any(e["status"] for e in existing),
        "meals": len(roster) - len(absent) if settings.meals_enabled else None,
    }
    draft = await repo.create_draft(
        session_id=_session(config), type="attendance", transcript=_last_human_text(state), summary=summary,
        dedupe_key=f"attendance:{cls['id']}:{day}",
        payload={"class_id": cls["id"], "date": day,
                 "records": [{"student_id": s["id"], "roll_no": s["roll_no"], "status": status[s["roll_no"]]} for s in roster]},
    )
    return _draft_command(tool_call_id, draft, {k: summary[k] for k in (
        "class_name", "date", "total", "absent_count", "present_count", "absent_rolls", "unsure_rolls", "unknown_rolls", "overwrite")} | {
        "unsure_note": "Ask the teacher about unsure_rolls before saving." if unsure else None,
        "unknown_rolls_note": "These roll numbers are not in the class and were left out." if unknown else None,
        "overwrite_note": "Attendance for this date was already saved; confirming replaces it." if summary["overwrite"] else None,
    })


@tool
async def draft_marks(
    class_name: str,
    subject: str,
    test_name: str,
    entries: list[MarkEntry],
    tool_call_id: Annotated[str, InjectedToolCallId],
    state: Annotated[dict, InjectedState],
    config: RunnableConfig,
    max_marks: float | None = None,
    date: str | None = None,
    append: bool = False,
    new_test: bool = False,
) -> Command | str:
    """Prepare marks for a test for the teacher to confirm. `subject` must be a subject name or one of its
    other names from list_subjects_and_tests. Give max_marks for a new test. Set append=true when the teacher
    continues dictating marks for the same test that is already waiting for confirmation. Set new_test=true
    only after checking that the test is not one of the class's existing tests for this subject."""
    cls, err = await _class_or_error(class_name)
    if err:
        return err
    subj, err = await _subject_or_error(subject)
    if err:
        return err
    existing_test = await repo.find_assessment(cls["id"], subj["id"], test_name)
    if not existing_test and not new_test and not append:
        # The same test is often named differently ("घटक चाचणी 1" / "Unit Test 1"): let the agent decide.
        same_subject = [a for a in await repo.list_assessments(cls["id"]) if a["subject"] == subj["name"]]
        if same_subject:
            return _json({
                "error": f"No test called '{test_name}' exists for {cls['name']} {subj['name']}.",
                "existing_tests": [{"test_name": a["name"], "max_marks": a["max_marks"], "date": a["held_on"],
                                    "marks_entered": a["entries"]} for a in same_subject[:10]],
                "next": "If the teacher means one of these (it may have been said in another language or another way), "
                        "call draft_marks again with that exact test_name. If it really is a different test, call again "
                        "with new_test=true.",
            })
    key = f"marks:{cls['id']}:{subj['id']}:{' '.join(test_name.split()).casefold()}"

    previous, carried_max = [], None
    if append:
        for d in await repo.get_drafts([p["id"] for p in pending_list(state.get("pending"))]):
            if d["status"] == "pending" and d.get("dedupe_key") == key:
                previous, carried_max = d["payload"]["entries"], d["payload"]["max_marks"]

    maximum = max_marks or (existing_test or {}).get("max_marks") or carried_max
    if not maximum:
        return _json({"error": f"'{test_name}' is a new test. Ask the teacher for the maximum marks."})
    day = (existing_test or {}).get("held_on") or _resolve_date(date)

    roster = await repo.get_roster(cls["id"])
    by_roll = {s["roll_no"]: s for s in roster}
    merged = {e["roll_no"]: e for e in previous}
    issues = []
    for e in entries:
        student = by_roll.get(e.roll)
        if not student:
            issues.append({"roll": e.roll, "reason": "unknown_roll"})
        elif e.absent:
            merged[e.roll] = {"student_id": student["id"], "roll_no": e.roll, "marks": None, "absent": True}
        elif e.marks is None or e.marks < 0:
            issues.append({"roll": e.roll, "marks": e.marks, "reason": "invalid"})
        elif e.marks > maximum:
            issues.append({"roll": e.roll, "marks": e.marks, "reason": "over_max"})
        else:
            merged[e.roll] = {"student_id": student["id"], "roll_no": e.roll, "marks": e.marks, "absent": False}

    final = [merged[r] for r in sorted(merged)]
    summary = {
        "class_name": cls["name"], "subject": subj["name"], "test_name": (existing_test or {}).get("name") or test_name,
        "max_marks": maximum, "date": day, "count": len(final), "remaining": len(roster) - len(final),
        "entries": [{"roll": e["roll_no"], "name": by_roll[e["roll_no"]]["name"], "marks": e["marks"], "absent": e["absent"]} for e in final],
        "issues": issues, "is_new_test": existing_test is None,
    }
    draft = await repo.create_draft(
        session_id=_session(config), type="marks", transcript=_last_human_text(state), summary=summary, dedupe_key=key,
        payload={"class_id": cls["id"], "subject_id": subj["id"], "assessment_id": (existing_test or {}).get("id"),
                 "test_name": summary["test_name"], "max_marks": maximum, "date": day, "entries": final},
    )
    return _draft_command(tool_call_id, draft, {
        "class_name": cls["name"], "subject": subj["name"], "test_name": summary["test_name"], "max_marks": maximum,
        "marks_entered": len(final), "students_without_marks": summary["remaining"],
        "entries": [{"roll": e["roll_no"], "marks": "absent" if e["absent"] else e["marks"]} for e in final],
        "left_out": issues or None,
        "left_out_note": "Entries in left_out were NOT included (over_max = more than maximum marks, unknown_roll = not in class). "
                         "Tell the teacher and ask them to repeat those." if issues else None,
    })


@tool
async def draft_achievement(
    text: str,
    category: Category,
    tool_call_id: Annotated[str, InjectedToolCallId],
    state: Annotated[dict, InjectedState],
    config: RunnableConfig,
    date: str | None = None,
    class_name: str | None = None,
    students_count: int | None = None,
    replaces_draft_id: str | None = None,
    allow_duplicate: bool = False,
) -> Command | str:
    """Prepare an entry for the teacher's yearly activity and achievement record. `text` is one clean, formal
    line in the teacher's language that keeps every fact and number they said. To correct a waiting entry,
    pass its draft id as replaces_draft_id. If the same entry is already saved, you are told; set
    allow_duplicate=true only when the teacher confirms it is a separate event."""
    cls = await repo.find_class(class_name) if class_name else None
    day = _resolve_date(date)
    if not allow_duplicate:
        # Near-identical wording (punctuation and case ignored) within 30 days is probably the same entry.
        def words(s: str) -> str:
            return " ".join(re.sub(r"[^\w]+", " ", s.casefold()).split())
        same = words(text)
        start = (Date.fromisoformat(day) - timedelta(days=30)).isoformat()
        for entry in await repo.list_achievements(start, None, 200):
            if SequenceMatcher(None, words(entry["text"]), same).ratio() >= 0.9:
                return _json({
                    "error": "This entry is already in the yearly record.",
                    "existing_entry": {"date": entry["date"], "text": entry["text"], "class": entry["class_name"]},
                    "next": "Tell the teacher it is already saved. Only if they say it is a separate event, call again "
                            "with allow_duplicate=true.",
                })
    summary = {"text": text.strip(), "date": day, "category": category,
               "class_name": cls["name"] if cls else None, "students_count": students_count}
    draft = await repo.create_draft(
        session_id=_session(config), type="achievement", transcript=_last_human_text(state), summary=summary,
        replaces=[replaces_draft_id] if replaces_draft_id else None,
        payload={**summary, "class_id": cls["id"] if cls else None},
    )
    return _draft_command(tool_call_id, draft, summary)


@tool
async def draft_student_note(
    class_name: str,
    rolls: list[int],
    note: str,
    area: NoteArea,
    tool_call_id: Annotated[str, InjectedToolCallId],
    state: Annotated[dict, InjectedState],
    config: RunnableConfig,
    date: str | None = None,
    replaces_draft_id: str | None = None,
) -> Command | str:
    """Prepare an observation about one or more students (learning, behaviour, strengths, health, support
    needed) for their profile. These notes later help write report-card remarks. `note` is one short,
    respectful, factual sentence in the teacher's language."""
    cls, err = await _class_or_error(class_name)
    if err:
        return err
    roster = {s["roll_no"]: s for s in await repo.get_roster(cls["id"])}
    unknown = sorted(r for r in rolls if r not in roster)
    known = sorted({r for r in rolls if r in roster})
    if not known:
        return _json({"error": "None of these roll numbers are in the class.", "unknown_rolls": unknown})
    summary = {"class_name": cls["name"], "rolls": known, "text": note.strip(), "area": area,
               "date": _resolve_date(date), "unknown_rolls": unknown}
    draft = await repo.create_draft(
        session_id=_session(config), type="note", transcript=_last_human_text(state), summary=summary,
        replaces=[replaces_draft_id] if replaces_draft_id else None,
        payload={"class_id": cls["id"], "student_ids": [roster[r]["id"] for r in known], "text": summary["text"],
                 "area": area, "date": summary["date"]},
    )
    return _draft_command(tool_call_id, draft, summary)


@tool
async def draft_lesson(
    class_name: str,
    topic: str,
    tool_call_id: Annotated[str, InjectedToolCallId],
    state: Annotated[dict, InjectedState],
    config: RunnableConfig,
    subject: str | None = None,
    chapters_completed: list[int] | None = None,
    date: str | None = None,
    replaces_draft_id: str | None = None,
) -> Command | str:
    """Prepare a teaching-diary entry: what was taught in a class. `topic` is one short line in the teacher's
    language. chapters_completed: syllabus chapter numbers (from list_subjects_and_tests) the teacher says
    they FINISHED in this lesson; leave empty when a chapter is only in progress."""
    cls, err = await _class_or_error(class_name)
    if err:
        return err
    subj = None
    if subject:
        subj, err = await _subject_or_error(subject)
        if err:
            return err
    units, unknown_chapters = [], []
    if chapters_completed:
        syl = await repo.get_syllabus(cls["id"], subj["id"]) if subj else None
        if not syl:
            return _json({"error": "No syllabus is set for this class and subject, so chapters cannot be marked complete. "
                                   "Draft the lesson without chapters_completed, and tell the teacher they can add the syllabus in Lessons."})
        count = len(syl["units"] or [])
        units = sorted({c for c in chapters_completed if 1 <= c <= count})
        unknown_chapters = sorted({c for c in chapters_completed if not 1 <= c <= count})
    summary = {"class_name": cls["name"], "subject": subj["name"] if subj else None, "topic": topic.strip(),
               "chapters_completed": units, "unknown_chapters": unknown_chapters, "date": _resolve_date(date)}
    draft = await repo.create_draft(
        session_id=_session(config), type="lesson", transcript=_last_human_text(state), summary=summary,
        replaces=[replaces_draft_id] if replaces_draft_id else None,
        payload={"class_id": cls["id"], "subject_id": subj["id"] if subj else None, "topic": summary["topic"],
                 "units_completed": units, "date": summary["date"]},
    )
    return _draft_command(tool_call_id, draft, summary)


@tool
async def draft_report_card_remark(
    class_name: str,
    roll: int,
    remark: str,
    tool_call_id: Annotated[str, InjectedToolCallId],
    state: Annotated[dict, InjectedState],
    config: RunnableConfig,
    term: str | None = None,
) -> Command | str:
    """Prepare the report-card (Holistic Progress Card) remark for one student and term, when the teacher asks
    for a report-card remark. Write `remark` yourself as it would be printed on the card: 1 to 3 warm, formal,
    complete sentences about the student, without the student's name (style example, for a different child:
    "Reads fluently and readily helps classmates during group work. Should keep practising neat handwriting.").
    Use only what the teacher said or the profile shows; never add facts. Never copy the spoken words as-is. Use
    the teacher's language in its proper script: English for English or Hinglish speech, Devanagari for Hindi or
    Marathi. Build it from what they said (get_student_profile can add context). It replaces any remark already saved
    for that term. Leave `term` empty to use the school's current term; set it only if the teacher names a term.
    For an observation that is not meant for the report card, use draft_student_note instead."""
    cls, err = await _class_or_error(class_name)
    if err:
        return err
    try:
        student = await repo.get_student(cls["id"], roll)
    except repo.AppError as exc:
        return _json({"error": exc.message})
    term = " ".join((term or "").split()) or (await repo.get_settings()).get("current_term") or "Term 1"
    existing = next((r["text"] for r in await repo.list_remarks(cls["id"], term) if r["roll_no"] == roll), None)
    summary = {"class_name": cls["name"], "roll": roll, "name": student["name"], "term": term, "text": remark.strip(),
               "replaces_existing": bool(existing), "date": today()}
    draft = await repo.create_draft(
        session_id=_session(config), type="remark", transcript=_last_human_text(state), summary=summary,
        dedupe_key=f"remark:{student['id']}:{term.casefold()}",
        payload={"class_id": cls["id"], "student_id": student["id"], "term": term, "text": summary["text"]},
    )
    return _draft_command(tool_call_id, draft, {k: v for k, v in summary.items() if k != "name"})


# ---------------------------------------------------------------- decisions
async def _decide(draft_ids: list[str] | None, state: dict, tool_call_id: str, confirm: bool) -> Command | str:
    pending = pending_list(state.get("pending"))
    if not pending:
        return _json({"error": "Nothing is waiting for confirmation."})
    if confirm and not state.get("reviewed"):
        # Human-in-the-loop guarantee: the teacher must have spoken after hearing the read-back.
        return _json({"error": "The teacher has not heard the read-back yet. Read it back and wait for their answer."})
    ids = [p["id"] for p in pending]
    targets = [i for i in (draft_ids or ids) if i in ids]
    if not targets:
        return _json({"error": "Those draft ids are not waiting.", "waiting_draft_ids": ids})
    results, done = [], []
    for draft_id in targets:
        try:
            if confirm:
                saved = await repo.commit_draft(draft_id)
                results.append({"draft_id": draft_id, "saved": True, "type": saved["type"]})
            else:
                await repo.cancel_draft(draft_id)
                results.append({"draft_id": draft_id, "cancelled": True})
            done.append(draft_id)
        except repo.AppError as exc:
            results.append({"draft_id": draft_id, "error": exc.message})
            done.append(draft_id)
    remaining = [i for i in ids if i not in done]
    payload = {"results": results, "still_waiting": remaining or None}
    if confirm and any(r.get("saved") for r in results):
        payload["portal_sync"] = "queued; saved records reach the school portal automatically"
    return Command(update={
        "pending": {"remove": done}, "reviewed": bool(remaining) and state.get("reviewed", False),
        "messages": [ToolMessage(_json(payload), tool_call_id=tool_call_id)],
    })


@tool
async def confirm_pending_draft(
    tool_call_id: Annotated[str, InjectedToolCallId],
    state: Annotated[dict, InjectedState],
    draft_ids: list[str] | None = None,
) -> Command | str:
    """Save waiting drafts into the official records, only when the teacher has clearly agreed.
    Without draft_ids, saves every waiting draft; pass draft_ids to save only some."""
    return await _decide(draft_ids, state, tool_call_id, confirm=True)


@tool
async def cancel_pending_draft(
    tool_call_id: Annotated[str, InjectedToolCallId],
    state: Annotated[dict, InjectedState],
    draft_ids: list[str] | None = None,
) -> Command | str:
    """Discard waiting drafts when the teacher says no or cancel. Without draft_ids, discards all of them."""
    return await _decide(draft_ids, state, tool_call_id, confirm=False)


# ---------------------------------------------------------------- questions & insight
@tool
async def query_records(
    record_type: Literal["attendance", "marks", "achievements", "notes", "lessons", "meals", "reminders"],
    class_name: str | None = None,
    date: str | None = None,
    date_from: str | None = None,
    date_to: str | None = None,
    subject: str | None = None,
    test_name: str | None = None,
    roll: int | None = None,
) -> str:
    """Look up saved records to answer the teacher's questions: who was absent on a date, a test's marks,
    yearly record entries, notes about students, the teaching diary, mid-day meals (children present) for a
    date, or the teacher's open reminders. Dates are YYYY-MM-DD."""
    if record_type == "achievements":
        rows = await repo.list_achievements(date_from, date_to, 50)
        return _json({"entries": [{"date": r["date"], "text": r["text"], "category": r["category"], "class": r["class_name"]} for r in rows]})
    if record_type == "reminders":
        return _json({"reminders": [{"id": r["id"], "text": r["text"], "due_date": r["due_date"]} for r in await repo.list_reminders()]})
    if record_type == "meals":
        day = _resolve_date(date)
        rows = await insights.meals_for_date(day)
        return _json({"date": day, "classes": [{"class": r["class_name"], "meals": r["present"], "attendance_marked": bool(r["marked"])} for r in rows],
                      "total_meals": sum(r["present"] for r in rows)})
    cls = None
    if class_name or record_type in ("attendance", "marks"):
        cls, err = await _class_or_error(class_name)
        if err:
            return err
    if record_type == "notes":
        rows = await repo.list_notes(cls["id"] if cls else None, limit=200)
        rows = [r for r in rows if roll is None or r["roll_no"] == roll][:40]
        return _json({"notes": [{"date": r["date"], "class": r["class_name"], "roll": r["roll_no"], "area": r["area"], "text": r["text"]} for r in rows]})
    if record_type == "lessons":
        rows = await repo.list_lessons(cls["id"] if cls else None, date_from, date_to, 40)
        return _json({"lessons": [{"date": r["date"], "class": r["class_name"], "subject": r["subject"], "topic": r["topic"]} for r in rows]})
    if record_type == "attendance":
        day = _resolve_date(date)
        rows = await repo.attendance_for_date(cls["id"], day)
        if not any(r["status"] for r in rows):
            return _json({"class_name": cls["name"], "date": day, "saved": False})
        absent = [r for r in rows if r["status"] == "A"]
        return _json({"class_name": cls["name"], "date": day, "saved": True, "present": len(rows) - len(absent),
                      "absent": len(absent), "absent_rolls": [r["roll_no"] for r in absent]})
    tests = await repo.list_assessments(cls["id"])
    if subject:
        subj = await repo.find_subject(subject)
        tests = [a for a in tests if subj and a["subject"] == subj["name"]]
    if test_name:
        tests = [a for a in tests if a["name"].casefold() == test_name.casefold()] or tests
    if not tests:
        return _json({"class_name": cls["name"], "tests_found": 0})
    sheet = await repo.marks_sheet(tests[0]["id"])
    a, rows = sheet["assessment"], sheet["rows"]
    scored = [r["marks"] for r in rows if r["marks"] is not None]
    return _json({
        "class_name": cls["name"], "subject": a["subject"], "test_name": a["name"], "max_marks": a["max_marks"],
        "entered": len(scored), "average": round(sum(scored) / len(scored), 1) if scored else None,
        "missing_rolls": [r["roll_no"] for r in rows if r["marks"] is None and not r["absent"]],
        "marks": [{"roll": r["roll_no"], "marks": "absent" if r["absent"] else r["marks"]} for r in rows if r["marks"] is not None or r["absent"]],
        "other_tests": [{"subject": t["subject"], "test_name": t["name"]} for t in tests[1:6]],
    })


@tool
async def find_students_needing_attention(class_name: str | None = None) -> str:
    """Students who may need attention: absent several days in a row, low attendance, or low recent marks.
    Use it for questions like "who is at risk" and to suggest follow-ups such as messaging parents."""
    cls = None
    if class_name:
        cls, err = await _class_or_error(class_name)
        if err:
            return err
    rows = await insights.needs_attention(cls["id"] if cls else None, today())
    return _json({"students": [{"class": r["class_name"], "roll": r["roll"], "name": _name(r), "reasons": r["reasons"],
                                "parent_phone_saved": bool(r["guardian_phone"])} for r in rows[:30]],
                  "thresholds": {"days_absent_in_a_row": settings.risk_consecutive_absences,
                                 "attendance_percent_below": settings.risk_attendance_percent,
                                 "marks_percent_below": settings.risk_marks_percent}})


@tool
async def get_student_profile(class_name: str, roll: int) -> str:
    """Everything saved about one student: attendance, marks in every test, notes, report-card remarks,
    support needs and whether a parent phone number is saved."""
    cls, err = await _class_or_error(class_name)
    if err:
        return err
    try:
        p = await insights.student_profile(cls["id"], roll, today())
    except repo.AppError as exc:
        return _json({"error": exc.message})
    s = p["student"]
    return _json({"class_name": cls["name"], "roll": roll, "name": _name(s), "support_needs": s["support_needs"],
                  "parent_phone_saved": bool(s["guardian_phone"]), "attendance": p["attendance"], "marks": p["marks"][:12],
                  "notes": p["notes"][:15], "remarks": [{"term": r["term"], "text": r["text"]} for r in p["remarks"]]})


@tool
async def get_class_overview(class_name: str, date_from: str | None = None, date_to: str | None = None) -> str:
    """A summary of a class for a period (default: the last 7 days): attendance, mid-day meals, tests,
    lessons taught, syllabus progress, student notes and who needs attention. Use it to write weekly
    reports, substitute-teacher handovers and briefings."""
    cls, err = await _class_or_error(class_name)
    if err:
        return err
    end = _resolve_date(date_to)
    start = _resolve_date(date_from) if date_from else (Date.fromisoformat(end) - timedelta(days=6)).isoformat()
    return _json(await insights.class_overview(cls["id"], start, end, today()))


# ---------------------------------------------------------------- actions (not official records)
@tool
async def prepare_parent_message(
    class_name: str,
    roll: int,
    message: str,
    language: str,
    tool_call_id: Annotated[str, InjectedToolCallId],
) -> Command | str:
    """Prepare a WhatsApp message to a student's parent. Write `message` yourself: short, warm and respectful,
    in the language the teacher asks for (default: the teacher's language), signed by the teacher. It is NOT
    sent automatically: the teacher taps Send. `language` is its code (en-IN, hi-IN, mr-IN)."""
    cls, err = await _class_or_error(class_name)
    if err:
        return err
    try:
        student = await repo.get_student(cls["id"], roll)
    except repo.AppError as exc:
        return _json({"error": exc.message})
    title = f"{cls['name']} · Roll {roll}" + (f" · {student['name']}" if student["name"] else "")
    doc = await repo.save_document("parent_message", title, message.strip(), language, {"class_id": cls["id"], "roll": roll})
    card = {"kind": "parent_message", "id": doc["id"], "title": title, "body": message.strip(), "language": language,
            "has_phone": bool(student["guardian_phone"]), "whatsapp_url": _whatsapp_url(student["guardian_phone"], message.strip())}
    return Command(update={"cards": [card], "messages": [ToolMessage(_json({
        "prepared": True, "parent_phone_saved": card["has_phone"],
        "next": "Tell the teacher the message is ready to send with the Send on WhatsApp button."
                + ("" if card["has_phone"] else " No parent number is saved, so WhatsApp will ask whom to send it to."),
    }), tool_call_id=tool_call_id)]})


@tool
async def share_document(
    kind: DocKind,
    title: str,
    body: str,
    language: str,
    tool_call_id: Annotated[str, InjectedToolCallId],
) -> Command:
    """Show a document you wrote on the teacher's screen and keep it (weekly report for the head teacher,
    handover note for a substitute teacher, a reply to a data request, a letter). Write `body` as plain text
    with short headings and lines, using only facts from the tools. Do not read it aloud; say it is ready."""
    doc = await repo.save_document(kind, title.strip(), body.strip(), language)
    card = {"kind": kind, "id": doc["id"], "title": doc["title"], "body": doc["body"], "language": language,
            "whatsapp_url": _whatsapp_url(None, f"{doc['title']}\n\n{doc['body']}")}
    return Command(update={"cards": [card], "messages": [ToolMessage(_json({"shown_on_screen": True, "document_id": doc["id"]}),
                                                                     tool_call_id=tool_call_id)]})


@tool
async def add_reminder(text: str, due_date: str | None = None) -> str:
    """Add a to-do to the teacher's reminders ("remind me to send the meal report on Friday").
    `text` is short, in the teacher's language. due_date is YYYY-MM-DD."""
    row = await repo.add_reminder(text, _resolve_date(due_date) if due_date else None)
    return _json({"reminder_added": True, "id": row["id"], "due_date": row["due_date"]})


# ---------------------------------------------------------------- final answer
@tool
async def reply_to_teacher(
    text: str,
    language: str,
    tool_call_id: Annotated[str, InjectedToolCallId],
) -> Command:
    """Give your final spoken reply to the teacher. Call this exactly once at the end of every turn.
    `text` is short and in the teacher's language; `language` is its BCP-47 code (en-IN, hi-IN, mr-IN)."""
    return Command(update={
        "reply": {"text": text, "language": language},
        "messages": [ToolMessage("delivered", tool_call_id=tool_call_id)],
    })


TOOLS = [
    # look-ups
    list_classes, get_class_roster, list_subjects_and_tests,
    # drafts of official records (saved only after the teacher confirms)
    draft_attendance, draft_marks, draft_achievement, draft_student_note, draft_lesson, draft_report_card_remark,
    confirm_pending_draft, cancel_pending_draft,
    # questions and insight
    query_records, find_students_needing_attention, get_student_profile, get_class_overview,
    # actions
    prepare_parent_message, share_document, add_reminder,
    # final answer
    reply_to_teacher,
]
