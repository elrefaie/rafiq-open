-- رفيق (Rafiq) schema. Idempotent: runs on every boot.
-- status in reminders: pending | sending | sent | failed | canceled
-- users.role: owner | member        users.status: active | blocked

CREATE TABLE IF NOT EXISTS users (
  id               SERIAL PRIMARY KEY,
  chat_id          TEXT UNIQUE,               -- تليجرام chat id
  display_name     TEXT,
  role             TEXT NOT NULL DEFAULT 'member',
  status           TEXT NOT NULL DEFAULT 'active',
  invite_code      TEXT UNIQUE,               -- الكود اللي العضو دخل بيه (بيتستهلك مرة واحدة)
  timezone         TEXT NOT NULL DEFAULT 'Africa/Cairo',
  last_summary_day DATE,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_seen_at     TIMESTAMPTZ
);
-- مالك واحد بس في النسخة الشخصية
CREATE UNIQUE INDEX IF NOT EXISTS users_one_owner ON users (role) WHERE role = 'owner';

-- جاهز للـ API بعدين: هاش توكن الوصول لكل مستخدم (مش مستخدم دلوقتي)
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

-- نوع الرسالة (نص/فويس/صورة/ملف) عشان لوحة الإدارة توضّحه بدقة.
ALTER TABLE messages ADD COLUMN IF NOT EXISTS kind TEXT;
-- وقت ما رفيق قرا رسالة المستخدم (علامة القراءة المزدوجة).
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

