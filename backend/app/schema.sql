-- ClassVoice schema. Idempotent: safe to run on every boot.
-- Data minimisation: a student is only a roll number and an optional name.

CREATE TABLE IF NOT EXISTS settings (
  key   TEXT PRIMARY KEY,
  value JSONB NOT NULL
);

CREATE TABLE IF NOT EXISTS classes (
  id         SERIAL PRIMARY KEY,
  name       TEXT NOT NULL UNIQUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS students (
  id       SERIAL PRIMARY KEY,
  class_id INT NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
  roll_no  INT NOT NULL,
  name     TEXT,
  active   BOOLEAN NOT NULL DEFAULT true,
  UNIQUE (class_id, roll_no)
);

CREATE TABLE IF NOT EXISTS subjects (
  id      SERIAL PRIMARY KEY,
  name    TEXT NOT NULL UNIQUE,
  aliases TEXT[] NOT NULL DEFAULT '{}'
);

CREATE TABLE IF NOT EXISTS assessments (
  id         SERIAL PRIMARY KEY,
  class_id   INT NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
  subject_id INT NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
  name       TEXT NOT NULL,
  max_marks  NUMERIC NOT NULL CHECK (max_marks > 0),
  held_on    DATE NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (class_id, subject_id, name, held_on)
);

CREATE TABLE IF NOT EXISTS drafts (
  id           UUID PRIMARY KEY,
  session_id   TEXT,
  type         TEXT NOT NULL CHECK (type IN ('attendance', 'marks', 'achievement')),
  payload      JSONB NOT NULL,
  summary      JSONB NOT NULL,
  transcript   TEXT,
  language     TEXT,
  status       TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'committed', 'cancelled', 'superseded')),
  created_turn INT NOT NULL DEFAULT 0,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  decided_at   TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS drafts_status_idx ON drafts (status, created_at DESC);

CREATE TABLE IF NOT EXISTS attendance (
  id         SERIAL PRIMARY KEY,
  student_id INT NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  date       DATE NOT NULL,
  status     CHAR(1) NOT NULL CHECK (status IN ('P', 'A')),
  draft_id   UUID REFERENCES drafts(id) ON DELETE SET NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (student_id, date)
);

CREATE TABLE IF NOT EXISTS marks (
  id            SERIAL PRIMARY KEY,
  assessment_id INT NOT NULL REFERENCES assessments(id) ON DELETE CASCADE,
  student_id    INT NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  marks         NUMERIC,
  absent        BOOLEAN NOT NULL DEFAULT false,
  draft_id      UUID REFERENCES drafts(id) ON DELETE SET NULL,
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (assessment_id, student_id)
);

CREATE TABLE IF NOT EXISTS achievements (
  id             SERIAL PRIMARY KEY,
  date           DATE NOT NULL,
  text           TEXT NOT NULL,
  category       TEXT NOT NULL DEFAULT 'activity',
  class_id       INT REFERENCES classes(id) ON DELETE SET NULL,
  students_count INT,
  draft_id       UUID REFERENCES drafts(id) ON DELETE SET NULL,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS sync_queue (
  id         SERIAL PRIMARY KEY,
  draft_id   UUID REFERENCES drafts(id) ON DELETE CASCADE,
  type       TEXT NOT NULL,
  payload    JSONB NOT NULL,
  status     TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'synced', 'failed')),
  attempts   INT NOT NULL DEFAULT 0,
  last_error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  synced_at  TIMESTAMPTZ
);

-- Tables below belong to the bundled *demo school portal*, a stand-in for the
-- official education portal (e.g. a state MIS) until real API access is granted.
CREATE TABLE IF NOT EXISTS portal_records (
  id          SERIAL PRIMARY KEY,
  source_ref  TEXT NOT NULL UNIQUE,
  type        TEXT NOT NULL,
  payload     JSONB NOT NULL,
  received_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------------------
-- v2: teacher-centred features
-- ---------------------------------------------------------------------------

-- Parent contact and learning-support needs (inclusive education). Optional.
ALTER TABLE students ADD COLUMN IF NOT EXISTS guardian_phone TEXT;
ALTER TABLE students ADD COLUMN IF NOT EXISTS support_needs TEXT;

-- Several drafts can wait at once (an end-of-day debrief creates many).
-- dedupe_key: a corrected draft replaces the waiting draft for the same record.
ALTER TABLE drafts ADD COLUMN IF NOT EXISTS dedupe_key TEXT;
ALTER TABLE drafts DROP CONSTRAINT IF EXISTS drafts_type_check;
ALTER TABLE drafts ADD CONSTRAINT drafts_type_check
  CHECK (type IN ('attendance', 'marks', 'achievement', 'note', 'lesson', 'remark'));

-- Spoken observations about students; they feed report-card remarks.
CREATE TABLE IF NOT EXISTS student_notes (
  id         SERIAL PRIMARY KEY,
  student_id INT NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  date       DATE NOT NULL,
  text       TEXT NOT NULL,
  area       TEXT NOT NULL DEFAULT 'general',
  draft_id   UUID REFERENCES drafts(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS student_notes_student_idx ON student_notes (student_id, date DESC);

-- Syllabus per class and subject: ordered chapter titles and a target date.
CREATE TABLE IF NOT EXISTS syllabus (
  id          SERIAL PRIMARY KEY,
  class_id    INT NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
  subject_id  INT NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
  units       JSONB NOT NULL DEFAULT '[]',
  start_date  DATE,
  target_date DATE,
  UNIQUE (class_id, subject_id)
);

-- Daily teaching diary.
CREATE TABLE IF NOT EXISTS lessons (
  id              SERIAL PRIMARY KEY,
  class_id        INT NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
  subject_id      INT REFERENCES subjects(id) ON DELETE SET NULL,
  date            DATE NOT NULL,
  topic           TEXT NOT NULL,
  units_completed INT[] NOT NULL DEFAULT '{}',
  draft_id        UUID REFERENCES drafts(id) ON DELETE SET NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS lessons_class_idx ON lessons (class_id, date DESC);

-- Report-card (Holistic Progress Card) remarks per student and term.
CREATE TABLE IF NOT EXISTS remarks (
  student_id INT NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  term       TEXT NOT NULL,
  text       TEXT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (student_id, term)
);

-- Documents the assistant wrote: briefings, weekly reports, handovers, parent messages.
CREATE TABLE IF NOT EXISTS documents (
  id         SERIAL PRIMARY KEY,
  kind       TEXT NOT NULL,
  title      TEXT NOT NULL,
  body       TEXT NOT NULL,
  language   TEXT,
  meta       JSONB NOT NULL DEFAULT '{}',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS documents_kind_idx ON documents (kind, created_at DESC);

-- Government circulars and data requests, read by the assistant.
CREATE TABLE IF NOT EXISTS circulars (
  id             SERIAL PRIMARY KEY,
  filename       TEXT,
  title          TEXT NOT NULL,
  issued_by      TEXT,
  summary        TEXT NOT NULL,
  actions        JSONB NOT NULL DEFAULT '[]',
  data_requested JSONB NOT NULL DEFAULT '[]',
  deadline       DATE,
  language       TEXT,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- The teacher's to-do list (from circulars, or "remind me to ...").
CREATE TABLE IF NOT EXISTS reminders (
  id          SERIAL PRIMARY KEY,
  text        TEXT NOT NULL,
  due_date    DATE,
  done        BOOLEAN NOT NULL DEFAULT false,
  source      TEXT,
  circular_id INT REFERENCES circulars(id) ON DELETE CASCADE,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
