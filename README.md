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

![A teacher's day with ClassVoice](docs/user-flow.svg)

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

## Demo video

[![Watch the ClassVoice demo on YouTube](https://img.youtube.com/vi/RX6uaoHBr8M/hqdefault.jpg)](https://youtu.be/RX6uaoHBr8M)

Watch on YouTube: https://youtu.be/RX6uaoHBr8M
