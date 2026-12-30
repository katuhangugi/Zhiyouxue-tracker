const fs = require('fs');
const path = require('path');
const { Pool } = require('pg');

// PostgreSQL is configured through DATABASE_URL, or the standard PGHOST,
// PGPORT, PGDATABASE, PGUSER, PGPASSWORD environment variables. Keeping the
// connection outside source/config files prevents credentials entering the
// packaged client or repository.
const connectionString = process.env.DATABASE_URL || process.env.POSTGRES_URL;
const sslEnabled = /^(1|true|yes)$/i.test(String(process.env.PGSSL || ''));
const pool = new Pool({
  ...(connectionString ? { connectionString } : {}),
  max: Number(process.env.PGPOOL_MAX || 10),
  idleTimeoutMillis: Number(process.env.PG_IDLE_TIMEOUT_MS || 30000),
  connectionTimeoutMillis: Number(process.env.PG_CONNECTION_TIMEOUT_MS || 10000),
  ...(sslEnabled ? { ssl: { rejectUnauthorized: false } } : {})
});

const schemaPath = path.join(__dirname, 'schema.sql');
const schemaSql = fs.readFileSync(schemaPath, 'utf8');

const MIGRATION_SQL = `
  ALTER TABLE explain_requests ADD COLUMN IF NOT EXISTS question_number INTEGER;
  ALTER TABLE explain_requests ADD COLUMN IF NOT EXISTS screenshot_data TEXT;
  ALTER TABLE explain_requests ADD COLUMN IF NOT EXISTS imgkey TEXT;
  ALTER TABLE explain_requests ADD COLUMN IF NOT EXISTS module TEXT;
  ALTER TABLE explain_requests ADD COLUMN IF NOT EXISTS mode TEXT;
  ALTER TABLE explain_requests ADD COLUMN IF NOT EXISTS subject_id TEXT;
  ALTER TABLE explain_requests ADD COLUMN IF NOT EXISTS subject_name TEXT;
  ALTER TABLE explain_requests ADD COLUMN IF NOT EXISTS book_id TEXT;
  ALTER TABLE explain_requests ADD COLUMN IF NOT EXISTS book_name TEXT;
  ALTER TABLE explain_requests ADD COLUMN IF NOT EXISTS unit_id TEXT;
  ALTER TABLE explain_requests ADD COLUMN IF NOT EXISTS unit_name TEXT;
  ALTER TABLE explain_requests ADD COLUMN IF NOT EXISTS feedback TEXT;
  ALTER TABLE explain_requests ADD COLUMN IF NOT EXISTS consult_duration_ms INTEGER;
  ALTER TABLE explain_requests ADD COLUMN IF NOT EXISTS feedback_at TIMESTAMPTZ;
  ALTER TABLE fullscreen_notifications ADD COLUMN IF NOT EXISTS borderless_image BOOLEAN NOT NULL DEFAULT TRUE;
  ALTER TABLE fullscreen_notifications ADD COLUMN IF NOT EXISTS audio_url TEXT;
  ALTER TABLE fullscreen_notifications ADD COLUMN IF NOT EXISTS auto_play_audio BOOLEAN NOT NULL DEFAULT TRUE;
`;

function describeError(error) {
  if (!error) return 'unknown database error';
  if (error.message) return error.message;
  if (Array.isArray(error.errors) && error.errors.length) {
    return error.errors.map(item => item.message || String(item)).join('; ');
  }
  return String(error);
}

const ready = (async () => {
  if (!connectionString && !process.env.PGHOST) {
    console.warn('[DB] DATABASE_URL/PGHOST is not set; PostgreSQL defaults will be used.');
  }
  await pool.query(schemaSql);
  await pool.query(MIGRATION_SQL);
  return true;
})();

function eventFromArgs(args) {
  if (args.length === 1 && args[0] && typeof args[0] === 'object') {
    const event = args[0];
    // Store the complete normalized event in JSONB. The dashboard and
    // forwarder read root fields such as accuracy, score, and per_question.
    return { ...event, payload: event };
  }
  const [event_id, user_id, user_name, event_type, occurred_at, module, mode,
    subject_id, book_id, unit_id, challenge_id, task_id, payload] = args;
  let parsedPayload = payload;
  if (typeof parsedPayload === 'string') {
    try { parsedPayload = JSON.parse(parsedPayload); } catch (e) { parsedPayload = { raw: parsedPayload }; }
  }
  return {
    event_id, user_id, user_name, event_type, occurred_at, module, mode,
    subject_id, book_id, unit_id, challenge_id, task_id,
    payload: parsedPayload || {}
  };
}

