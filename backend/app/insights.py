"""Facts computed from saved records: who needs attention, student profiles,
class overviews, syllabus progress, mid-day meal counts and time saved.

These are calculations over data (counts, percentages, streaks), not
interpretation of what the teacher said; thresholds come from settings."""

from datetime import date as Date
from datetime import timedelta

from . import db, repo
from .config import settings


def _shift(iso: str, days: int) -> str:
    return (Date.fromisoformat(iso) + timedelta(days=days)).isoformat()


def _pct(part: float, whole: float) -> int | None:
    return round(part / whole * 100) if whole else None


# ---------------------------------------------------------------- attendance per student
def _attendance_stats(records: list[dict]) -> dict[int, dict]:
    """records: rows with roll_no, date, status. Returns per roll: present, absent, percent,
    current absence streak (over the days attendance was marked) and recent absence dates."""
    days = sorted({r["date"] for r in records}, reverse=True)
    by_roll: dict[int, dict[str, str]] = {}
    for r in records:
        by_roll.setdefault(r["roll_no"], {})[r["date"]] = r["status"]
    out = {}
    for roll, marks in by_roll.items():
        p = sum(v == "P" for v in marks.values())
        a = sum(v == "A" for v in marks.values())
        streak = 0
        for d in days:
            status = marks.get(d)
            if status == "A":
                streak += 1
            elif status == "P":
                break
        out[roll] = {"present": p, "absent": a, "percent": _pct(p, p + a), "absent_streak": streak,
                     "recent_absences": [d for d in days if marks.get(d) == "A"][:10]}
    return out


def _marks_by_student(rows: list[dict]) -> dict[int, list[dict]]:
    out: dict[int, list[dict]] = {}
    for m in rows:
        out.setdefault(m["roll_no"], []).append({
            "test": m["test_name"], "subject": m["subject"], "date": m["held_on"], "max": m["max_marks"],
            "marks": None if m["absent"] else m["marks"], "absent": m["absent"],
            "percent": None if m["absent"] or m["marks"] is None else _pct(m["marks"], m["max_marks"]),
        })
    return out


# ---------------------------------------------------------------- needs attention
async def needs_attention(class_id: int | None, today: str) -> list[dict]:
    classes = [await repo.get_class(class_id)] if class_id else await repo.list_classes()
    since = _shift(today, -settings.risk_window_days)
    out = []
    for cls in classes:
        roster = await repo.get_roster(cls["id"])
        att = _attendance_stats(await repo.attendance_range(cls["id"], since, today))
        marks = _marks_by_student(await repo.marks_for_class(cls["id"]))
        for s in roster:
            reasons = []
            a = att.get(s["roll_no"])
            if a and a["absent_streak"] >= settings.risk_consecutive_absences:
                reasons.append({"type": "absent_streak", "days": a["absent_streak"]})
            if a and a["percent"] is not None and a["present"] + a["absent"] >= 5 and a["percent"] < settings.risk_attendance_percent:
                reasons.append({"type": "low_attendance", "percent": a["percent"]})
            recent = [m for m in marks.get(s["roll_no"], []) if m["percent"] is not None][:3]
            if recent:
                avg = round(sum(m["percent"] for m in recent) / len(recent))
                if avg < settings.risk_marks_percent:
                    reasons.append({"type": "low_marks", "percent": avg, "tests": [f"{m['subject']} {m['test']}" for m in recent]})
            if reasons:
                out.append({"class_id": cls["id"], "class_name": cls["name"], "roll": s["roll_no"], "name": s["name"],
                            "guardian_phone": s["guardian_phone"], "support_needs": s["support_needs"], "reasons": reasons,
                            "attendance_percent": a["percent"] if a else None})
    severity = {"absent_streak": 0, "low_attendance": 1, "low_marks": 2}
    return sorted(out, key=lambda x: (min(severity[r["type"]] for r in x["reasons"]), x["class_name"], x["roll"]))


# ---------------------------------------------------------------- student profile
async def student_profile(class_id: int, roll: int, today: str) -> dict:
    student = await repo.get_student(class_id, roll)
    records = [r for r in await repo.attendance_range(class_id, "2000-01-01", today) if r["roll_no"] == roll]
    att = _attendance_stats(records).get(roll, {"present": 0, "absent": 0, "percent": None, "absent_streak": 0, "recent_absences": []})
    marks = _marks_by_student([m for m in await repo.marks_for_class(class_id) if m["roll_no"] == roll]).get(roll, [])
    notes = await repo.list_notes(student_id=student["id"], limit=30)
    remarks = await db.fetch("SELECT term, text, updated_at FROM remarks WHERE student_id = %s ORDER BY updated_at DESC", student["id"])
    return {
        "student": student, "attendance": att, "marks": marks,
        "notes": [{"id": n["id"], "date": n["date"], "text": n["text"], "area": n["area"]} for n in notes],
        "remarks": remarks,
    }


