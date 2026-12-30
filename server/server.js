const express  = require('express');
const cors     = require('cors');
const fs       = require('fs');
const path     = require('path');
const crypto   = require('crypto');

// Load local database settings when the admin server runs independently of Electron.
for (const envPath of [path.join(__dirname, '..', '.env'), path.join(__dirname, '.env')]) {
  try {
    if (!fs.existsSync(envPath)) continue;
    for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
      const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
      if (!match || process.env[match[1]]) continue;
      process.env[match[1]] = match[2].replace(/^['\"]|['\"]$/g, '');
    }
    break;
  } catch (error) {
    console.warn('[SERVER] Could not read local environment file:', error.message);
  }
}
const {
  ready: dbReady,
  query,
  withTransaction,
  insertEvent,
  insertExplain,
  updateExplainFeedback,
  clearData,
  describeError
} = require('./db');

// Resolve extractors.js — works in dev (../src/) and in packaged EXE (resources/src/)
function requireExtractors() {
  const candidates = [
    path.join(__dirname, '../src/extractors'),       // dev: server/ -> src/
    path.join(__dirname, '../../app.asar/src/extractors'), // packaged asar
    path.join(__dirname, '../app/src/extractors'),   // unpacked variant
    path.join(process.resourcesPath || '', 'app', 'src', 'extractors'), // electron resourcesPath
  ];
  for (const p of candidates) {
    try { return require(p); } catch (e) {}
  }
  // Last resort: inline stub so server starts without it
  console.warn('[SERVER] Could not load extractors.js — using stub');
  return { buildEvent: () => null, match: () => null, SUBJECT_MAP: {} };
}
const extractors = requireExtractors();

const { syncAccount } = require('./sync-real-data');
const { forwardEvent } = require('./forwarder');

process.on('uncaughtException', (err) => {
  console.error('[SERVER ERROR uncaughtException]:', err);
});
process.on('unhandledRejection', (reason) => {
  console.error('[SERVER ERROR unhandledRejection]:', reason);
});

const app = express();
const IS_ADMIN_SERVER = process.env.ZYX_SERVER_ROLE !== 'client';
let statsCache = null;
let statsCacheAt = 0;
const STATS_CACHE_MS = 1500;
app.use(cors());
app.use(express.json({ limit: '10mb' }));
// Prevent stale dashboard HTML/loader caches.
app.use((req, res, next) => {
  if (req.path === '/' || req.path === '/index.html' || req.path === '/app.js') res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
  next();
});
// Only the admin process serves the dashboard UI. The student client still
// uses this server for telemetry, Q&A requests, and notifications, but does
// not expose the administration console.
if (IS_ADMIN_SERVER) app.use(express.static(path.join(__dirname, 'public')));
// Shared brand assets live at the project root so Electron and the admin
// console use the same logo in development and packaged builds.
app.use('/assets', express.static(path.join(__dirname, '..', 'assets')));
app.use('/assets', express.static(path.join(process.resourcesPath || '', 'app.asar', 'assets')));

// ── Detect server's LAN IP (for cross-device injection) ───────────────────
function getLanIP() {
  const os = require('os');
  const nets = os.networkInterfaces();
  const candidates = [];
  for (const name of Object.keys(nets)) {
    // Ignore virtual / VPN adapters
    if (/hotspotshield|wireguard|vethernet|tap|tun|vmnet|virtual/i.test(name)) continue;
    for (const iface of nets[name]) {
      if (iface.family === 'IPv4' && !iface.internal) {
        if (iface.address.startsWith('192.168.')) return iface.address;
        candidates.push(iface.address);
      }
    }
  }
  return candidates[0] || 'localhost';
}

// ── GET /tracker-inject.js ────────────────────────────────────────────────
// Serves the full tracker bundle to ANY browser on the same network.
// The API URL is auto-replaced with this server's LAN IP so cross-device
// POSTs reach us without any manual configuration.
app.get('/tracker-inject.js', (req, res) => {
  try {
    const host = req.headers['x-forwarded-host'] || req.headers.host || `${getLanIP()}:3000`;
    const proto = req.headers['x-forwarded-proto'] || (req.connection && req.connection.encrypted ? 'https' : 'http');
    const apiBase = `${proto}://${host}`;

    // src/ is at ../src/ in dev, or ../src/ relative to resources/server/ in packaged EXE
    const srcDir = process.env.ZYX_SERVER_DIR
      ? path.join(path.dirname(process.env.ZYX_SERVER_DIR), 'src')
      : path.join(__dirname, '..', 'src');

    const queue    = fs.readFileSync(path.join(srcDir, 'queue.js'), 'utf8');
    const extract  = fs.readFileSync(path.join(srcDir, 'extractors.js'), 'utf8');
    let   tracker  = fs.readFileSync(path.join(srcDir, 'tracker.js'), 'utf8');
    const fullscreen = fs.existsSync(path.join(srcDir, 'browser-fullscreen.js'))
      ? fs.readFileSync(path.join(srcDir, 'browser-fullscreen.js'), 'utf8')
      : '';

    // Replace localhost API URLs with LAN IP so POSTs work from any device
    tracker = tracker
      .replace(/http:\/\/localhost:3000\/api\/ingest/g,          `${apiBase}/api/ingest`)
      .replace(/http:\/\/localhost:3000\/api\/explain-request/g, `${apiBase}/api/explain-request`);

    // Stub out Electron IPC so it never errors in a normal browser
    const ipcStub = `
window.__trackerIPC = window.__trackerIPC || {
  send: function(ch, d) {
    var endpoint = ch === 'ingest-explain' ? '/api/explain-request' : '/api/ingest';
    var body = ch === 'ingest-event' ? { events: [d] } : d;
    fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      keepalive: true
    }).catch(function() {});
  },
  invoke: function(ch) { return Promise.resolve(null); },
  on: function(ch, fn) {}
};
`;

    const bundle = `/* ZhiYouXue Telemetry Tracker — Browser Injection Bundle */\n${ipcStub}\n${queue}\n${extract}\n${tracker}\n${fullscreen}`;
    res.setHeader('Content-Type', 'application/javascript');
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.send(bundle);
  } catch(err) {
    res.status(500).send('// Error building bundle: ' + err.message);
  }
});

// ── GET /connect ──────────────────────────────────────────────────────────
// Beautiful setup page: shows the bookmarklet + console script for other laptops
app.get('/connect', (req, res) => {
  const host = req.headers['x-forwarded-host'] || req.headers.host || `${getLanIP()}:3000`;
  const proto = req.headers['x-forwarded-proto'] || (req.connection && req.connection.encrypted ? 'https' : 'http');
  const baseUrl = `${proto}://${host}`;
  const ip = getLanIP();
  const injectUrl = `${baseUrl}/tracker-inject.js`;
  const consoleScript = `var s=document.createElement('script');s.src='${injectUrl}';document.head.appendChild(s);console.log('%c✓ ZhiYouXue Tracker Injected','color:#34d399;font-weight:bold;font-size:14px');`;
  const bookmarklet = `javascript:(function(){${consoleScript}})();`;

  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.send(`<!DOCTYPE html>
<html lang="zh">
<head>
<meta charset="UTF-8">
<title>知优学 Tracker — 跨设备连接</title>
<style>
  *{box-sizing:border-box;margin:0;padding:0}
  body{font-family:'Segoe UI',system-ui,sans-serif;background:#0a0f1e;color:#e2e8f0;min-height:100vh;display:flex;align-items:center;justify-content:center;padding:24px}
  .card{background:#131929;border:1px solid #1e293b;border-radius:16px;padding:40px;max-width:720px;width:100%;box-shadow:0 20px 60px rgba(0,0,0,.5)}
  h1{font-size:22px;font-weight:700;margin-bottom:6px;color:#f1f5f9}
  .sub{color:#64748b;font-size:13.5px;margin-bottom:32px}
  .step{display:flex;gap:16px;margin-bottom:28px;align-items:flex-start}
  .step-num{width:32px;height:32px;border-radius:50%;background:linear-gradient(135deg,#6366f1,#818cf8);color:#fff;font-weight:700;font-size:13px;display:flex;align-items:center;justify-content:center;flex-shrink:0;margin-top:2px}
  .step-body h3{font-size:14px;font-weight:600;color:#f1f5f9;margin-bottom:6px}
  .step-body p{font-size:13px;color:#94a3b8;line-height:1.6}
  .code-block{background:#070b14;border:1px solid #1e293b;border-radius:8px;padding:14px 16px;font-family:'Cascadia Code','Consolas',monospace;font-size:12px;color:#38bdf8;margin-top:10px;word-break:break-all;white-space:pre-wrap;position:relative;line-height:1.6}
  .copy-btn{position:absolute;top:10px;right:10px;background:#1e293b;border:1px solid #334155;color:#94a3b8;padding:4px 10px;border-radius:6px;font-size:11px;cursor:pointer;transition:.15s}
  .copy-btn:hover{background:#334155;color:#f1f5f9}
  .bookmark-btn{display:inline-block;margin-top:10px;padding:10px 20px;background:linear-gradient(135deg,#6366f1,#818cf8);color:#fff;border-radius:8px;font-weight:600;font-size:13px;text-decoration:none;cursor:grab;user-select:none;border:none}
  .status-bar{background:#0d1525;border:1px solid #1e293b;border-radius:10px;padding:12px 16px;display:flex;align-items:center;gap:10px;margin-top:28px;font-size:12.5px}
  .dot{width:8px;height:8px;border-radius:50%;background:#34d399;box-shadow:0 0 8px #34d399;animation:pulse 2s infinite}
  @keyframes pulse{0%,100%{opacity:1}50%{opacity:.4}}
  .url-pill{background:#1e293b;border:1px solid #334155;padding:4px 10px;border-radius:6px;font-family:monospace;font-size:12px;color:#38bdf8}
  .divider{border:none;border-top:1px solid #1e293b;margin:24px 0}
</style>
</head>
<body>
<div class="card">
  <h1>📡 跨设备数据采集 — 连接指南</h1>
  <p class="sub">将其他笔记本的浏览器数据实时发送至本机数据库 (${ip}:3000)</p>

  <div class="step">
    <div class="step-num">1</div>
    <div class="step-body">
      <h3>确认两台设备在同一网络</h3>
      <p>确保另一台笔记本和本机都连接到同一个热点或 WiFi。<br>本机 IP 地址为：<span class="url-pill">${ip}</span></p>
    </div>
  </div>

  <div class="step">
    <div class="step-num">2</div>
    <div class="step-body">
      <h3>在另一台笔记本上打开 zhiyouxue100.com 并登录</h3>
      <p>使用 Chrome 或 Edge 浏览器，正常登录学生账号。</p>
    </div>
  </div>

  <div class="step">
    <div class="step-num">3</div>
    <div class="step-body">
      <h3>按 F12 → 控制台，粘贴以下代码并回车</h3>
      <p>打开开发者工具 (F12)，点击 <b>Console (控制台)</b>，将下方代码完整粘贴后按回车：</p>
      <div class="code-block" id="consoleCode">${consoleScript.replace(/</g,'&lt;').replace(/>/g,'&gt;')}
<button class="copy-btn" onclick="navigator.clipboard.writeText(document.getElementById('consoleCode').innerText.trim().replace('Copy','').trim());this.textContent='✓ 已复制';setTimeout(()=>this.textContent='Copy',2000)">Copy</button></div>
      <p style="margin-top:8px;color:#64748b;font-size:12px">✓ 出现绿色「ZhiYouXue Tracker Injected」即注入成功</p>
    </div>
  </div>

  <div class="step">
    <div class="step-num">4</div>
    <div class="step-body">
      <h3>（可选）将书签工具拖入浏览器书签栏，下次一键注入</h3>
      <p>将下方按钮拖到浏览器书签栏，每次打开 zhiyouxue100.com 后点一下即可：</p>
      <a class="bookmark-btn" href="${bookmarklet.replace(/"/g,'&quot;')}">🔍 注入知优学追踪器</a>
      <p style="margin-top:8px;color:#64748b;font-size:12px">直接点击按钮无效，必须<b>拖拽</b>到书签栏后使用</p>
    </div>
  </div>

  <hr class="divider">

  <div class="status-bar">
    <div class="dot"></div>
    <div>采集服务器运行中 &nbsp;·&nbsp; <span class="url-pill">http://${ip}:3000</span> &nbsp;·&nbsp; 数据实时写入 PostgreSQL</div>
    <a href="/" style="margin-left:auto;color:#6366f1;font-size:12px;text-decoration:none">→ 打开仪表板</a>
  </div>
</div>
</body>
</html>`);
});


// ── Database setup ────────────────────────────────────────────────────────
// PostgreSQL connection and schema initialization live in server/db.js.

// Existing installations may have been created before answer-help requests
// stored a display name. Keep that database compatible without losing data.
// ── Config setup ──────────────────────────────────────────────────────────
const CONFIG_PATH = process.env.ZYX_CONFIG_PATH || path.join(__dirname, 'config.json');
if (!fs.existsSync(CONFIG_PATH)) {
  fs.copyFileSync(path.join(__dirname, 'default-config.json'), CONFIG_PATH);
}

// Do not serve API requests until PostgreSQL has applied the schema.
app.use('/api', (req, res, next) => {
  dbReady.then(() => next()).catch((err) => {
    const detail = describeError(err);
    console.error('[DB INIT ERROR]:', detail);
    res.status(503).json({ error: 'PostgreSQL is unavailable', detail });
  });
});

// ── Statement Cache (Prevents Node.js v24 GC crash on anonymous statements) ─
// ── Prepared statements ───────────────────────────────────────────────────
function isValidStudentId(value) {
  return /^\d{8,}$/.test(String(value || '').trim());
}

function resolvedStudentId(event) {
  const payload = event && event.payload && typeof event.payload === 'object' ? event.payload : {};
  const candidates = [
    event && event.user_id, event && event.userId, event && event.login_account,
    event && event.account, payload.user_id, payload.userId, payload.login_account, payload.account
  ];
  return candidates.find(isValidStudentId) || null;
}

function hasValidStudent(event) {
  return Boolean(resolvedStudentId(event));
}

function normalizeStudentEvent(event) {
  const userId = resolvedStudentId(event);
  return userId && !event.user_id ? { ...event, user_id: userId } : event;
}

async function storeExplain(e) {
  if (!hasValidStudent(e)) {
    const error = new Error('A verified numeric student ID is required');
    error.statusCode = 422;
    throw error;
  }
  const event = {
    ...e,
    event_type: 'explain_requested',
    occurred_at: e.occurred_at || new Date().toISOString(),
    module: e.module || null,
    mode: e.mode || 'autonomous'
  };
  await withTransaction(async (client) => {
    await insertEvent(client, event);
    await insertExplain(client, event);
  });
}

// ── POST /api/ingest ──────────────────────────────────────────────────────
app.post('/api/ingest', async (req, res) => {
  try {
    const { events } = req.body || {};
    if (!Array.isArray(events)) {
      return res.status(400).json({ error: 'events must be array' });
    }

    const validEvents = events.filter(hasValidStudent).map(normalizeStudentEvent);
    if (validEvents.length === 0) {
      return res.status(422).json({ error: 'Each event requires a verified numeric student ID' });
    }

    await withTransaction(async (client) => {
      for (const e of validEvents) {
        await insertEvent(client, e);
        if (e.event_type === 'explain_requested') await insertExplain(client, e);
      }
    });

    statsCache = null;
    statsCacheAt = 0;

    // Forward only documented event types to the ZhiYouXue production API.
    // Local ingestion remains successful even when the external service is down.
    try {
      const cfg = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
      if (cfg.forwarding && cfg.forwarding.enabled) {
        for (const e of validEvents) {
          forwardEvent(e, cfg.forwarding.base_url)
            .then((forwarded) => {
              if (forwarded && !forwarded.result.ok) {
                console.warn(`[FORWARD WARN] ${forwarded.endpoint}:`, forwarded.result.error || `HTTP ${forwarded.result.status}`);
              }
            })
            .catch((err) => console.warn('[FORWARD WARN]:', err.message));
        }
      }
    } catch (err) {
      console.warn('[FORWARD CONFIG WARN]:', err.message);
    }

    res.status(202).json({ received: validEvents.length, rejected: events.length - validEvents.length });
  } catch (err) {
    console.error('[INGEST ERROR]:', err);
    res.status(500).json({ error: err.message });
  }
});

// ── POST /api/explain-request ─────────────────────────────────────────────
app.post('/api/explain-request', async (req, res) => {
  const e = req.body;
  try {
    await storeExplain(e);
  } catch (err) {
    // Duplicate event_id — idempotent, ignore
    if (err.statusCode) return res.status(err.statusCode).json({ error: err.message });
    if (err.code !== '23505' && !err.message.includes('UNIQUE constraint')) {
      return res.status(500).json({ error: err.message });
    }
  }

  statsCache = null;
  statsCacheAt = 0;
  res.status(202).json({ ok: true, event_id: e && e.event_id });
});

// ── POST /api/explain-feedback (Consult Q&A feedback + duration) ──────────
app.post('/api/explain-feedback', async (req, res) => {
  try {
    const { event_id, user_id, question_id, feedback, consult_duration_ms } = req.body || {};
    if (!feedback) {
      return res.status(400).json({ error: 'feedback is required (e.g. 学会了 / 没学会)' });
    }
    const updated = await withTransaction(async (client) => {
      const row = await updateExplainFeedback(client, {
        event_id,
        user_id,
        question_id,
        feedback,
        consult_duration_ms
      });
      if (isValidStudentId(user_id || (row && row.user_id))) {
        await insertEvent(client, {
          event_id: crypto.randomUUID(),
          user_id: user_id || row.user_id,
          user_name: row && row.user_name,
          event_type: 'consult_feedback',
          occurred_at: new Date().toISOString(),
          module: row && row.module,
          mode: (row && row.mode) || 'autonomous',
          subject_id: row && row.subject_id,
          book_id: row && row.book_id,
          unit_id: row && row.unit_id,
          challenge_id: row && row.challenge_id,
          question_id: question_id || (row && row.question_id),
          question_number: row && row.question_number,
          feedback,
          consult_duration_ms: consult_duration_ms != null ? Math.round(Number(consult_duration_ms)) : null
        });
      }
      return row;
    });
    statsCache = null;
    statsCacheAt = 0;
    res.json({ ok: true, updated });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── Window 1 -> Window 2 HTTP bridge (for consult.html return trigger) ────
app.post('/api/window/return-learning', async (req, res) => {
  try {
    const payload = req.body || {};
    if (global.__zyxWindowBridge && typeof global.__zyxWindowBridge.returnToLearning === 'function') {
      const result = await global.__zyxWindowBridge.returnToLearning(payload);
      return res.json(result);
    }
    res.json({ ok: true, bridged: false, message: 'Electron bridge not active (server-only mode)' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/window/return-learning', async (req, res) => {
  try {
    const payload = {
      feedback: req.query.feedback || '学会了',
      event_id: req.query.eventId || req.query.event_id,
      user_id: req.query.account || req.query.user_id,
      question_id: req.query.questionId || req.query.question_id,
      durationMs: req.query.durationMs ? Number(req.query.durationMs) : undefined
    };
    if (global.__zyxWindowBridge && typeof global.__zyxWindowBridge.returnToLearning === 'function') {
      const result = await global.__zyxWindowBridge.returnToLearning(payload);
      return res.json(result);
    }
    res.json({ ok: true, bridged: false });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── POST /api/sync ────────────────────────────────────────────────────────
app.post('/api/sync', async (req, res) => {
  try {
    const { account, password } = req.body || {};
    if (!account || !password) {
      return res.status(400).json({ error: '请提供账号和密码 (Account and password required)' });
    }
    const result = await syncAccount(account, password);
    res.json(result);
  } catch (err) {
    console.error('[SYNC API ERROR]:', err);
    res.status(500).json({ error: err.message || '账号同步失败' });
  }
});

// ── GET /api/config ───────────────────────────────────────────────────────
app.get('/api/config', (req, res) => {
  res.json(JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8')));
});

// ── POST /api/config ──────────────────────────────────────────────────────
app.post('/api/config', (req, res) => {
  const cfg = req.body;
  cfg.config_version = (cfg.config_version || 0) + 1;
  cfg.updated_at     = new Date().toISOString();
  fs.writeFileSync(CONFIG_PATH, JSON.stringify(cfg, null, 2));
  res.json({ ok: true, config_version: cfg.config_version });
});

// ── GET /api/analytics/overview ───────────────────────────────────────────
app.get('/api/analytics/overview', async (req, res) => {
  try {
    const { rows: [row] } = await query(`
    SELECT
      COUNT(DISTINCT user_id)::int AS students,
      COUNT(*) FILTER (WHERE event_type = 'assessment_graded')::int AS assessments,
      AVG((payload->>'accuracy')::double precision)
        FILTER (WHERE event_type = 'assessment_graded') AS avg_accuracy
    FROM events
    WHERE occurred_at >= CURRENT_TIMESTAMP - INTERVAL '30 days'
  `);
    res.json(row || {});
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── GET /api/analytics/student/:id ───────────────────────────────────────
app.get('/api/analytics/student/:id', async (req, res) => {
  try {
    const { rows } = await query(`
    SELECT event_type, occurred_at, payload
    FROM events WHERE user_id = $1
    ORDER BY occurred_at DESC LIMIT 200
  `, [req.params.id]);
    res.json(rows.map(r => ({ ...r, payload: r.payload })));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── GET /api/analytics/weaknesses ────────────────────────────────────────
app.get('/api/analytics/weaknesses', async (req, res) => {
  const { user_id, subject_id, limit = 20 } = req.query;
  const clauses = ["e.event_type = 'assessment_graded'"];
  const params = [];
  if (user_id) { params.push(user_id); clauses.push(`e.user_id = $${params.length}`); }
  if (subject_id) { params.push(subject_id); clauses.push(`e.subject_id = $${params.length}`); }
  params.push(Math.min(Number(limit) || 20, 200));
  try {
    const { rows } = await query(`
      WITH question_meta AS (
        SELECT
          COALESCE(q.item->>'que_id', q.item->>'question_id', q.item->>'questionTeamId') AS question_id,
          q.item->>'wrapped_qid' AS wrapped_qid,
          MAX(COALESCE(q.item->>'content_html', q.item->>'questionContent', q.item->>'content')) AS question_content
        FROM events e
        CROSS JOIN LATERAL jsonb_array_elements(
          CASE WHEN jsonb_typeof(e.payload->'questions') = 'array'
            THEN e.payload->'questions' ELSE '[]'::jsonb END
        ) AS q(item)
        GROUP BY COALESCE(q.item->>'que_id', q.item->>'question_id', q.item->>'questionTeamId'), q.item->>'wrapped_qid'
      )
      SELECT
        q.item->>'question_id' AS question_id,
        COALESCE(MAX(q.item->>'question_content'), MAX(qm.question_content)) AS question_content,
        COUNT(*)::int AS attempts,
        SUM(CASE WHEN q.item->>'is_correct' IN ('false', '0') THEN 1 ELSE 0 END)::int AS wrong_count
      FROM events e
      CROSS JOIN LATERAL jsonb_array_elements(
        CASE WHEN jsonb_typeof(e.payload->'per_question') = 'array'
          THEN e.payload->'per_question' ELSE '[]'::jsonb END
      ) AS q(item)
      LEFT JOIN question_meta qm ON qm.question_id = q.item->>'question_id' OR qm.wrapped_qid = q.item->>'wrapped_qid'
      WHERE ${clauses.join(' AND ')}
      GROUP BY q.item->>'question_id'
      ORDER BY wrong_count DESC
      LIMIT $${params.length}
    `, params);
    res.json(rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── GET /api/analytics/students ───────────────────────────────────────────
app.get('/api/analytics/students', async (req, res) => {
  try {
    const { rows: students } = await query(`
      SELECT
        user_id,
        MAX(user_name) AS user_name,
        COUNT(*) FILTER (WHERE event_type = 'assessment_graded')::int AS assessments,
        AVG((payload->>'accuracy')::double precision)
          FILTER (WHERE event_type = 'assessment_graded') AS avg_accuracy,
        MAX((payload->>'accuracy')::double precision)
          FILTER (WHERE event_type = 'assessment_graded') AS best_accuracy,
        MIN((payload->>'accuracy')::double precision)
          FILTER (WHERE event_type = 'assessment_graded') AS worst_accuracy,
        AVG((payload->>'use_time_ms')::double precision)
          FILTER (WHERE event_type = 'assessment_graded') AS avg_time_ms,
        COUNT(*) FILTER (WHERE mode = 'task')::int AS task_count,
        COUNT(*) FILTER (WHERE mode = 'autonomous')::int AS autonomous_count,
        MAX(occurred_at) AS last_seen,
        MIN(occurred_at) AS first_seen
      FROM events
      WHERE user_id IS NOT NULL
      GROUP BY user_id
      ORDER BY assessments DESC
    `);

    if (!students.length) return res.json([]);
    const userIds = students.map(s => s.user_id);
    const { rows: historyRows } = await query(`
      SELECT user_id, payload->>'accuracy' AS accuracy, payload->>'score' AS score,
             payload->>'right_num' AS right_num, payload->>'total_num' AS total_num, occurred_at
      FROM (
        SELECT user_id, payload, occurred_at,
               ROW_NUMBER() OVER (PARTITION BY user_id ORDER BY occurred_at DESC) as rn
        FROM events
        WHERE user_id = ANY($1) AND event_type = 'assessment_graded'
      ) sub
      WHERE rn <= 8
      ORDER BY occurred_at DESC
    `, [userIds]);
    const histMap = {};
    for (const h of historyRows) {
      if (!histMap[h.user_id]) histMap[h.user_id] = [];
      histMap[h.user_id].push(h);
    }
    const result = students.map(s => ({ ...s, recent_history: histMap[s.user_id] || [] }));
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── GET /api/events (Live events stream & Sheet 3 categories) ─────────────
const CATEGORY_EVENT_TYPES = {
  login: ['student_login', 'subject_enter', 'subject_exit'],
  training: ['assessment_graded', 'assessment_submitted', 'question_answered'],
  video: ['video_play', 'video_pause', 'video_complete', 'explanation_viewed'],
  help: ['explain_requested', 'consult_feedback'],
  info: ['product_list_loaded', 'task_list_sync', 'unit_tree_loaded', 'scoreboard_loaded', 'question_set_loaded'],
  click: ['student_click', 'page_context']
};

app.get('/api/events', async (req, res) => {
  const { limit = 80, type, category, user_id, search } = req.query;
  let where = [];
  let params = [];

  if (category && CATEGORY_EVENT_TYPES[category]) {
    params.push(CATEGORY_EVENT_TYPES[category]);
    where.push(`event_type = ANY($${params.length})`);
  } else if (type && type !== 'all') {
    params.push(type);
    where.push(`event_type = $${params.length}`);
  }
  if (user_id) {
    params.push(user_id);
    where.push(`user_id = $${params.length}`);
  }
  if (search) {
    const term = `%${search}%`;
    params.push(term, term, term, term);
    const start = params.length - 3;
    where.push(`(user_id ILIKE $${start} OR user_name ILIKE $${start + 1} OR challenge_id ILIKE $${start + 2} OR module ILIKE $${start + 3} OR payload::text ILIKE $${start})`);
  }

  const whereClause = where.length ? 'WHERE ' + where.join(' AND ') : '';
  params.push(Math.min(Number(limit) || 80, 300));
  const limitParam = params.length;
  try {
    const { rows } = await query(`
    SELECT event_id, user_id, user_name, event_type, occurred_at,
           module, mode, subject_id, book_id, unit_id, challenge_id, task_id,
           payload, received_at
    FROM events
    ${whereClause}
    ORDER BY occurred_at DESC
     LIMIT $${limitParam}
  `, params);
    res.json(rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── GET /api/explains (Explain request queue) ──────────────────────────────
app.get('/api/explains', async (req, res) => {
  const { limit = 50 } = req.query;
  try {
    const { rows } = await query(`
    SELECT r.event_id, r.user_id, r.user_name,
           COALESCE(r.challenge_id, e.challenge_id) AS challenge_id,
           COALESCE(r.question_id, e.payload->>'question_id') AS question_id,
           r.question_number, r.source, r.question_content, r.screenshot_data, r.imgkey,
           r.user_answer, r.correct_answer, r.is_correct, r.time_on_question_ms,
           r.feedback, r.consult_duration_ms, r.feedback_at,
           r.occurred_at, r.received_at,
           COALESCE(r.module, e.module) AS module,
           COALESCE(r.mode, e.mode) AS mode,
           COALESCE(r.subject_id, e.subject_id) AS subject_id,
           COALESCE(r.subject_name, e.payload->>'subject_name') AS subject_name,
           COALESCE(r.book_id, e.book_id) AS book_id,
           COALESCE(r.book_name, e.payload->>'book_name') AS book_name,
           COALESCE(r.unit_id, e.unit_id) AS unit_id,
           COALESCE(r.unit_name, e.payload->>'unit_name') AS unit_name,
           e.task_id
    FROM explain_requests r
    LEFT JOIN events e ON e.event_id = r.event_id
    ORDER BY r.occurred_at DESC
     LIMIT $1
  `, [Math.min(Number(limit) || 50, 200)]);
    res.json(rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── Sheet 5-10 Analytics Helpers ──────────────────────────────────────────
const MODE_DISPLAY_NAMES = {
  intelligent_training: '智能训练',
  summer_training: '暑期训练',
  training: '强基训练',
  sync_training: '自主训练',
  wrong_book: '错题辅导',
  english_memory: '英语记忆'
};

function tierOrderForModule(moduleName) {
  if (moduleName === 'training') return ['闯关失败', '青铜', '白银', '黄金', '最强王者'];
  if (moduleName === 'sync_training') return ['闯关失败', '秀才', '举人', '探花', '榜眼', '状元'];
  return ['榜上无名', '三本大学', '二本大学', '一本大学', '重点大学', '清华北大'];
}

function tierIndexForModule(moduleName, accuracy) {
  const acc = Number(accuracy);
  if (!Number.isFinite(acc)) return 0;
  if (moduleName === 'training') {
    if (acc >= 0.85) return 4;
    if (acc >= 0.70) return 3;
    if (acc >= 0.50) return 2;
    if (acc > 0) return 1;
    return 0;
  }
  if (moduleName === 'sync_training') {
    if (acc >= 0.95) return 5;
    if (acc >= 0.85) return 4;
    if (acc >= 0.75) return 3;
    if (acc >= 0.60) return 2;
    if (acc >= 0.40) return 1;
    return 0;
  }
  if (acc >= 0.95) return 5;
  if (acc >= 0.85) return 4;
  if (acc >= 0.75) return 3;
  if (acc >= 0.60) return 2;
  if (acc >= 0.40) return 1;
  return 0;
}

function maxConsecutivePerfectSessions(sessions) {
  let maxStreak = 0;
  let current = 0;
  for (const s of sessions) {
    const acc = Number(s.accuracy);
    if (Number.isFinite(acc) && acc >= 0.999) {
      current += 1;
      maxStreak = Math.max(maxStreak, current);
    } else {
      current = 0;
    }
  }
  return maxStreak;
}

// ── GET /api/analytics/progress (Sheets 5, 6, 7, 8, 9) ────────────────────
app.get('/api/analytics/progress', async (req, res) => {
  try {
    const { user_id, mode } = req.query;
    const params = [];
    const userWhere = user_id ? (params.push(user_id), `user_id = $${params.length}`) : 'user_id IS NOT NULL';

    const { rows: evRows } = await query(`
      SELECT event_id, user_id, user_name, event_type, occurred_at,
             module, mode, subject_id, book_id, unit_id, challenge_id, task_id, payload
      FROM events
      WHERE ${userWhere}
        AND event_type IN (
          'assessment_graded', 'scoreboard_loaded', 'unit_tree_loaded',
          'product_list_loaded', 'task_list_sync', 'subject_enter', 'subject_exit'
        )
      ORDER BY occurred_at ASC
    `, params);

    // 1. Available subjects (Sheet 5) from latest product_list_loaded
    const availableSubjectsMap = new Map();
    // 2. Task list (Sheet 6)
    const tasksMap = new Map();
    // 3. Unit trees (Sheet 7 & 8)
    const unitTreesMap = new Map();
    // 4. Subject online time (Sheet 4)
    const subjectOnline = new Map();
    // 5. Book chapter totals from scoreboard/unit_tree
    const bookMeta = new Map();
    // 6. Assessments grouped by (module, subject, book) -> unit
    const bookGroups = new Map();

    for (const row of evRows) {
      const p = row.payload || {};
      const mod = row.module || p.module || 'intelligent_training';
      if (mode && mod !== mode) continue;

      if (row.event_type === 'product_list_loaded' && Array.isArray(p.products)) {
        for (const prod of p.products) {
          const k = `${prod.module || ''}|${prod.subject_id || ''}|${prod.subject_label || prod.subject_name || ''}`;
          availableSubjectsMap.set(k, {
            user_id: row.user_id,
            user_name: row.user_name,
            module: prod.module || null,
            subject_id: prod.subject_id || null,
            subject_name: prod.subject_label || prod.subject_name || null,
            subject_status: prod.subject_status || (prod.is_trial ? '试用中' : '开通中'),
            expire_date: prod.expire_date || null,
            book_id: prod.book_id || null,
            book_name: prod.book_name || null
          });
        }
      }

      if (row.event_type === 'task_list_sync' && Array.isArray(p.tasks)) {
        for (const t of p.tasks) {
          const k = `${row.user_id}|${t.task_id || t.task_name}|${t.book_id || t.book_name || ''}`;
          tasksMap.set(k, {
            user_id: row.user_id,
            user_name: row.user_name,
            ...t
          });
        }
      }

      if (row.event_type === 'unit_tree_loaded' && Array.isArray(p.units)) {
        const bKey = `${mod}|${row.book_id || p.book_id || p.book_name || ''}`;
        unitTreesMap.set(bKey, {
          module: mod,
          mode_label: MODE_DISPLAY_NAMES[mod] || mod,
          subject_id: row.subject_id || p.subject_id,
          book_id: row.book_id || p.book_id,
          book_name: p.book_name || null,
          total_chapters: p.total_chapters || 0,
          units: p.units
        });
        if (bKey && p.total_chapters) {
          bookMeta.set(bKey, { total_chapters: p.total_chapters, book_name: p.book_name });
        }
      }

      if (row.event_type === 'scoreboard_loaded') {
        const bKey = `${mod}|${row.book_id || p.book_id || p.book_name || ''}`;
        let totalCh = 0;
        if (Array.isArray(p.unit_scores)) {
          p.unit_scores.forEach(g => { totalCh += Array.isArray(g.units) ? g.units.length : 0; });
        }
        if (totalCh > 0) {
          bookMeta.set(bKey, {
            total_chapters: totalCh,
            book_name: p.book_name || (bookMeta.get(bKey) && bookMeta.get(bKey).book_name) || null,
            score_progress: p.score_progress || null
          });
        }
      }

      if (row.event_type === 'subject_enter' || row.event_type === 'subject_exit') {
        const sKey = `${row.user_id}|${row.subject_id || p.subject_name || 'unknown'}`;
        if (!subjectOnline.has(sKey)) {
          subjectOnline.set(sKey, {
            user_id: row.user_id,
            user_name: row.user_name,
            subject_id: row.subject_id,
            subject_name: p.subject_name || row.subject_id,
            module: mod,
            cumulative_online_ms: 0,
            last_session_ms: 0,
            last_entered_at: null,
            last_exited_at: null
          });
        }
        const entry = subjectOnline.get(sKey);
        if (row.event_type === 'subject_enter') {
          entry.last_entered_at = p.entered_at || row.occurred_at;
        } else {
          const dur = Number(p.session_duration_ms) || 0;
          entry.last_session_ms = dur;
          entry.cumulative_online_ms += dur;
          entry.last_exited_at = p.exited_at || row.occurred_at;
        }
      }

      if (row.event_type === 'assessment_graded') {
        const subjId = row.subject_id || p.subject_id || '';
        const subjName = p.subject_name || subjId || '未知科目';
        const bookId = row.book_id || p.book_id || '';
        const bookName = p.book_name || bookId || '默认教材';
        const bKey = `${mod}|${subjId}|${bookId || bookName}`;
        if (!bookGroups.has(bKey)) {
          bookGroups.set(bKey, {
            module: mod,
            mode_label: MODE_DISPLAY_NAMES[mod] || mod,
            subject_id: subjId,
            subject_name: subjName,
            book_id: bookId,
            book_name: bookName,
            units: new Map(),
            accSum: 0,
            accCount: 0,
            challenges: 0,
            totalTimeMs: 0
          });
        }
        const bg = bookGroups.get(bKey);
        const acc = Number(p.accuracy);
        const timeMs = Number(p.use_time_ms) || 0;
        bg.challenges += 1;
        bg.totalTimeMs += timeMs;
        if (Number.isFinite(acc)) {
          bg.accSum += acc;
          bg.accCount += 1;
        }
        const unitKey = row.unit_id || p.unit_id || p.unit_name || p.book_name || 'default_unit';
        if (!bg.units.has(unitKey)) {
          bg.units.set(unitKey, {
            unit_id: row.unit_id || p.unit_id || unitKey,
            unit_name: p.unit_name || p.knowledge || unitKey,
            bestLevelIdx: -1,
            sessions: []
          });
        }
        const u = bg.units.get(unitKey);
        const levelIdx = tierIndexForModule(mod, acc);
        if (levelIdx > u.bestLevelIdx) u.bestLevelIdx = levelIdx;
        u.sessions.push({ accuracy: acc, occurred_at: row.occurred_at, time_ms: timeMs });
      }
    }

    const progressOverview = [];
    for (const bg of bookGroups.values()) {
      const tiers = tierOrderForModule(bg.module);
      const tierCounts = {};
      tiers.forEach(t => { tierCounts[t] = 0; });
      for (const u of bg.units.values()) {
        if (u.bestLevelIdx >= 0 && tiers[u.bestLevelIdx]) {
          tierCounts[tiers[u.bestLevelIdx]] += 1;
        }
      }
      const meta = bookMeta.get(`${bg.module}|${bg.book_id || bg.book_name}`) || {};
      const practicedChapters = bg.units.size;
      const totalChapters = Math.max(practicedChapters, meta.total_chapters || practicedChapters);
      progressOverview.push({
        module: bg.module,
        mode_label: bg.mode_label,
        subject_id: bg.subject_id,
        subject_name: bg.subject_name,
        book_id: bg.book_id,
        book_name: bg.book_name,
        avg_accuracy: bg.accCount ? bg.accSum / bg.accCount : null,
        practiced_chapters: practicedChapters,
        total_chapters: totalChapters,
        total_challenges: bg.challenges,
        total_time_ms: bg.totalTimeMs,
        avg_time_ms: bg.challenges ? Math.round(bg.totalTimeMs / bg.challenges) : 0,
        tier_labels: tiers,
        tier_counts: tierCounts
      });
    }

    const tasks = Array.from(tasksMap.values());
    const totalTasks = tasks.length;
    const completedTasks = tasks.filter(t => t.task_status === '已完成').length;

    res.json({
      progress_overview: progressOverview,
      available_subjects: Array.from(availableSubjectsMap.values()),
      tasks,
      task_summary: {
        total_tasks: totalTasks,
        completed_tasks: completedTasks,
        pending_tasks: Math.max(0, totalTasks - completedTasks)
      },
      unit_trees: Array.from(unitTreesMap.values()),
      subject_online_stats: Array.from(subjectOnline.values())
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── GET /api/analytics/training-detail (Sheet 10 训练详情列表) ─────────────
app.get('/api/analytics/training-detail', async (req, res) => {
  try {
    const { user_id, module: modFilter, book_id, book_name } = req.query;
    const params = [];
    const clauses = ["event_type = 'assessment_graded'"];
    if (user_id) { params.push(user_id); clauses.push(`user_id = $${params.length}`); }
    if (modFilter) { params.push(modFilter); clauses.push(`module = $${params.length}`); }
    if (book_id) { params.push(book_id); clauses.push(`(book_id = $${params.length} OR payload->>'book_id' = $${params.length})`); }
    if (book_name) { params.push(book_name); clauses.push(`(payload->>'book_name' = $${params.length})`); }

    const { rows } = await query(`
      SELECT user_id, user_name, occurred_at, module, subject_id, book_id, unit_id, payload
      FROM events
      WHERE ${clauses.join(' AND ')}
      ORDER BY occurred_at ASC
    `, params);

    const mod = modFilter || (rows[0] && rows[0].module) || 'intelligent_training';
    const tiers = tierOrderForModule(mod);
    const unitsMap = new Map();

    for (const r of rows) {
      const p = r.payload || {};
      const unitId = r.unit_id || p.unit_id || p.unit_name || 'default';
      const unitName = p.unit_name || p.knowledge || unitId;
      if (!unitsMap.has(unitId)) {
        const tierBreakdown = {};
        tiers.forEach(t => { tierBreakdown[t] = 0; });
        unitsMap.set(unitId, {
          user_id: r.user_id,
          module: r.module || mod,
          mode_label: MODE_DISPLAY_NAMES[r.module || mod] || (r.module || mod),
          subject_id: r.subject_id || p.subject_id,
          subject_name: p.subject_name || r.subject_id,
          book_id: r.book_id || p.book_id,
          book_name: p.book_name || '',
          unit_id: unitId,
          unit_name: unitName,
          accSum: 0,
          accCount: 0,
          highest_level_index: 0,
          challenges: 0,
          total_time_ms: 0,
          tier_breakdown: tierBreakdown,
          sessions: []
        });
      }
      const u = unitsMap.get(unitId);
      const acc = Number(p.accuracy);
      const timeMs = Number(p.use_time_ms) || 0;
      u.challenges += 1;
      u.total_time_ms += timeMs;
      if (Number.isFinite(acc)) {
        u.accSum += acc;
        u.accCount += 1;
      }
      const lvlIdx = tierIndexForModule(r.module || mod, acc);
      if (lvlIdx > u.highest_level_index) u.highest_level_index = lvlIdx;
      const tierName = tiers[lvlIdx] || tiers[0];
      u.tier_breakdown[tierName] = (u.tier_breakdown[tierName] || 0) + 1;
      u.sessions.push({
        accuracy: Number.isFinite(acc) ? acc : 0,
        level_index: lvlIdx,
        tier_name: tierName,
        occurred_at: r.occurred_at
      });
    }

    const details = Array.from(unitsMap.values()).map(u => ({
      module: u.module,
      mode_label: u.mode_label,
      subject_id: u.subject_id,
      subject_name: u.subject_name,
      book_id: u.book_id,
      book_name: u.book_name,
      unit_id: u.unit_id,
      unit_name: u.unit_name,
      avg_accuracy: u.accCount ? u.accSum / u.accCount : null,
      highest_level_index: u.highest_level_index,
      highest_evaluation: tiers[u.highest_level_index] || tiers[0],
      max_consecutive_perfect: maxConsecutivePerfectSessions(u.sessions),
      total_challenges: u.challenges,
      total_time_ms: u.total_time_ms,
      avg_time_ms: u.challenges ? Math.round(u.total_time_ms / u.challenges) : 0,
      tier_labels: tiers,
      tier_breakdown: u.tier_breakdown,
      recent_8_levels: u.sessions.slice(-8),
      error_url: (u.user_id && u.unit_id && /^\d+$/.test(String(u.unit_id)))
        ? `https://www.zhiyouxue100.com/trot/member/teacher/student/error/info?account=${encodeURIComponent(u.user_id)}&unitId=${encodeURIComponent(u.unit_id)}`
        : null
    }));

    res.json({ tiers, details });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── Sheet 11: Full-screen Notifications (霸屏通知配置 & 双向回传) ─────────
app.get('/api/notifications', async (req, res) => {
  try {
    const { rows } = await query(`
      SELECT n.*,
             COALESCE(
               (SELECT jsonb_agg(a ORDER BY a.acknowledged_at DESC)
                FROM notification_acks a
                WHERE a.notification_id = n.notification_id),
               '[]'::jsonb
             ) AS acks
      FROM fullscreen_notifications n
      ORDER BY n.created_at DESC
      LIMIT 100
    `);
    res.json(rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/notifications', async (req, res) => {
  try {
    const {
      target_user_id = null,
      title,
      content = '',
      image_url = null,
      borderless_image = true,
      audio_url = null,
      auto_play_audio = true,
      action_buttons = ['我知道了'],
      require_ack = true,
      allow_reply = true,
      auto_close_seconds = 0,
      expires_at = null,
      created_by = 'admin'
    } = req.body || {};

    if (!title || !String(title).trim()) {
      return res.status(400).json({ error: '通知标题不能为空 (title required)' });
    }
    const notificationId = 'fn_' + crypto.randomUUID();
    const buttons = Array.isArray(action_buttons) && action_buttons.length
      ? action_buttons
      : ['我知道了'];

    const { rows: [created] } = await query(`
      INSERT INTO fullscreen_notifications (
        notification_id, target_user_id, title, content, image_url,
        borderless_image, audio_url, auto_play_audio,
        action_buttons, require_ack, allow_reply, auto_close_seconds,
        status, created_by, expires_at
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10, $11, $12, 'active', $13, $14)
      RETURNING *
    `, [
      notificationId,
      target_user_id ? String(target_user_id).trim() : null,
      String(title).trim(),
      String(content || ''),
      image_url || null,
      borderless_image !== false,
      audio_url || null,
      auto_play_audio !== false,
      JSON.stringify(buttons),
      Boolean(require_ack),
      Boolean(allow_reply),
      Math.max(0, Number(auto_close_seconds) || 0),
      created_by,
      expires_at || null
    ]);

    if (global.__zyxWindowBridge && typeof global.__zyxWindowBridge.checkNotifications === 'function') {
      try { global.__zyxWindowBridge.checkNotifications(); } catch (e) {}
    }

    res.status(201).json(created);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/notifications/preview', (req, res) => {
  try {
    const body = req.body || {};
    const buttons = Array.isArray(body.action_buttons) && body.action_buttons.length
      ? body.action_buttons
      : ['我知道了', '立即去查看'];
    const previewNotif = {
      notification_id: 'preview_' + crypto.randomUUID(),
      title: (body.title && String(body.title).trim()) || '今日学习任务提醒（测试预览）',
      content: body.content != null && String(body.content).trim()
        ? String(body.content)
        : '请同学们先完成本轮智能训练的 8 道练习题，遇到不会的题目可点击右侧「咨询老师」按钮进行求助。',
      image_url: body.image_url !== undefined ? body.image_url : '/assets/notify-test-banner.svg',
      borderless_image: body.borderless_image !== false,
      audio_url: body.audio_url || null,
      auto_play_audio: body.auto_play_audio !== false,
      action_buttons: buttons,
      require_ack: body.require_ack !== false,
      allow_reply: body.allow_reply !== false,
      auto_close_seconds: Math.max(0, Number(body.auto_close_seconds) || 0),
      is_preview: true
    };
    const bridge = global.__zyxWindowBridge;
    const launched = Boolean(bridge && typeof bridge.previewNotification === 'function');
    if (launched) {
      bridge.previewNotification(previewNotif);
    }
    res.json({ ok: true, launched, notification: previewNotif });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.patch('/api/notifications/:id', async (req, res) => {
  try {
    const { status } = req.body || {};
    const { rows: [updated] } = await query(`
      UPDATE fullscreen_notifications
      SET status = COALESCE($2, status)
      WHERE notification_id = $1
      RETURNING *
    `, [req.params.id, status || null]);
    if (!updated) return res.status(404).json({ error: 'Notification not found' });
    res.json(updated);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.delete('/api/notifications/:id', async (req, res) => {
  try {
    await withTransaction(async (client) => {
      await client.query('DELETE FROM notification_acks WHERE notification_id = $1', [req.params.id]);
      await client.query('DELETE FROM fullscreen_notifications WHERE notification_id = $1', [req.params.id]);
    });
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/notifications/pending', async (req, res) => {
  try {
    const userId = String(req.query.user_id || '').trim();
    const { rows } = await query(`
      SELECT n.*
      FROM fullscreen_notifications n
      WHERE n.status = 'active'
        AND (n.expires_at IS NULL OR n.expires_at > CURRENT_TIMESTAMP)
        AND (n.target_user_id IS NULL OR n.target_user_id = '' OR ($1 <> '' AND n.target_user_id = $1))
        AND NOT EXISTS (
          SELECT 1 FROM notification_acks a
          WHERE a.notification_id = n.notification_id
            AND ($1 = '' OR a.user_id = $1)
        )
      ORDER BY n.created_at DESC
      LIMIT 5
    `, [userId]);
    res.json({ notifications: rows });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/notifications/:id/ack', async (req, res) => {
  try {
    const {
      user_id = 'unknown',
      user_name = null,
      action_taken = '我知道了',
      reply_text = '',
      displayed_at = null,
      duration_ms = null
    } = req.body || {};

    const ackId = 'ack_' + crypto.randomUUID();
    const { rows: [ack] } = await withTransaction(async (client) => {
      const inserted = await client.query(`
        INSERT INTO notification_acks (
          ack_id, notification_id, user_id, user_name,
          action_taken, reply_text, displayed_at, duration_ms
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
        RETURNING *
      `, [
        ackId,
        req.params.id,
        String(user_id || 'unknown'),
        user_name,
        action_taken,
        reply_text || '',
        displayed_at || null,
        duration_ms != null ? Math.round(Number(duration_ms)) : null
      ]);

      if (isValidStudentId(user_id)) {
        await insertEvent(client, {
          event_id: crypto.randomUUID(),
          user_id: String(user_id),
          user_name,
          event_type: 'fullscreen_notification_ack',
          occurred_at: new Date().toISOString(),
          module: 'system',
          mode: 'autonomous',
          notification_id: req.params.id,
          action_taken,
          reply_text,
          duration_ms
        });
      }
      return inserted;
    });

    res.status(201).json({ ok: true, ack });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── GET /api/stats (System overview metrics) ───────────────────────────────
app.get('/api/stats', async (req, res) => {
  if (statsCache && Date.now() - statsCacheAt < STATS_CACHE_MS) return res.json(statsCache);
  try {
    const [totals, accRow, byType, byMode, dbSize] = await Promise.all([
      query(`SELECT COUNT(*)::int AS total_events,
                    (SELECT COUNT(*)::int FROM explain_requests) AS total_explains,
                    COUNT(DISTINCT user_id)::int AS students,
                    COUNT(*) FILTER (WHERE event_type = 'assessment_graded')::int AS assessments
             FROM events WHERE user_id IS NOT NULL`),
      query(`SELECT AVG((payload->>'accuracy')::double precision) AS avg_acc
             FROM events WHERE event_type = 'assessment_graded'`),
      query(`SELECT event_type, COUNT(*)::int AS count
             FROM events GROUP BY event_type ORDER BY count DESC`),
      query(`SELECT COALESCE(mode, 'unspecified') AS mode, COUNT(*)::int AS count
             FROM events GROUP BY mode`),
      query(`SELECT 0::bigint AS db_size_bytes`)
    ]);
    const totalsRow = totals.rows[0] || {};
    const dbSizeBytes = 0;

    statsCache = {
      total_events: totalsRow.total_events || 0,
      total_explains: totalsRow.total_explains || 0,
      students: totalsRow.students || 0,
      assessments: totalsRow.assessments || 0,
      avg_accuracy: accRow.rows[0] ? accRow.rows[0].avg_acc : null,
      by_type: byType.rows,
      by_mode: byMode.rows,
      db_size_bytes: dbSizeBytes,
      engine_uptime_s: Math.floor(process.uptime())
    };
    statsCacheAt = Date.now();
    res.json(statsCache);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── POST /api/simulate (Generate realistic test telemetry) ─────────────────
app.post('/api/simulate', (req, res) => {
  // Test telemetry is permanently disabled in production. Keeping this route
  // non-generative makes accidental dashboard/API calls harmless.
  return res.status(410).json({ error: 'Synthetic student telemetry is disabled' });

  /* Legacy SQLite simulation implementation intentionally disabled.
  const type = req.body.type || 'quiz';
  const studentAccounts = ['73012318455', '73019842103', '73024519088', '73089012344'];
  const studentNames = ['李明轩 (Li Mingxuan)', '张子涵 (Zhang Zihan)', '王语嫣 (Wang Yuyan)', '陈浩然 (Chen Haoran)'];
  const idx = Math.floor(Math.random() * studentAccounts.length);
  const user_id = studentAccounts[idx];
  const user_name = studentNames[idx];
  const challengeId = 'chn_' + Math.random().toString(36).substring(2, 10);
  const now = new Date().toISOString();

  if (type === 'explain') {
    const qid = 'que_' + Math.random().toString(36).substring(2, 9);
    const explainEvent = {
      event_id: crypto.randomUUID(),
      user_id,
      challenge_id: challengeId,
      question_id: qid,
      source: Math.random() > 0.5 ? 'number_panel' : 'floating_button',
      question_content: '关于牛顿第一定律，下列说法正确的是：物体的运动状态发生改变，一定受到了外力的作用。',
      user_answer: ['B'],
      correct_answer: ['C'],
      is_correct: 0,
      time_on_question_ms: Math.floor(45000 + Math.random() * 50000),
      occurred_at: now
    };
    insertExplain.run(
      explainEvent.event_id, explainEvent.user_id, explainEvent.challenge_id,
      explainEvent.question_id, explainEvent.source, explainEvent.question_content,
      JSON.stringify(explainEvent.user_answer), JSON.stringify(explainEvent.correct_answer),
      explainEvent.is_correct, explainEvent.time_on_question_ms, explainEvent.occurred_at
    );
    return res.status(201).json({ simulated: 'explain', event: explainEvent });
  }

  if (type === 'click') {
    const categories = ['option_selected', 'question_switched', 'submit_clicked', 'explanation_clicked', 'media_clicked'];
    const cat = categories[Math.floor(Math.random() * categories.length)];
    const clickEvent = {
      event_id: crypto.randomUUID(),
      user_id,
      user_name,
      event_type: 'student_click',
      occurred_at: new Date().toISOString(),
      module: 'intelligent_training',
      mode: 'autonomous',
      subject_id: '050',
      challenge_id: 'cce3c0a9d68b4802',
      payload: {
        click_category: cat,
        target_tag: cat === 'option_selected' ? 'div' : 'button',
        target_text: cat === 'option_selected' ? 'B. 加速度恒定' : cat === 'submit_clicked' ? '提交测验' : cat === 'media_clicked' ? '播放微课' : '题号 3',
        target_class: 'option-item',
        target_id: 'opt_b',
        x: 480,
        y: 320,
        page_url: 'https://zhiyouxue100.com/trot/challenge/start',
        window_size: '1440x900'
      }
    };
    insertEvent.run(
      clickEvent.event_id, clickEvent.user_id, clickEvent.user_name,
      clickEvent.event_type, clickEvent.occurred_at,
      clickEvent.module, clickEvent.mode, clickEvent.subject_id,
      null, null, clickEvent.challenge_id, null, JSON.stringify(clickEvent)
    );
    return res.status(201).json({ simulated: 'click', event: clickEvent });
  }

  // Simulate full graded assessment
  const totalNum = 8;
  const rightNum = Math.floor(4 + Math.random() * 4);
  const wrongNum = totalNum - rightNum;
  const score = rightNum * 10;
  const accuracy = Number((rightNum / totalNum).toFixed(2));
  const useTime = Math.floor(90000 + Math.random() * 80000);

  const perQuestion = [];
  for (let i = 1; i <= totalNum; i++) {
    const isCorr = i <= rightNum;
    perQuestion.push({
      question_id: 'q_' + (1000 + i),
      wrapped_qid: 'wq_' + (5000 + i),
      is_correct: isCorr,
      time_ms: Math.floor(10000 + Math.random() * 20000)
    });
  }

  const assessmentEvent = {
    event_id: crypto.randomUUID(),
    user_id,
    user_name,
    team_id: 'cls_2026_phys',
    team_name: '高一物理实验班 (Physics Class 1)',
    event_type: 'assessment_graded',
    occurred_at: now,
    url: 'https://zhiyouxue100.com/trot/challenge/submit',
    method: 'POST',
    client_version: '1.0.0',
    mapping_version: 1,
    module: 'intelligent_training',
    mode: Math.random() > 0.4 ? 'autonomous' : 'task',
    subject_id: '050',
    subject_name: '物理',
    book_id: '050010001021100',
    book_name: '高中物理必修第一册',
    unit_id: '050010001021100001001',
    challenge_id: challengeId,
    task_id: null,
    score,
    accuracy,
    total_num: totalNum,
    right_num: rightNum,
    wrong_num: wrongNum,
    use_time_ms: useTime,
    per_question: perQuestion
  };

  insertEvent.run(
    assessmentEvent.event_id, assessmentEvent.user_id, assessmentEvent.user_name,
    assessmentEvent.event_type, assessmentEvent.occurred_at,
    assessmentEvent.module, assessmentEvent.mode, assessmentEvent.subject_id,
    assessmentEvent.book_id, assessmentEvent.unit_id, assessmentEvent.challenge_id,
    assessmentEvent.task_id, JSON.stringify(assessmentEvent)
  );

  res.status(201).json({ simulated: 'assessment_graded', event: assessmentEvent }); */
});

// ── POST /api/ingest-raw (Parse & ingest real network packet) ─────────────
app.post('/api/ingest-raw', async (req, res) => {
  try {
    const { url, method = 'POST', requestBody = '', responseText, status = 200 } = req.body || {};
    if (!url || !responseText) {
      return res.status(400).json({ error: 'url and responseText are required' });
    }
    const ev = extractors.buildEvent(url, method, requestBody, typeof responseText === 'object' ? JSON.stringify(responseText) : responseText, Number(status));
    if (!ev) {
      return res.status(422).json({ error: 'URL did not match any ZhiYouXue URL pattern in extractors.js' });
    }
    if (!hasValidStudent(ev)) {
      return res.status(422).json({ error: 'A verified numeric student ID is required' });
    }
    await withTransaction(async (client) => {
      await insertEvent(client, ev);
    });
    res.status(201).json({ ok: true, event: ev });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── POST /api/events/clear (Development flush) ─────────────────────────────
app.post('/api/events/clear', async (req, res) => {
  try {
    await clearData();
    res.json({ ok: true, message: 'All PostgreSQL tracking data cleared' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── Root redirect ─────────────────────────────────────────────────────────
app.get('/', (req, res) => {
  if (!IS_ADMIN_SERVER) return res.status(404).json({ error: 'Admin console is available in the admin application.' });
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

// ── Admin route alias ─────────────────────────────────────────────────────
app.get('/admin', (req, res) => {
  if (!IS_ADMIN_SERVER) return res.status(404).json({ error: 'Admin console is available in the admin application.' });
  res.redirect('/#settings');
});

// ── Start ─────────────────────────────────────────────────────────────────
const PORT = process.env.PORT || 3000;
// Serve the admin UI even when PostgreSQL is unavailable. API routes remain
// protected by the dbReady middleware above and return a clear 503 response.
const server = app.listen(PORT, () => {
  console.log(`ZhiYouXue Tracker API listening on :${PORT}`);
});

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.warn(`[SERVER] Port ${PORT} is already in use. Assuming another instance/external server is handling it.`);
  } else {
    console.error('[SERVER ERROR]', err);
  }
});

dbReady.then(() => {
  console.log('[DB] PostgreSQL schema is ready');
  setTimeout(() => {
    try {
      const http = require('http');
      http.get('http://127.0.0.1:' + PORT + '/api/stats', () => {}).on('error', () => {});
    } catch (_) {}
  }, 0);
}).catch((err) => {
  console.error('[DB STARTUP ERROR] PostgreSQL initialization failed:', describeError(err));
});

process.on('uncaughtException', (err) => {
  console.error('[UNCAUGHT EXCEPTION]', err);
});
module.exports = { app, server };