function payloadFields(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return {};
  const nested = payload.payload;
  return nested && typeof nested === 'object' && !Array.isArray(nested)
    ? { ...nested, ...payload }
    : payload;
}

function firstPresent(...values) {
  return values.find(value => value !== undefined && value !== null && String(value).trim() !== '') || null;
}

async function insertEvent(client, ...args) {
  const event = eventFromArgs(args);
  // Older tracker versions nested these fields under payload. Promote them to
  // the indexed event columns as it is inserted so the database remains
  // queryable even when a client sends only the complete JSON event.
  const fields = payloadFields(event.payload);
  event.module = firstPresent(event.module, fields.module);
  event.mode = firstPresent(event.mode, fields.mode) || 'autonomous';
  event.subject_id = firstPresent(event.subject_id, fields.subject_id, fields.subjectId);
  event.book_id = firstPresent(event.book_id, fields.book_id, fields.bookId);
  event.unit_id = firstPresent(event.unit_id, fields.unit_id, fields.unitId);
  event.challenge_id = firstPresent(event.challenge_id, fields.challenge_id, fields.challengeId);
  event.task_id = firstPresent(event.task_id, fields.task_id, fields.taskId, fields.mission_id, fields.missionId);
  return client.query(`
    INSERT INTO events (
      event_id, user_id, user_name, event_type, occurred_at,
      module, mode, subject_id, book_id, unit_id, challenge_id, task_id,
      payload
    ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13::jsonb)
    ON CONFLICT (event_id) DO NOTHING
  `, [
    event.event_id,
    event.user_id || null,
    event.user_name || null,
    event.event_type,
    event.occurred_at || new Date().toISOString(),
    event.module || null,
    event.mode || null,
    event.subject_id || null,
    event.book_id || null,
    event.unit_id || null,
    event.challenge_id || null,
    event.task_id || null,
    JSON.stringify(event.payload || event)
  ]);
}

function explainFromArgs(args) {
  if (args.length === 1 && args[0] && typeof args[0] === 'object') {
    const event = args[0];
    return {
      event_id: event.event_id,
      user_id: event.user_id,
      user_name: event.user_name,
      challenge_id: event.challenge_id,
      question_id: event.question_id,
      question_number: event.question_number != null ? Number(event.question_number) : null,
      source: event.source,
      question_content: event.question_content,
      screenshot_data: event.screenshot_data || null,
      imgkey: event.imgkey || null,
      module: event.module || null,
      mode: event.mode || 'autonomous',
      subject_id: event.subject_id || null,
      subject_name: event.subject_name || null,
      book_id: event.book_id || null,
      book_name: event.book_name || null,
      unit_id: event.unit_id || null,
      unit_name: event.unit_name || null,
      user_answer: event.user_answer || [],
      correct_answer: event.correct_answer || [],
      is_correct: event.is_correct,
      time_on_question_ms: event.time_on_question_ms,
      feedback: event.feedback || null,
      consult_duration_ms: event.consult_duration_ms != null ? Number(event.consult_duration_ms) : null,
      feedback_at: event.feedback_at || null,
      occurred_at: event.occurred_at || new Date().toISOString()
    };
  }
  const [event_id, user_id, challenge_id, question_id, source,
    question_content, user_answer, correct_answer, is_correct,
    time_on_question_ms, occurred_at] = args;
  return {
    event_id, user_id, user_name: null, challenge_id, question_id, question_number: null, source,
    question_content, screenshot_data: null, imgkey: null,
    module: null, mode: 'autonomous', subject_id: null, subject_name: null,
    book_id: null, book_name: null, unit_id: null, unit_name: null,
    user_answer: typeof user_answer === 'string' ? JSON.parse(user_answer || '[]') : (user_answer || []),
    correct_answer: typeof correct_answer === 'string' ? JSON.parse(correct_answer || '[]') : (correct_answer || []),
    is_correct, time_on_question_ms, feedback: null, consult_duration_ms: null, feedback_at: null,
    occurred_at: occurred_at || new Date().toISOString()
  };
}