# ---------------------------------------------------------------- syllabus progress
async def syllabus_progress(class_id: int | None, today: str) -> list[dict]:
    lessons = await repo.list_lessons(class_id, limit=5000)
    out = []
    for y in await repo.list_syllabus(class_id):
        units = y["units"] or []
        done = sorted({u for l in lessons if l["class_id"] == y["class_id"] and l["subject_id"] == y["subject_id"]
                       for u in (l["units_completed"] or []) if 1 <= u <= len(units)})
        expected = None
        if y["start_date"] and y["target_date"] and y["target_date"] > y["start_date"]:
            total_days = (Date.fromisoformat(y["target_date"]) - Date.fromisoformat(y["start_date"])).days
            gone = (Date.fromisoformat(today) - Date.fromisoformat(y["start_date"])).days
            expected = max(0, min(100, round(gone / total_days * 100)))
        done_pct = _pct(len(done), len(units)) or 0
        status = None
        if expected is not None:
            gap = done_pct - expected
            status = "behind" if gap < -settings.syllabus_margin_percent else "ahead" if gap > settings.syllabus_margin_percent else "on_track"
        next_unit = next((i + 1 for i in range(len(units)) if i + 1 not in done), None)
        out.append({
            "id": y["id"], "class_id": y["class_id"], "class_name": y["class_name"], "subject_id": y["subject_id"],
            "subject": y["subject"], "units": units, "done_units": done, "done": len(done), "total": len(units),
            "percent": done_pct, "expected_percent": expected, "status": status,
            "start_date": y["start_date"], "target_date": y["target_date"],
            "next_unit": {"number": next_unit, "title": units[next_unit - 1]} if next_unit else None,
        })
    return out


# ---------------------------------------------------------------- class overview
async def class_overview(class_id: int, date_from: str, date_to: str, today: str) -> dict:
    cls = await repo.get_class(class_id)
    days = await db.fetch(
        """SELECT a.date, count(*) FILTER (WHERE a.status = 'P')::int AS present, count(*) FILTER (WHERE a.status = 'A')::int AS absent
           FROM attendance a JOIN students s ON s.id = a.student_id
           WHERE s.class_id = %s AND a.date BETWEEN %s AND %s GROUP BY a.date ORDER BY a.date""",
        class_id, date_from, date_to,
    )
    p = sum(d["present"] for d in days)
    a = sum(d["absent"] for d in days)
    tests = [t for t in await repo.list_assessments(class_id) if date_from <= t["held_on"] <= date_to]
    test_rows = []
    for t in tests:
        sheet = await repo.marks_sheet(t["id"])
        scored = [r["marks"] for r in sheet["rows"] if r["marks"] is not None]
        test_rows.append({"subject": t["subject"], "test": t["name"], "date": t["held_on"], "max": t["max_marks"],
                          "entered": len(scored), "students": len(sheet["rows"]),
                          "average": round(sum(scored) / len(scored), 1) if scored else None})
    lessons = await repo.list_lessons(class_id, date_from, date_to)
    notes = await repo.list_notes(class_id, limit=500)
    achievements = [x for x in await repo.list_achievements(date_from, date_to) if x["class_name"] == cls["name"]]
    return {
        "class_name": cls["name"], "students": cls["student_count"], "from": date_from, "to": date_to,
        "attendance": {"days_marked": len(days), "average_percent": _pct(p, p + a), "by_day": days},
        "meals_served": p if settings.meals_enabled else None,
        "tests": test_rows,
        "lessons": [{"date": l["date"], "subject": l["subject"], "topic": l["topic"]} for l in lessons],
        "syllabus": [{k: s[k] for k in ("subject", "done", "total", "percent", "expected_percent", "status", "next_unit")}
                     for s in await syllabus_progress(class_id, today)],
        "student_notes": [{"date": n["date"], "roll": n["roll_no"], "area": n["area"], "text": n["text"]}
                          for n in notes if date_from <= n["date"] <= date_to][:30],
        "yearly_record_entries": [{"date": x["date"], "text": x["text"]} for x in achievements],
        "needs_attention": [{"roll": x["roll"], "reasons": x["reasons"]} for x in await needs_attention(class_id, today)],
    }


# ---------------------------------------------------------------- mid-day meals (PM POSHAN)
async def meals_for_date(day: str) -> list[dict]:
    return await db.fetch(
        """SELECT c.id AS class_id, c.name AS class_name,
                  count(a.id) FILTER (WHERE a.status = 'P')::int AS present,
                  count(a.id)::int AS marked
           FROM classes c LEFT JOIN students s ON s.class_id = c.id AND s.active
           LEFT JOIN attendance a ON a.student_id = s.id AND a.date = %s
           GROUP BY c.id ORDER BY c.name""",
        day,
    )


async def meals_register(date_from: str, date_to: str) -> list[dict]:
    return await db.fetch(
        """SELECT a.date, c.name AS class_name, count(*) FILTER (WHERE a.status = 'P')::int AS meals
           FROM attendance a JOIN students s ON s.id = a.student_id JOIN classes c ON c.id = s.class_id
           WHERE a.date BETWEEN %s AND %s GROUP BY a.date, c.name ORDER BY a.date, c.name""",
        date_from, date_to,
    )


# ---------------------------------------------------------------- time saved
async def time_saved(today: str) -> dict:
    rates = settings.minutes_saved_map

    def minutes(counts: dict) -> tuple[float, dict]:
        d = counts["drafts"]
        parts = {
            "attendance": d.get("attendance", {}).get("n", 0) * rates.get("attendance", 0),
            "marks": d.get("marks", {}).get("marks_entries", 0) * rates.get("marks_entry", 0),
            "yearly_record": d.get("achievement", {}).get("n", 0) * rates.get("achievement", 0),
            "notes": d.get("note", {}).get("n", 0) * rates.get("note", 0),
            "lessons": d.get("lesson", {}).get("n", 0) * rates.get("lesson", 0),
            "documents": sum(n for k, n in counts["documents"].items() if k != "parent_message") * rates.get("document", 0),
            "messages": counts["documents"].get("parent_message", 0) * rates.get("message", 0),
            "circulars": counts["circulars"] * rates.get("circular", 0),
        }
        return round(sum(parts.values())), {k: round(v) for k, v in parts.items() if v}

    month_total, month_parts = minutes(await repo.committed_counts(today[:8] + "01"))
    all_total, _ = minutes(await repo.committed_counts(None))
    return {"month_minutes": month_total, "month_breakdown": month_parts, "total_minutes": all_total}
