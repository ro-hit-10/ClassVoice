# ClassVoice

**Speak once. The register fills itself.**

**Live app: https://classvoice-v0g6.onrender.com** · Demo school portal: https://classvoice-v0g6.onrender.com/portal

> Hosted on Render's free plan: if the app has been idle, the first visit takes about a minute to wake up.
> Allow the microphone when the browser asks (Chrome or Edge recommended).

ClassVoice is a voice-first record keeper for Indian school teachers. A teacher says
*"Class 6B, roll 4 aur 11 absent"* in class, hears the read-back, says *"haan"*, and the
attendance is saved and sent to the school portal. The same works for test marks and the
teacher's yearly activity and achievement record, in **English, Hindi, Marathi or a mix**.

Theme: **Inclusive education**.

## What a teacher can do

| | |
|---|---|
| **Speak records** | Attendance, test marks, the teaching diary, notes about a child and the yearly record, in one sentence each. Several records in one breath ("end of day") become separate drafts confirmed with one "yes". |
| **Guided entry** | The app shows Roll 1, Roll 2 ...; the teacher answers "present" or "18". Ideal for entering marks from a pile of answer sheets. |
| **Roll-call listening** | The phone listens to a normal roll call in class; anyone without a clear reply is flagged "not sure", never marked absent silently. |
| **Daily briefing** | On opening: missing marks, students absent several days, reminders due, syllabus behind. |
| **Needs attention** | Chronic absence, low attendance and falling marks, with a parent WhatsApp message in Marathi, Hindi or English ready to send. |
| **Report-card remarks** | Holistic Progress Card (NEP 2020) remarks written from marks, attendance and the teacher's own spoken notes; the teacher edits and saves. |
| **Syllabus progress** | "Finished chapter 7" updates progress against the term target; the class is flagged behind / on track / ahead. |
| **Circulars** | A photo, PDF or forwarded WhatsApp notice is explained in the teacher's language; tasks become to-dos with deadlines; the data reply is drafted from saved records. |
| **School today** | Mid-day meal (PM POSHAN) counts from attendance, 14-day trend, weekly report and substitute handover in one tap, and the time ClassVoice saved. |

---

## Run it