async function insertExplain(client, ...args) {
  const explain = explainFromArgs(args);
  return client.query(`
    INSERT INTO explain_requests (
      event_id, user_id, user_name, challenge_id, question_id, question_number, source,
      question_content, screenshot_data, imgkey,
      module, mode, subject_id, subject_name, book_id, book_name, unit_id, unit_name,
      user_answer, correct_answer, is_correct,
      time_on_question_ms, feedback, consult_duration_ms, feedback_at, occurred_at
    ) VALUES (
      $1, $2, $3, $4, $5, $6, $7,
      $8, $9, $10,
      $11, $12, $13, $14, $15, $16, $17, $18,
      $19::jsonb, $20::jsonb, $21,
      $22, $23, $24, $25, $26
    )
    ON CONFLICT (event_id) DO UPDATE SET
      screenshot_data = COALESCE(EXCLUDED.screenshot_data, explain_requests.screenshot_data),
      imgkey = COALESCE(EXCLUDED.imgkey, explain_requests.imgkey),
      feedback = COALESCE(EXCLUDED.feedback, explain_requests.feedback),
      consult_duration_ms = COALESCE(EXCLUDED.consult_duration_ms, explain_requests.consult_duration_ms),
      feedback_at = COALESCE(EXCLUDED.feedback_at, explain_requests.feedback_at)
  `, [
    explain.event_id,
    explain.user_id || null,
    explain.user_name || null,
    explain.challenge_id || null,
    explain.question_id || null,
    explain.question_number,
    explain.source || null,
    explain.question_content || null,
    explain.screenshot_data || null,
    explain.imgkey || null,
    explain.module || null,
    explain.mode || null,
    explain.subject_id || null,
    explain.subject_name || null,
    explain.book_id || null,
    explain.book_name || null,
    explain.unit_id || null,
    explain.unit_name || null,
    JSON.stringify(explain.user_answer || []),
    JSON.stringify(explain.correct_answer || []),
    explain.is_correct == null ? null : Boolean(explain.is_correct),
    explain.time_on_question_ms || null,
    explain.feedback || null,
    explain.consult_duration_ms,
    explain.feedback_at || null,
    explain.occurred_at
  ]);
}

async function updateExplainFeedback(client, { event_id, user_id, question_id, feedback, consult_duration_ms }) {
  if (event_id) {
    const res = await client.query(`
      UPDATE explain_requests
      SET feedback = COALESCE($2, feedback),
          consult_duration_ms = COALESCE($3, consult_duration_ms),
          feedback_at = CURRENT_TIMESTAMP
      WHERE event_id = $1
      RETURNING *
    `, [event_id, feedback || null, consult_duration_ms != null ? Math.round(Number(consult_duration_ms)) : null]);
    if (res.rows.length) return res.rows[0];
  }
  if (user_id) {
    const res = await client.query(`
      UPDATE explain_requests
      SET feedback = COALESCE($2, feedback),
          consult_duration_ms = COALESCE($3, consult_duration_ms),
          feedback_at = CURRENT_TIMESTAMP
      WHERE event_id = (
        SELECT event_id FROM explain_requests
        WHERE user_id = $1 ${question_id ? 'AND question_id = $4' : ''}
        ORDER BY occurred_at DESC
        LIMIT 1
      )
      RETURNING *
    `, question_id
      ? [user_id, feedback || null, consult_duration_ms != null ? Math.round(Number(consult_duration_ms)) : null, question_id]
      : [user_id, feedback || null, consult_duration_ms != null ? Math.round(Number(consult_duration_ms)) : null]);
    return res.rows[0] || null;
  }
  return null;
}

async function withTransaction(callback) {
  await ready;
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await callback(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    try { await client.query('ROLLBACK'); } catch (rollbackError) {}
    throw error;
  } finally {
    client.release();
  }
}

async function query(text, values) {
  await ready;
  return pool.query(text, values);
}

async function clearData() {
  await query('TRUNCATE TABLE events, explain_requests, agg_daily, config_audit, notification_acks, fullscreen_notifications RESTART IDENTITY');
}

module.exports = {
  pool,
  ready,
  query,
  withTransaction,
  insertEvent,
  insertExplain,
  updateExplainFeedback,
  clearData,
  describeError
};