-- آخر موقع بعته المستخدم (location pin أو live location). صف واحد لكل مستخدم.
CREATE TABLE IF NOT EXISTS user_locations (
  user_id    INT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  lat        DOUBLE PRECISION NOT NULL,
  lon        DOUBLE PRECISION NOT NULL,
  accuracy_m DOUBLE PRECISION,
  live       BOOLEAN NOT NULL DEFAULT false,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- تعديلات الكود المطلوبة من الشات: كل تعديل على فرع وPR، والمالك هو اللي بيدمج.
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

-- قاعدة البيانات الحية أقدم من بعض الأعمدة، وCREATE TABLE IF NOT EXISTS مش
-- بيضيفها. فبنضيف كل عمود على حدة (IF NOT EXISTS) عشان الكود يشتغل على
-- القاعدة القديمة زي الجديدة.
ALTER TABLE self_edits ADD COLUMN IF NOT EXISTS summary TEXT NOT NULL DEFAULT '';
ALTER TABLE self_edits ADD COLUMN IF NOT EXISTS files JSONB NOT NULL DEFAULT '[]';
ALTER TABLE self_edits ADD COLUMN IF NOT EXISTS pr_number INT;
ALTER TABLE self_edits ADD COLUMN IF NOT EXISTS pr_url TEXT;
ALTER TABLE self_edits ADD COLUMN IF NOT EXISTS reason TEXT;
ALTER TABLE self_edits ADD COLUMN IF NOT EXISTS verified_at TIMESTAMPTZ;

-- حلقة التطوير: خط أساس قبل الدمج، ووقت النشر، وحالة الرجوع التلقائي.
ALTER TABLE self_edits ADD COLUMN IF NOT EXISTS baseline JSONB;
ALTER TABLE self_edits ADD COLUMN IF NOT EXISTS deploy_started_at TIMESTAMPTZ;
ALTER TABLE self_edits ADD COLUMN IF NOT EXISTS reverted_at TIMESTAMPTZ;
ALTER TABLE self_edits ADD COLUMN IF NOT EXISTS revert_of BIGINT;
ALTER TABLE self_edits ADD COLUMN IF NOT EXISTS merged_commit TEXT;

-- أحداث المزوّدين: كل فشل وكل تبديل بيتسجل عشان المالك يشوف مين بيقع.
CREATE TABLE IF NOT EXISTS provider_events (
  id         BIGSERIAL PRIMARY KEY,
  provider   TEXT NOT NULL,
  kind       TEXT NOT NULL,
  error      TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS provider_events_created_idx ON provider_events (created_at DESC);

-- إعدادات داخلية صغيرة (زي مفتاح توقيع جلسات الويب) عشان تفضل بعد النشر.
CREATE TABLE IF NOT EXISTS settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- باسورد الويب: scrypt بالـsalt، مش نص خام ولا هاش بسيط.
CREATE TABLE IF NOT EXISTS web_credentials (
  user_id       INT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  password_hash TEXT NOT NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- توكن إعداد الباسورد: بنحفظ هاشه بس، وصلاحيته ١٥ دقيقة، واستخدام واحد.
CREATE TABLE IF NOT EXISTS web_setup_tokens (
  id         BIGSERIAL PRIMARY KEY,
  user_id    INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TIMESTAMPTZ NOT NULL,
  used_at    TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- اسم مستخدم اختياري للدخول على الويب، غير اسم العرض اللي جاي من تليجرام.
ALTER TABLE users ADD COLUMN IF NOT EXISTS web_username TEXT;
-- تفضيلات المستخدم من الشات: اللغة والثيم بيتحفظوا عشان يفضلوا معاه على كل جهاز.
ALTER TABLE users ADD COLUMN IF NOT EXISTS lang TEXT NOT NULL DEFAULT 'en';
ALTER TABLE users ADD COLUMN IF NOT EXISTS theme TEXT NOT NULL DEFAULT 'light';
CREATE UNIQUE INDEX IF NOT EXISTS users_web_username_idx ON users (lower(web_username)) WHERE web_username IS NOT NULL;

-- ربط حسابات الدخول الخارجية (جوجل) بحساب المستخدم جوه رفيق.
CREATE TABLE IF NOT EXISTS web_identities (
  provider   TEXT NOT NULL,
  subject    TEXT NOT NULL,
  email      TEXT,
  user_id    INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (provider, subject)
);

-- محاولات الدخول الفاشلة لحد المعدل (٥ كل ربع ساعة).
CREATE TABLE IF NOT EXISTS login_attempts (
  id         BIGSERIAL PRIMARY KEY,
  username   TEXT NOT NULL,
  ip         TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS login_attempts_time_idx ON login_attempts (created_at DESC);

-- سجل النسخ الاحتياطية اليومية (اليوم اللي اتبعتت فيه وحجم الملف).
CREATE TABLE IF NOT EXISTS backups (
  day        DATE PRIMARY KEY,
  bytes      INT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- عدّاد الاستخدام اليومي لكل مستخدم: رسايل/بحث/صور/فيديو. عشان مستخدم واحد
-- ما يستهلكش حصة المالك كلها، والعدّاد يفضل صح بعد أي إعادة تشغيل.
CREATE TABLE IF NOT EXISTS usage_daily (
  user_id  INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  day      DATE NOT NULL,
  messages INT NOT NULL DEFAULT 0,
  searches INT NOT NULL DEFAULT 0,
  images   INT NOT NULL DEFAULT 0,
  videos   INT NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, day)
);
-- تعديل صورة موجودة (Cloudflare): عدّاد لوحده عشان الـNeurons اليومية
-- مايستهلكهاش مستخدم واحد، والمالك نفسه محسوب.
ALTER TABLE usage_daily ADD COLUMN IF NOT EXISTS image_edits INT NOT NULL DEFAULT 0;

-- ربط الخطأ بصاحبه عشان المالك يشوف أخطاء كل عضو لوحده.
ALTER TABLE error_log ADD COLUMN IF NOT EXISTS user_id INT REFERENCES users(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS error_log_user_idx ON error_log (user_id, created_at DESC);

-- مشاريع مستقل اللي شافها رفيق. اللينك هو المفتاح، فأي مشروع بيتشاف مرة واحدة بس.
CREATE TABLE IF NOT EXISTS job_posts (
  id           BIGSERIAL PRIMARY KEY,
  link         TEXT NOT NULL UNIQUE,
  title        TEXT NOT NULL,
  summary      TEXT NOT NULL DEFAULT '',
  published_at TEXT,
  found_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS job_posts_found_idx ON job_posts (found_at DESC);

-- المصاريف. status = pending لحد ما المستخدم يأكد من الزرار، والتقارير بتحسب
-- confirmed بس، عشان أي فهم غلط ما يدخلش الحساب.
CREATE TABLE IF NOT EXISTS expenses (
  id           BIGSERIAL PRIMARY KEY,
  user_id      INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  amount       NUMERIC(12,2) NOT NULL,
  currency     TEXT NOT NULL DEFAULT 'EGP',
  category     TEXT NOT NULL DEFAULT 'تاني',
  note         TEXT NOT NULL DEFAULT '',
  spent_at     DATE NOT NULL DEFAULT CURRENT_DATE,
  status       TEXT NOT NULL DEFAULT 'pending',
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  confirmed_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS expenses_user_month_idx ON expenses (user_id, spent_at DESC);

-- حقائق طويلة المدى عن المستخدم («افتكر إن…»). لكل حقيقة تاريخ إنشاء
-- وتاريخ آخر تحديث، ولو الحقيقة اتغيّرت بنحدّثها بدل ما نكررها.
CREATE TABLE IF NOT EXISTS facts (
  id         BIGSERIAL PRIMARY KEY,
  user_id    INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  fact       TEXT NOT NULL,
  active     BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS facts_user_idx ON facts (user_id, active, updated_at DESC);

-- الأخبار الاقتصادية اللي عدّت الفلتر. اللينك مفتاح، فكل خبر بيتبعت مرة واحدة.
CREATE TABLE IF NOT EXISTS news_items (
  id      BIGSERIAL PRIMARY KEY,
  link    TEXT NOT NULL UNIQUE,
  title   TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  found_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- علامة الإرسال للإشعارات: الخبر/المشروع بيتسجل وقت ما ييجي، وبيتبعت بس
-- جوه النافذة الإنسانية (٨ الصبح لـ١٠ بالليل). اللي برّه النافذة بيستنى.
ALTER TABLE news_items ADD COLUMN IF NOT EXISTS sent_at TIMESTAMPTZ;
ALTER TABLE job_posts  ADD COLUMN IF NOT EXISTS sent_at TIMESTAMPTZ;
CREATE INDEX IF NOT EXISTS news_unsent_idx ON news_items (sent_at) WHERE sent_at IS NULL;
CREATE INDEX IF NOT EXISTS jobs_unsent_idx ON job_posts (sent_at) WHERE sent_at IS NULL;

-- ملخص متجدد للمحادثة: بيتحط في البرومبت بدل ما نبعت كل التاريخ كل مرة.
CREATE TABLE IF NOT EXISTS summaries (
  user_id      INT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  summary      TEXT NOT NULL,
  covered_until BIGINT NOT NULL DEFAULT 0,
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- سجل رسايل الأخبار: عشان نحدد حد أقصى رسالتين في اليوم.
CREATE TABLE IF NOT EXISTS news_digests (
  id      BIGSERIAL PRIMARY KEY,
  sent_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  items   INT NOT NULL DEFAULT 0
);

-- الذاكرة الدلالية (pgvector). الإضافة مش مضمونة تكون متاحة في كل بيئة
-- (PGlite في الاختبارات مثلًا)، فبنعملها في بلوك بيمسك الخطأ، والجدول بيتعمل
-- بس لو نوع vector موجود فعلًا. الكود بيتعامل مع غيابه بهدوء.
DO $$
BEGIN
  CREATE EXTENSION IF NOT EXISTS vector;
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'pgvector مش متاح هنا، هستنى';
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

-- وسائط المحادثة (صور/فويس) عشان تتعرض في الشات على الويب مش كنص بس.
CREATE TABLE IF NOT EXISTS media (
  id         BIGSERIAL PRIMARY KEY,
  user_id    INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind       TEXT NOT NULL DEFAULT 'file',
  mime       TEXT NOT NULL DEFAULT 'application/octet-stream',
  bytes      BYTEA NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS media_user_idx ON media (user_id, id DESC);

-- الاجتماعات: تسجيل صوتي → نص منسوب لكل متحدث → ملخص ونقاط قابلة للتنفيذ.
-- status: recording (بيتسجل) | transcribing (بيفرّغ) | analyzing | ready | failed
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
-- قص السكوت اختياري: الافتراضي بيقص، والمستخدم يقدر يعيد المعالجة من الصوت
-- الأصلي الكامل في أي وقت.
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
-- عدد المحاولات: الأخطاء المؤقتة (503/429) بتتعاد بدل ما الجزء يتحسب فشل.
ALTER TABLE meeting_chunks ADD COLUMN IF NOT EXISTS attempts INT NOT NULL DEFAULT 0;
ALTER TABLE meeting_chunks ADD COLUMN IF NOT EXISTS lang TEXT;
-- فترات السكوت الطويلة اللي اتشالت من الجزء قبل التفريغ: [{at, sec}]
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

-- التزامات المالك من الاجتماعات (نقاط قابلة للتنفيذ ومسؤولها هو).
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