Requirements: [Docker Desktop](https://www.docker.com/products/docker-desktop/).

```bash
docker compose up --build
```

Open **http://localhost:3000**. No `.env` or API keys are needed to start; voice commands
show "key not set" until a key is added. Demo classes 6B and 8A are loaded on first start.
The demo school portal is at **http://localhost:3000/portal**.

### Add keys

```bash
cp .env.example .env        # fill in the keys
docker compose up --build
```

| Variable | Enables |
|---|---|
| `GEMINI_API_KEY` | The AI agent (LangGraph + Gemini). Free key: https://aistudio.google.com/apikey |
| `SARVAM_API_KEY` | Indian-language speech-to-text and read-back voice. Without it the browser's voice is used. https://dashboard.sarvam.ai |

All settings are listed in [.env.example](.env.example).

---

## Architecture

![ClassVoice architecture](docs/architecture.png)

The browser talks only to the ClassVoice server; the server calls Sarvam (speech) and Gemini (agent), so API keys never reach the device.

```
Teacher speaks -> browser records -> FastAPI -> Sarvam speech-to-text (text + language)
  -> LangGraph agent (Gemini + tools, validated against Postgres) -> draft + spoken read-back (Sarvam TTS)
  -> teacher says "haan / yes" -> saved to Postgres -> sync worker -> school portal
                                                   -> insights, reports, Excel/CSV exports
```

**Backend:** Python 3.12, FastAPI, LangGraph, LangChain (`langchain-google-genai`), psycopg 3, PostgreSQL.

### The agent (LangGraph)

[backend/app/agent/graph.py](backend/app/agent/graph.py)

```
START -> agent --tool calls--> tools --> agent ... --> reply_to_teacher --> finish
                                                                            |
                         END <-- no draft waiting -------------------------+
                         human_review <-- draft waiting: interrupt() until the teacher answers --> agent
```

| Part | Implementation |
|---|---|
| Brain | LangChain chat model (Gemini) with tools bound, `tool_choice="any"`: every step is a tool call and every turn ends with `reply_to_teacher` |
| Tools (18) | [backend/app/agent/tools.py](backend/app/agent/tools.py). Look-ups: `list_classes`, `get_class_roster`, `list_subjects_and_tests`. Drafts of official records: `draft_attendance`, `draft_marks`, `draft_achievement`, `draft_student_note`, `draft_lesson`, `confirm_pending_draft`, `cancel_pending_draft`. Insight: `query_records`, `find_students_needing_attention`, `get_student_profile`, `get_class_overview`. Actions: `prepare_parent_message`, `share_document`, `add_reminder`. Answer: `reply_to_teacher` |
| Memory | LangGraph `AsyncPostgresSaver` checkpointer: one thread per teacher session, survives restarts |
| Human in the loop | Prepared drafts (several can wait at once) pause the graph with `interrupt()`. Nothing is written to the records until the teacher answers and the agent calls `confirm_pending_draft`, which also checks that the teacher spoke after the read-back |
| Writer | [backend/app/agent/writer.py](backend/app/agent/writer.py): one structured model call per button (briefing, report-card remarks, reading a circular from a photo/PDF, parent message, weekly report, handover), over facts gathered from the database |
| Prompt | [backend/app/agent/prompts/system.md](backend/app/agent/prompts/system.md), filled with live context (date, classes, waiting draft, detected language) |

**No rule-based parsing.** The agent interprets everything the teacher says: languages, number
words, Devanagari digits, relative dates, misheard words, spoken class names, yes/no and corrections.
Tools accept only exact values and validate them against the database (does the roll exist, are the
marks within the maximum). When a value is wrong, the tool returns the valid options and the agent corrects itself.

**Nothing hard-coded.** Classes, roll lists, subjects (with the names teachers use for them),
tests and maximum marks are data, managed in the app. Model, provider, languages and integrations
are environment variables.

**Privacy.** Students are stored as roll numbers with optional names. Names are not sent to the
AI provider unless `AGENT_SHARE_STUDENT_NAMES=true`.

**Portal.** Confirmed records go to a Postgres-backed sync queue and are pushed to `PORTAL_SYNC_URL`
with retries. Until official access is granted, this is the bundled demo portal, which shows each form
filling itself. CSV and Excel exports cover portals that only accept uploads.

**Offline.** The web app is an installable PWA. Without internet, entries are queued on the device and
processed when the connection returns.

## Project layout

```
backend/
  app/
    main.py            FastAPI app, startup, static files
    config.py          settings from environment variables
    db.py, schema.sql  Postgres pool and schema
    repo.py            data access, transactional commit of confirmed drafts
    routes.py          REST API (records, drafts, speech, exports)
    features.py        REST API (insights, students, syllabus, remarks, documents, circulars, reminders)
    insights.py        needs-attention, profiles, syllabus progress, meals, time saved
    agent/             LangGraph graph, tools, service, writer, system prompt
    speech/sarvam.py   Sarvam speech-to-text and text-to-speech
    exports.py         CSV / Excel
    sync.py, portal.py portal sync worker and demo portal API
  run.py               local dev launcher
  tests/agent_e2e.py   end-to-end conversation test
  requirements.txt
public/                web app (PWA) and demo portal UI
```

## Local development (without Docker for the backend)

```bash
python -m venv .venv
.venv\Scripts\activate            # Windows   (source .venv/bin/activate on macOS/Linux)
pip install -r backend/requirements.txt
docker compose up -d db           # Postgres on 127.0.0.1:5433
set DATABASE_URL=postgresql://classvoice:classvoice@127.0.0.1:5433/classvoice
python backend/run.py
```

API docs: http://localhost:3000/api/docs

## Test

The agent test talks to the real model, spaced out to stay within free-tier limits:

```bash
python backend/tests/agent_e2e.py http://localhost:3000 20
```

## Deploy

Microphone access needs **HTTPS**. On [Render](https://render.com): *New → Blueprint* → select this repo;
[render.yaml](render.yaml) creates the web service and a Postgres database. Add `GEMINI_API_KEY`
and `SARVAM_API_KEY` in the dashboard.

The live demo at **https://classvoice-v0g6.onrender.com** is deployed this way (Singapore region, the closest
Render region to India). A production deployment for schools should run in India (for example AWS Mumbai,
Azure Central India or NIC MeghRaj) to keep student data in the country; the same Docker image runs there unchanged.
