-- Rafiq schema. Idempotent: runs on every boot.
-- status in reminders: pending | sending | sent | failed | canceled
-- users.role: owner | member        users.status: active | blocked

CREATE TABLE IF NOT EXISTS users (
  id               SERIAL PRIMARY KEY,
  chat_id          TEXT UNIQUE,               -- Telegram chat id
  display_name     TEXT,
  role             TEXT NOT NULL DEFAULT 'member',
  status           TEXT NOT NULL DEFAULT 'active',
  invite_code      TEXT UNIQUE,               -- the invite code the member used (single use)
  timezone         TEXT NOT NULL DEFAULT 'Africa/Cairo',
  last_summary_day DATE,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_seen_at     TIMESTAMPTZ
);
-- a single owner in the personal edition
CREATE UNIQUE INDEX IF NOT EXISTS users_one_owner ON users (role) WHERE role = 'owner';

-- reserved for a later API: access token hash per user (not used yet)
ALTER TABLE users ADD COLUMN IF NOT EXISTS api_token_hash TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS users_api_token_idx ON users (api_token_hash) WHERE api_token_hash IS NOT NULL;

CREATE TABLE IF NOT EXISTS messages (
  id           BIGSERIAL PRIMARY KEY,
  user_id      INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role         TEXT NOT NULL,              -- user | assistant | tool
  content      TEXT NOT NULL DEFAULT '',
  tool_calls   JSONB,
  tool_call_id TEXT,
  tool_name    TEXT,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS messages_user_idx ON messages (user_id, id DESC);

-- message kind (text/voice/image/file) so the admin panel can label it accurately.
ALTER TABLE messages ADD COLUMN IF NOT EXISTS kind TEXT;
-- when Rafiq read the user message (the double read mark).
ALTER TABLE messages ADD COLUMN IF NOT EXISTS read_at TIMESTAMPTZ;

CREATE TABLE IF NOT EXISTS notes (
  id         BIGSERIAL PRIMARY KEY,
  user_id    INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title      TEXT NOT NULL,
  body       TEXT NOT NULL,
  tags       TEXT[] NOT NULL DEFAULT '{}',
  slug       TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS notes_user_idx ON notes (user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS reminders (
  id         BIGSERIAL PRIMARY KEY,
  user_id    INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  text       TEXT NOT NULL,
  due_at     TIMESTAMPTZ NOT NULL,
  status     TEXT NOT NULL DEFAULT 'pending',
  attempts   INT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  sent_at    TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS reminders_due_idx ON reminders (status, due_at);

CREATE TABLE IF NOT EXISTS telegram_updates (
  update_id   BIGINT PRIMARY KEY,
  received_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS error_log (
  id         BIGSERIAL PRIMARY KEY,
  source     TEXT NOT NULL,
  message    TEXT NOT NULL,
  stack      TEXT,
  context    JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS error_log_created_idx ON error_log (created_at DESC);

-- the last location the user sent (location pin or live location). One row per user.
CREATE TABLE IF NOT EXISTS user_locations (
  user_id    INT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  lat        DOUBLE PRECISION NOT NULL,
  lon        DOUBLE PRECISION NOT NULL,
  accuracy_m DOUBLE PRECISION,
  live       BOOLEAN NOT NULL DEFAULT false,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- code changes requested from chat: every change on a branch and a PR, and the owner does the merge.
CREATE TABLE IF NOT EXISTS self_edits (
  id          BIGSERIAL PRIMARY KEY,
  user_id     INT REFERENCES users(id) ON DELETE SET NULL,
  branch      TEXT NOT NULL,
  pr_number   INT,
  pr_url      TEXT,
  summary     TEXT NOT NULL DEFAULT '',
  files       JSONB NOT NULL DEFAULT '[]',
  status      TEXT NOT NULL DEFAULT 'pr_open',
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  verified_at TIMESTAMPTZ,
  reason      TEXT
);
CREATE INDEX IF NOT EXISTS self_edits_open_idx ON self_edits (status);

-- The live database predates some columns, and CREATE TABLE IF NOT EXISTS does not
-- add them. So each column is added on its own (IF NOT EXISTS) so the code works on
-- an old database the same as a new one.
ALTER TABLE self_edits ADD COLUMN IF NOT EXISTS summary TEXT NOT NULL DEFAULT '';
ALTER TABLE self_edits ADD COLUMN IF NOT EXISTS files JSONB NOT NULL DEFAULT '[]';
ALTER TABLE self_edits ADD COLUMN IF NOT EXISTS pr_number INT;
ALTER TABLE self_edits ADD COLUMN IF NOT EXISTS pr_url TEXT;
ALTER TABLE self_edits ADD COLUMN IF NOT EXISTS reason TEXT;
ALTER TABLE self_edits ADD COLUMN IF NOT EXISTS verified_at TIMESTAMPTZ;

-- improvement loop: baseline before the merge, deploy time, and auto-revert state.
ALTER TABLE self_edits ADD COLUMN IF NOT EXISTS baseline JSONB;
ALTER TABLE self_edits ADD COLUMN IF NOT EXISTS deploy_started_at TIMESTAMPTZ;
ALTER TABLE self_edits ADD COLUMN IF NOT EXISTS reverted_at TIMESTAMPTZ;
ALTER TABLE self_edits ADD COLUMN IF NOT EXISTS revert_of BIGINT;
ALTER TABLE self_edits ADD COLUMN IF NOT EXISTS merged_commit TEXT;

-- provider events: every failure and every switch is recorded so the owner can see which one fails.
CREATE TABLE IF NOT EXISTS provider_events (
  id         BIGSERIAL PRIMARY KEY,
  provider   TEXT NOT NULL,
  kind       TEXT NOT NULL,
  error      TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS provider_events_created_idx ON provider_events (created_at DESC);

-- small internal settings (like the web session signing key) so they survive a deploy.
CREATE TABLE IF NOT EXISTS settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- web password: scrypt with a salt, never plain text and never a simple hash.
CREATE TABLE IF NOT EXISTS web_credentials (
  user_id       INT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  password_hash TEXT NOT NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- password setup token: only its hash is stored, valid for 15 minutes, single use.
CREATE TABLE IF NOT EXISTS web_setup_tokens (
  id         BIGSERIAL PRIMARY KEY,
  user_id    INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TIMESTAMPTZ NOT NULL,
  used_at    TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- optional username for web sign-in, separate from the display name that comes from Telegram.
ALTER TABLE users ADD COLUMN IF NOT EXISTS web_username TEXT;
-- user preferences from chat: language and theme are stored so they follow the user across devices.
ALTER TABLE users ADD COLUMN IF NOT EXISTS lang TEXT NOT NULL DEFAULT 'en';
ALTER TABLE users ADD COLUMN IF NOT EXISTS theme TEXT NOT NULL DEFAULT 'light';
CREATE UNIQUE INDEX IF NOT EXISTS users_web_username_idx ON users (lower(web_username)) WHERE web_username IS NOT NULL;

-- links external sign-in accounts (Google) to the user account inside Rafiq.
CREATE TABLE IF NOT EXISTS web_identities (
  provider   TEXT NOT NULL,
  subject    TEXT NOT NULL,
  email      TEXT,
  user_id    INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (provider, subject)
);

-- failed sign-in attempts up to the rate limit (5 per quarter hour).
CREATE TABLE IF NOT EXISTS login_attempts (
  id         BIGSERIAL PRIMARY KEY,
  username   TEXT NOT NULL,
  ip         TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS login_attempts_time_idx ON login_attempts (created_at DESC);

-- daily backup log (the day it was sent and the file size).
CREATE TABLE IF NOT EXISTS backups (
  day        DATE PRIMARY KEY,
  bytes      INT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- daily usage counter per user: messages, searches, images, video. So one user
-- cannot use up the whole owner quota, and the counter stays correct after a restart.
CREATE TABLE IF NOT EXISTS usage_daily (
  user_id  INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  day      DATE NOT NULL,
  messages INT NOT NULL DEFAULT 0,
  searches INT NOT NULL DEFAULT 0,
  images   INT NOT NULL DEFAULT 0,
  videos   INT NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, day)
);
-- editing an existing image (Cloudflare): its own counter so the daily Neurons
-- are not used up by one user, and the owner is counted too.
ALTER TABLE usage_daily ADD COLUMN IF NOT EXISTS image_edits INT NOT NULL DEFAULT 0;

-- ties each error to its owner so the owner can see each member errors separately.
ALTER TABLE error_log ADD COLUMN IF NOT EXISTS user_id INT REFERENCES users(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS error_log_user_idx ON error_log (user_id, created_at DESC);

-- Mustaqil projects Rafiq has seen. The link is the key, so each project is seen only once.
CREATE TABLE IF NOT EXISTS job_posts (
  id           BIGSERIAL PRIMARY KEY,
  link         TEXT NOT NULL UNIQUE,
  title        TEXT NOT NULL,
  summary      TEXT NOT NULL DEFAULT '',
  published_at TEXT,
  found_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS job_posts_found_idx ON job_posts (found_at DESC);

-- expenses. status = pending until the user confirms from the button, and reports count
-- only confirmed rows, so a misread never enters the totals.
CREATE TABLE IF NOT EXISTS expenses (
  id           BIGSERIAL PRIMARY KEY,
  user_id      INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  amount       NUMERIC(12,2) NOT NULL,
  currency     TEXT NOT NULL DEFAULT 'EGP',
  category     TEXT NOT NULL DEFAULT 'other',
  note         TEXT NOT NULL DEFAULT '',
  spent_at     DATE NOT NULL DEFAULT CURRENT_DATE,
  status       TEXT NOT NULL DEFAULT 'pending',
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  confirmed_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS expenses_user_month_idx ON expenses (user_id, spent_at DESC);

-- long-term facts about the user ("remember that ..."). Each fact has a created
-- and an updated timestamp, and if a fact changes we update it instead of duplicating it.
CREATE TABLE IF NOT EXISTS facts (
  id         BIGSERIAL PRIMARY KEY,
  user_id    INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  fact       TEXT NOT NULL,
  active     BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS facts_user_idx ON facts (user_id, active, updated_at DESC);

-- economic news that passed the filter. The link is the key, so each item is sent once.
CREATE TABLE IF NOT EXISTS news_items (
  id      BIGSERIAL PRIMARY KEY,
  link    TEXT NOT NULL UNIQUE,
  title   TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  found_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- send mark for notifications: the news item or project is recorded when it arrives, and is only sent
-- inside the human window (8am to 10pm). Anything outside waits.
ALTER TABLE news_items ADD COLUMN IF NOT EXISTS sent_at TIMESTAMPTZ;
ALTER TABLE job_posts  ADD COLUMN IF NOT EXISTS sent_at TIMESTAMPTZ;
CREATE INDEX IF NOT EXISTS news_unsent_idx ON news_items (sent_at) WHERE sent_at IS NULL;
CREATE INDEX IF NOT EXISTS jobs_unsent_idx ON job_posts (sent_at) WHERE sent_at IS NULL;

-- rolling conversation summary: it goes into the prompt instead of sending the whole history every time.
CREATE TABLE IF NOT EXISTS summaries (
  user_id      INT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  summary      TEXT NOT NULL,
  covered_until BIGINT NOT NULL DEFAULT 0,
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- news message log: so we can cap it at two messages a day.
CREATE TABLE IF NOT EXISTS news_digests (
  id      BIGSERIAL PRIMARY KEY,
  sent_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  items   INT NOT NULL DEFAULT 0
);

-- semantic memory (pgvector). The extension is not guaranteed to be available in every environment
-- (PGlite in the tests, for example), so it runs in a block that catches the error, and the table is created
-- only if the vector type really exists. The code handles its absence quietly.
DO $$
BEGIN
  CREATE EXTENSION IF NOT EXISTS vector;
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'pgvector is not available here, skipping';
END $$;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_type WHERE typname = 'vector') THEN
    CREATE TABLE IF NOT EXISTS memory_chunks (
      id         BIGSERIAL PRIMARY KEY,
      user_id    INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      source     TEXT NOT NULL,
      ref_id     TEXT NOT NULL,
      content    TEXT NOT NULL,
      embedding  vector(768),
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      UNIQUE (user_id, source, ref_id)
    );
    CREATE INDEX IF NOT EXISTS memory_chunks_user_idx ON memory_chunks (user_id);
  END IF;
END $$;

-- chat media (images and voice) so it shows in the web chat and not only as text.
CREATE TABLE IF NOT EXISTS media (
  id         BIGSERIAL PRIMARY KEY,
  user_id    INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind       TEXT NOT NULL DEFAULT 'file',
  mime       TEXT NOT NULL DEFAULT 'application/octet-stream',
  bytes      BYTEA NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS media_user_idx ON media (user_id, id DESC);

-- meetings: audio recording -> transcript attributed per speaker -> summary and action points.
-- status: recording | transcribing | analyzing | ready | failed
CREATE TABLE IF NOT EXISTS meetings (
  id           BIGSERIAL PRIMARY KEY,
  user_id      INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title        TEXT NOT NULL DEFAULT '',
  status       TEXT NOT NULL DEFAULT 'recording',
  duration_sec INT NOT NULL DEFAULT 0,
  chunk_count  INT NOT NULL DEFAULT 0,
  summary      TEXT,
  analysis     JSONB,
  analysis_attempts INT NOT NULL DEFAULT 0,
  error        TEXT,
  lang         TEXT,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS meetings_user_idx ON meetings (user_id, id DESC);
CREATE INDEX IF NOT EXISTS meetings_status_idx ON meetings (status);
ALTER TABLE meetings ADD COLUMN IF NOT EXISTS analysis_attempts INT NOT NULL DEFAULT 0;
ALTER TABLE meetings ADD COLUMN IF NOT EXISTS lang TEXT;
ALTER TABLE meetings ADD COLUMN IF NOT EXISTS gap_sec INT NOT NULL DEFAULT 0;
-- silence trimming is optional: on by default, and the user can reprocess from the
-- full original audio at any time.
ALTER TABLE meetings ADD COLUMN IF NOT EXISTS trim_silence BOOLEAN NOT NULL DEFAULT true;

CREATE TABLE IF NOT EXISTS meeting_chunks (
  id         BIGSERIAL PRIMARY KEY,
  meeting_id BIGINT NOT NULL REFERENCES meetings(id) ON DELETE CASCADE,
  idx        INT NOT NULL,
  bytes      INT NOT NULL DEFAULT 0,
  mime       TEXT,
  file_path  TEXT,
  status     TEXT NOT NULL DEFAULT 'pending',  -- pending | done | failed
  segments   JSONB,
  voices     JSONB,
  error      TEXT,
  lang       TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (meeting_id, idx)
);
CREATE INDEX IF NOT EXISTS meeting_chunks_pending_idx ON meeting_chunks (status, meeting_id, idx);
-- attempt count: transient errors (503/429) are retried instead of marking the chunk failed.
ALTER TABLE meeting_chunks ADD COLUMN IF NOT EXISTS attempts INT NOT NULL DEFAULT 0;
ALTER TABLE meeting_chunks ADD COLUMN IF NOT EXISTS lang TEXT;
-- long silence gaps removed from the chunk before transcription: [{at, sec}]
ALTER TABLE meeting_chunks ADD COLUMN IF NOT EXISTS gaps JSONB;
ALTER TABLE meeting_chunks ADD COLUMN IF NOT EXISTS duration_sec INT;

CREATE TABLE IF NOT EXISTS meeting_speakers (
  meeting_id BIGINT NOT NULL REFERENCES meetings(id) ON DELETE CASCADE,
  label      TEXT NOT NULL,
  name       TEXT,
  gender     TEXT,
  voice      TEXT,
  PRIMARY KEY (meeting_id, label)
);

-- the owner commitments from meetings (action points and their owner).
-- status: open | done | dropped
CREATE TABLE IF NOT EXISTS tasks (
  id         BIGSERIAL PRIMARY KEY,
  user_id    INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  text       TEXT NOT NULL,
  due_text   TEXT,
  due_at     TIMESTAMPTZ,
  status     TEXT NOT NULL DEFAULT 'open',
  source     TEXT NOT NULL DEFAULT 'meeting',
  meeting_id BIGINT REFERENCES meetings(id) ON DELETE SET NULL,
  point_key  TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  done_at    TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS tasks_open_idx ON tasks (user_id, status, id DESC);
CREATE UNIQUE INDEX IF NOT EXISTS tasks_meeting_point_idx ON tasks (meeting_id, point_key) WHERE meeting_id IS NOT NULL AND point_key IS NOT NULL;