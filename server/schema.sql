-- PostgreSQL schema for the ZhiYouXue telemetry service.
-- JSON fields use JSONB so analytics can query captured learning data directly.

CREATE TABLE IF NOT EXISTS events (
  event_id       TEXT PRIMARY KEY,
  user_id        TEXT,
  user_name      TEXT,
  event_type     TEXT NOT NULL,
  occurred_at    TIMESTAMPTZ NOT NULL,
  module         TEXT,
  mode           TEXT,
  subject_id     TEXT,
  book_id        TEXT,
  unit_id        TEXT,
  challenge_id   TEXT,
  task_id        TEXT,
  payload        JSONB NOT NULL,
  received_at    TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_user_time ON events(user_id, occurred_at DESC);
CREATE INDEX IF NOT EXISTS idx_type_time ON events(event_type, occurred_at DESC);
CREATE INDEX IF NOT EXISTS idx_events_occurred_at ON events(occurred_at DESC);
CREATE INDEX IF NOT EXISTS idx_assessment_graded_user ON events(user_id, occurred_at DESC) WHERE event_type = 'assessment_graded';
CREATE INDEX IF NOT EXISTS idx_module ON events(module);
CREATE INDEX IF NOT EXISTS idx_mode ON events(mode);
CREATE INDEX IF NOT EXISTS idx_challenge ON events(challenge_id);
CREATE INDEX IF NOT EXISTS idx_payload_gin ON events USING GIN (payload);

CREATE TABLE IF NOT EXISTS explain_requests (
  event_id             TEXT PRIMARY KEY,
  user_id              TEXT,
  user_name            TEXT,
  challenge_id         TEXT,
  question_id          TEXT,
  question_number      INTEGER,
  source               TEXT,
  question_content     TEXT,
  screenshot_data      TEXT,
  imgkey               TEXT,
  module               TEXT,
  mode                 TEXT,
  subject_id           TEXT,
  subject_name         TEXT,
  book_id              TEXT,
  book_name            TEXT,
  unit_id              TEXT,
  unit_name            TEXT,
  user_answer          JSONB NOT NULL DEFAULT '[]'::jsonb,
  correct_answer       JSONB NOT NULL DEFAULT '[]'::jsonb,
  is_correct           BOOLEAN,
  time_on_question_ms  INTEGER,
  feedback             TEXT,
  consult_duration_ms  INTEGER,
  feedback_at          TIMESTAMPTZ,
  occurred_at          TIMESTAMPTZ NOT NULL,
  received_at          TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_explain_user ON explain_requests(user_id, occurred_at DESC);
CREATE INDEX IF NOT EXISTS idx_explain_question ON explain_requests(question_id);
CREATE INDEX IF NOT EXISTS idx_explain_source ON explain_requests(source);

CREATE TABLE IF NOT EXISTS agg_daily (
  day                    DATE NOT NULL,
  user_id                TEXT NOT NULL,
  subject_id             TEXT NOT NULL DEFAULT '',
  module                 TEXT NOT NULL DEFAULT '',
  mode                   TEXT NOT NULL DEFAULT '',
  total_assessments      INTEGER NOT NULL DEFAULT 0,
  avg_accuracy           DOUBLE PRECISION,
  total_time_ms          BIGINT NOT NULL DEFAULT 0,
  video_completions      INTEGER NOT NULL DEFAULT 0,
  explanation_requests   INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, user_id, subject_id, module, mode)
);

CREATE TABLE IF NOT EXISTS config_audit (
  id              BIGSERIAL PRIMARY KEY,
  changed_at      TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  changed_by      TEXT,
  config_version  INTEGER,
  snapshot        JSONB
);

CREATE TABLE IF NOT EXISTS fullscreen_notifications (
  notification_id     TEXT PRIMARY KEY,
  target_user_id      TEXT,
  title               TEXT NOT NULL,
  content             TEXT NOT NULL DEFAULT '',
  image_url           TEXT,
  borderless_image    BOOLEAN NOT NULL DEFAULT TRUE,
  audio_url           TEXT,
  auto_play_audio     BOOLEAN NOT NULL DEFAULT TRUE,
  action_buttons      JSONB NOT NULL DEFAULT '["我知道了"]'::jsonb,
  require_ack         BOOLEAN NOT NULL DEFAULT TRUE,
  allow_reply         BOOLEAN NOT NULL DEFAULT TRUE,
  auto_close_seconds  INTEGER NOT NULL DEFAULT 0,
  status              TEXT NOT NULL DEFAULT 'active',
  created_by          TEXT DEFAULT 'admin',
  created_at          TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  expires_at          TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_fn_status_target ON fullscreen_notifications(status, target_user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS notification_acks (
  ack_id              TEXT PRIMARY KEY,
  notification_id     TEXT NOT NULL,
  user_id             TEXT NOT NULL,
  user_name           TEXT,
  action_taken        TEXT,
  reply_text          TEXT,
  displayed_at        TIMESTAMPTZ,
  acknowledged_at     TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  duration_ms         INTEGER
);

CREATE INDEX IF NOT EXISTS idx_nack_notif ON notification_acks(notification_id, acknowledged_at DESC);
CREATE INDEX IF NOT EXISTS idx_nack_user ON notification_acks(user_id, acknowledged_at DESC);
