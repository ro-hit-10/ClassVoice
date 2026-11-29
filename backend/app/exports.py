"""Clean exports for the head teacher and official portals: CSV and Excel."""

import csv
import io
import re

from openpyxl import Workbook
from openpyxl.styles import Font, PatternFill

from . import repo

XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"


def _render(fmt: str, sheet: str, header: list, rows: list[list], meta: list[str]) -> tuple[bytes, str, str]:
    if fmt == "xlsx":
        wb = Workbook()
        ws = wb.active
        ws.title = sheet[:31]
        for line in meta:
            ws.append([line])
            ws.cell(ws.max_row, 1).font = Font(bold=True)
        if meta:
            ws.append([])
        ws.append(header)
        for cell in ws[ws.max_row]:
            cell.font = Font(bold=True)
            cell.fill = PatternFill("solid", fgColor="E6EBFB")
        for r in rows:
            ws.append(r)
        for i, title in enumerate(header, start=1):
            ws.column_dimensions[ws.cell(1, i).column_letter].width = max(8, min(40, len(str(title)) + 4))
        buf = io.BytesIO()
        wb.save(buf)
        return buf.getvalue(), XLSX, "xlsx"
    buf = io.StringIO()
    writer = csv.writer(buf)
    writer.writerow(header)
    writer.writerows(rows)
    return ("﻿" + buf.getvalue()).encode("utf-8"), "text/csv; charset=utf-8", "csv"


def _safe(name: str) -> str:
    return re.sub(r"[^\w-]+", "_", name)


async def attendance(class_id: int, date_from: str, date_to: str, fmt: str):
    cls = await repo.get_class(class_id)
    roster = await repo.get_roster(class_id)
    records = await repo.attendance_range(class_id, date_from, date_to)
    dates = sorted({r["date"] for r in records})
    grid = {(r["roll_no"], r["date"]): r["status"] for r in records}
    header = ["Roll No", "Name", *dates, "Present", "Absent", "%"]
    rows = []
    for s in roster:
        marks = [grid.get((s["roll_no"], d), "") for d in dates]
        p, a = marks.count("P"), marks.count("A")
        rows.append([s["roll_no"], s["name"] or "", *marks, p, a, round(p / (p + a) * 100) if p + a else ""])
    body, ctype, ext = _render(fmt, f"Attendance {cls['name']}", header, rows,
                               [f"Attendance register - Class {cls['name']}", f"{date_from} to {date_to}"])
    return body, ctype, f"attendance_{_safe(cls['name'])}_{date_from}_{date_to}.{ext}"


async def marks(assessment_id: int, fmt: str):
    sheet = await repo.marks_sheet(assessment_id)
    a, data = sheet["assessment"], sheet["rows"]
    header = ["Roll No", "Name", f"Marks (out of {a['max_marks']:g})", "Percentage", "Remark"]
    rows = [[
        r["roll_no"], r["name"] or "",
        "AB" if r["absent"] else ("" if r["marks"] is None else r["marks"]),
        round(r["marks"] / a["max_marks"] * 100) if r["marks"] is not None and not r["absent"] else "",
        "Absent" if r["absent"] else ("Not entered" if r["marks"] is None else ""),
    ] for r in data]
    body, ctype, ext = _render(fmt, "Marks", header, rows, [
        f"{a['name']} - {a['subject']} - Class {a['class_name']}", f"Date: {a['held_on']}, Max marks: {a['max_marks']:g}"])
    return body, ctype, f"marks_{_safe(a['class_name'] + '_' + a['subject'] + '_' + a['name'])}.{ext}"


async def meals(date_from: str, date_to: str, fmt: str):
    """Mid-day meal (PM POSHAN) register: children present = meals served, per day and class."""
    from .insights import meals_register
    data = await meals_register(date_from, date_to)
    classes = sorted({r["class_name"] for r in data})
    dates = sorted({r["date"] for r in data})
    grid = {(r["date"], r["class_name"]): r["meals"] for r in data}
    header = ["Date", *[f"Class {c}" for c in classes], "Total"]
    rows = [[d, *[grid.get((d, c), 0) for c in classes], sum(grid.get((d, c), 0) for c in classes)] for d in dates]
    rows.append(["Total", *[sum(grid.get((d, c), 0) for d in dates) for c in classes], sum(r[-1] for r in rows)])
    body, ctype, ext = _render(fmt, "Mid-day meals", header, rows,
                               ["Mid-day meal register (PM POSHAN) - meals served = students present", f"{date_from} to {date_to}"])
    return body, ctype, f"midday_meals_{date_from}_{date_to}.{ext}"


async def remarks(class_id: int, term: str, fmt: str):
    cls = await repo.get_class(class_id)
    data = await repo.list_remarks(class_id, term)
    body, ctype, ext = _render(fmt, "Remarks", ["Roll No", "Name", "Remark"],
                               [[r["roll_no"], r["name"] or "", r["text"] or ""] for r in data],
                               [f"Report-card remarks - Class {cls['name']}", f"Term: {term}"])
    return body, ctype, f"remarks_{_safe(cls['name'] + '_' + term)}.{ext}"


async def achievements(date_from: str | None, date_to: str | None, fmt: str, teacher: str | None):
    data = await repo.list_achievements(date_from, date_to, 5000)
    header = ["Date", "Category", "Class", "Students", "Record"]
    rows = [[r["date"], r["category"], r["class_name"] or "", r["students_count"] or "", r["text"]] for r in data]
    title = "Teacher activity & achievement record" + (f" - {teacher}" if teacher else "")
    body, ctype, ext = _render(fmt, "Yearly record", header, rows, [title, f"{date_from or 'start'} to {date_to or 'today'}"])
    return body, ctype, f"teacher_record_{date_from or 'all'}_{date_to or 'today'}.{ext}"
