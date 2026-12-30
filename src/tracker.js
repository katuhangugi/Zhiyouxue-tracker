(function () {
  if (window.__zyxTrackerLoaded) return;
  window.__zyxTrackerLoaded = true;

  // crypto.randomUUID is unavailable on some ordinary HTTP origins. Keep
  // browser injection functional there while still using the native API when
  // the page provides it.
  function createEventId(prefix = 'evt') {
    try {
      if (window.crypto && typeof window.crypto.randomUUID === 'function') {
        return window.crypto.randomUUID();
      }
      if (window.crypto && typeof window.crypto.getRandomValues === 'function') {
        const bytes = new Uint8Array(16);
        window.crypto.getRandomValues(bytes);
        bytes[6] = (bytes[6] & 0x0f) | 0x40;
        bytes[8] = (bytes[8] & 0x3f) | 0x80;
        const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
        return `${prefix}-${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
      }
    } catch (e) {}
    return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;
  }

  // ── Default endpoints (can be overridden by remote config) ───────────────
  let API = 'http://localhost:3000/api/ingest';
  let EXPLAIN_API = 'http://localhost:3000/api/explain-request';
  // ────────────────────────────────────────────────────────────────────────

  const SESSION_ID = createEventId('session');
  window.__zyxContext = window.__zyxContext || {};

  let config = { events: {}, modules: {}, modes: {} };
  const pendingIdentityEvents = [];
  const pendingExplainPayloads = [];

  // Load config on start
  (async () => {
    try {
      if (window.__trackerIPC && window.__trackerIPC.invoke) {
        const cfg = await window.__trackerIPC.invoke('get-config');
        if (cfg) {
          config = cfg;
          if (cfg.api_url) API = cfg.api_url;
          if (cfg.explain_url) EXPLAIN_API = cfg.explain_url;
        }
      }
    } catch (e) { }
  })();

  // Hot-reload config without app restart
  if (window.__trackerIPC && window.__trackerIPC.on) {
    window.__trackerIPC.on('config-updated', (cfg) => {
      config = cfg;
      if (cfg.api_url) API = cfg.api_url;
      if (cfg.explain_url) EXPLAIN_API = cfg.explain_url;
    });
  }

  function validAccount(value) {
    const account = String(value == null ? '' : value).trim();
    return /^\d{8,}$/.test(account) ? account : null;
  }

  function getUser() {
    // 1. Try window.PAGEUSER (populated by site JS on login)
    const pageAccount = validAccount(window.PAGEUSER && (window.PAGEUSER.account || window.PAGEUSER.userId));
    if (pageAccount) {
      return {
        account: pageAccount,
        userId: validAccount(window.PAGEUSER.userId) || pageAccount,
        identityId: window.PAGEUSER.identityId || window.PAGEUSER.identity_id || null,
        userName: window.PAGEUSER.userName || window.PAGEUSER.name || '学生',
        teamId: window.PAGEUSER.teamId || null,
        teamName: window.PAGEUSER.teamName || null
      };
    }

    // 2. Scan localStorage for identity tokens
    try {
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (!key) continue;
        if (!/(auth|login|user|student|member|account)/i.test(key)) continue;
        const val = localStorage.getItem(key);
        if (!val) continue;
        try {
            const obj = JSON.parse(val);
            const uid = validAccount(obj && (obj.userId || obj.account || obj.studentId || obj.uid || obj.id));
          const uname = obj && (obj.userName || obj.name || obj.nickName || obj.studentName);
          if (uid && String(uid).length >= 5) {
            // Cache in PAGEUSER so next lookup is fast
            window.PAGEUSER = window.PAGEUSER || {};
            window.PAGEUSER.account = String(uid);
            if (uname) window.PAGEUSER.userName = String(uname);
            return { account: String(uid), userId: String(uid), userName: String(uname || '学生'), teamId: null, teamName: null };
          }
        } catch (e) {}
      }
    } catch (e) {}

    // 3. Scan sessionStorage
    try {
      for (let i = 0; i < sessionStorage.length; i++) {
        const key = sessionStorage.key(i);
        if (!key) continue;
        if (!/(auth|login|user|student|member|account)/i.test(key)) continue;
        const val = sessionStorage.getItem(key);
        if (!val) continue;
        try {
            const obj = JSON.parse(val);
            const uid = validAccount(obj && (obj.userId || obj.account || obj.studentId || obj.uid));
          const uname = obj && (obj.userName || obj.name || obj.studentName);
          if (uid && String(uid).length >= 5) {
            window.PAGEUSER = window.PAGEUSER || {};
            window.PAGEUSER.account = String(uid);
            if (uname) window.PAGEUSER.userName = String(uname);
            return { account: String(uid), userId: String(uid), userName: String(uname || '学生'), teamId: null, teamName: null };
          }
        } catch (e) {}
      }
    } catch (e) {}

    // 4. Scan cookies for numeric account ID
    try {
      const cookies = document.cookie.split(';');
      for (const c of cookies) {
        const [k, v] = c.trim().split('=');
        if (!/(auth|login|user|student|member|account)/i.test(k)) continue;
        if (!v) continue;
        const decoded = decodeURIComponent(v);
        // Look for numeric user IDs >= 8 digits
        if (/^\d{8,}$/.test(decoded.trim())) {
          window.PAGEUSER = window.PAGEUSER || {};
          window.PAGEUSER.account = decoded.trim();
          return { account: decoded.trim(), userId: decoded.trim(), userName: '学生', teamId: null, teamName: null };
        }
        // Look for JSON in cookie value
        try {
            const obj = JSON.parse(decoded);
            const uid = validAccount(obj && (obj.userId || obj.account || obj.uid));
            if (uid) {
            window.PAGEUSER = window.PAGEUSER || {};
            window.PAGEUSER.account = String(uid);
            return { account: String(uid), userId: String(uid), userName: obj.userName || obj.name || '学生', teamId: null, teamName: null };
          }
        } catch (e) {}
      }
    } catch (e) {}

    // 5. Scan page meta tags / data attributes
    try {
      const metaUser = document.querySelector('meta[name="user-id"], meta[name="userId"], [data-user-id], [data-uid]');
      if (metaUser) {
        const uid = metaUser.getAttribute('content') || metaUser.getAttribute('data-user-id') || metaUser.getAttribute('data-uid');
        if (validAccount(uid)) {
          const account = validAccount(uid);
          window.PAGEUSER = window.PAGEUSER || {};
          window.PAGEUSER.account = account;
          return { account, userId: account, userName: '学生', teamId: null, teamName: null };
        }
      }
    } catch (e) {}

    // Do not create a placeholder identity. Events are held until the site
    // reveals a verified student account, so the database never receives an
    // "anonymous" student record.
    return null;
  }

  // ── Config gate ──────────────────────────────────────────────────────────
  function isEnabled(event) {
    if (config.events && config.events[event.event_type] === false) return false;
    if (event.module && config.modules && config.modules[event.module] === false) return false;
    if (event.mode && config.modes && config.modes[event.mode] === false) return false;
    return true;
  }

  // ── Native IPC + WAL send + flush ─────────────────────────────────────────
  function decorateEvent(event) {
    if (!event) return event;
    event.session_id = event.session_id || SESSION_ID;
    const pageUser = window.PAGEUSER || {};
    const user = getUser();
    const identity = event.identity_id || event.identityId || event.identity || pageUser.identityId || pageUser.identity_id || (user && user.identityId) || null;
    event.identity_id = identity;
    event.identity = event.identity || identity;
    if (event.team_id == null && (pageUser.teamId || (user && user.teamId))) {
      event.team_id = pageUser.teamId || user.teamId;
    }
    if (event.team_name == null && (pageUser.teamName || (user && user.teamName))) {
      event.team_name = pageUser.teamName || user.teamName;
    }
    return event;
  }

  async function send(event) {
    if (!event) return;
    decorateEvent(event);
    if (!isEnabled(event)) return;
    if (!event.user_id) {
      const user = getUser();
      if (user && user.account) {
        event.user_id = user.account;
        event.user_name = event.user_name || user.userName || null;
      } else {
        // Login identity can arrive after the first API responses. Hold a
        // small backlog and attach the real identity once it is available.
        if (pendingIdentityEvents.length < 100) pendingIdentityEvents.push(event);
        return;
      }
    }

    // 1. If running inside the installed Electron EXE, send immediately via native IPC
    if (window.__trackerIPC && window.__trackerIPC.send) {
      try {
        window.__trackerIPC.send('ingest-event', event);
      } catch (e) { }
    }

    // 2. Put into IndexedDB WAL queue for durable offline/retry buffering
    if (window.__zyxQueue && window.__zyxQueue.put) {
      await window.__zyxQueue.put(event);
    }
    flush();
  }

  let flushing = false;
  function flushPendingIdentity() {
    const user = getUser();
    if (!user || !user.account) return;
    const pending = pendingIdentityEvents.splice(0, pendingIdentityEvents.length);
    for (const event of pending) {
      event.user_id = user.account;
      event.user_name = event.user_name || user.userName || null;
      send(event);
    }
    const pendingExplains = pendingExplainPayloads.splice(0, pendingExplainPayloads.length);
    for (const payload of pendingExplains) sendExplain(payload);
  }
  setInterval(flushPendingIdentity, 1000);
  async function flush() {
    if (flushing || !navigator.onLine) return;
    flushing = true;
    try {
      if (!window.__zyxQueue) { flushing = false; return; }
      while (true) {
        const events = await window.__zyxQueue.all();
        if (!events.length) break;

        const batch = events.slice(0, 50);
        const targetApi = config.api_url || API;
        const res = await fetch(targetApi, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ events: batch }),
          keepalive: true
        });
        if (res.ok) {
          if (window.__zyxQueue.removeMany) {
            await window.__zyxQueue.removeMany(batch.map(ev => ev.event_id));
          } else {
            for (const ev of batch) await window.__zyxQueue.remove(ev.event_id);
          }
          if (events.length <= batch.length) break;
        } else {
          break;
        }
      }
    } catch (e) { }
    flushing = false;
  }

  setInterval(flush, 1500);
  window.addEventListener('online', flush);

  // sendBeacon on unload — last-resort delivery
  window.addEventListener('pagehide', async () => {
    const events = await window.__zyxQueue.all();
    if (!events.length) return;
    try {
      navigator.sendBeacon(API, new Blob(
        [JSON.stringify({ events })],
        { type: 'application/json' }
      ));
    } catch (e) { }
  });

  // Keep the latest question set in memory. This lets an AI Help click be
  // linked to the actual question instead of only being stored as a generic
  // button click.
  function rememberQuestionContext(ev) {
    if (!ev) return;
    const ctx = window.__zyxContext;
    if (ev.module) ctx.module = ev.module;
    if (ev.challenge_id) ctx.challenge_id = ev.challenge_id;
    if (ev.subject_id) ctx.subject_id = ev.subject_id;
    if (ev.subject_name) ctx.subject_name = ev.subject_name;
    if (ev.book_id) ctx.book_id = ev.book_id;
    if (ev.book_name) ctx.book_name = ev.book_name;
    if (ev.unit_id) ctx.unit_id = ev.unit_id;
    if (ev.task_id || ev.mission_id) ctx.task_id = ev.task_id || ev.mission_id;
    if (ev.event_type === 'question_set_loaded' && Array.isArray(ev.questions)) {
      ctx.questions = ev.questions;
    }
    if (ev.event_type === 'question_answered' && ev.question_id) {
      ctx.current_question_id = ev.question_id;
      ctx.current_question = {
        que_id: ev.question_id,
        content_html: ev.question_content || null,
        answers: ev.answers || []
      };
    }
  }

  function questionId(question) {
    if (!question) return null;
    return question.que_id || question.question_id || question.questionTeamId || question.questionTeamID ||
      question.wrapped_qid || question.wrappedQID || question.id || null;
  }

  function domHash(value) {
    let hash = 0;
    const text = String(value || '');
    for (let i = 0; i < text.length; i++) hash = ((hash << 5) - hash + text.charCodeAt(i)) | 0;
    return Math.abs(hash).toString(36);
  }

  function ancestorNodes(element) {
    const nodes = [];
    let node = element;
    for (let i = 0; node && i < 12; i++, node = node.parentElement) nodes.push(node);
    return nodes;
  }

  function cleanQuestionText(value) {
    return String(value == null ? '' : value).replace(/<[^>]*>/g, ' ')
      .replace(/\s+/g, ' ').trim();
  }

  function questionStem(scope) {
    if (!scope || !scope.querySelector) return '';
    const stem = scope.querySelector(
      '[data-question-content], [data-question-text], .question-title, .question-text, .stem, .stem-content, .question-stem, .title'
    );
    const text = cleanQuestionText(stem && (stem.innerText || stem.textContent));
    return text.length > 2 ? text : '';
  }

  function resolveQuestionForElement(element) {
    const ctx = window.__zyxContext || {};
    const nodes = ancestorNodes(element);
    const scope = nodes.find(node => node.matches && node.matches(
      '[data-question-team-id], [data-questionteamid], [data-question-id], [data-questionid], [data-qid], [data-que-id], [data-queid], .question-item, .quest-item, .question-content, .exercise-item, .exam-question, [id*="question"], [class*="question"]'
    )) || (nodes[0] || null);
    const attributes = [
      'data-question-id', 'data-questionid', 'data-question-team-id',
      'data-questionteamid', 'data-qid', 'data-que-id', 'data-queid',
      'data-wrapped-qid', 'data-wrappedqid', 'data-id', 'data-question'
    ];
    const ids = [];
    nodes.forEach(node => {
      if (!node || !node.getAttribute) return;
      attributes.forEach(attr => {
        const value = node.getAttribute(attr);
        if (value) ids.push(String(value));
      });
    });

    const questions = Array.isArray(ctx.questions) ? ctx.questions : [];
    let question = questions.find(q => ids.includes(String(q.que_id)) || ids.includes(String(q.wrapped_qid)));

    // Some page variants do not expose a question id in the DOM. In that
    // case, match the visible question text against the captured question set.
    const visibleText = cleanQuestionText(questionStem(scope) || (scope && scope.innerText) || '');
    if (!question && visibleText) {
      question = questions.find(q => {
        const content = cleanQuestionText(q.content_html || q.content || q.question_content);
        return content.length > 12 && visibleText.includes(content.slice(0, Math.min(content.length, 40)));
      });
    }
    if (!question && ctx.current_question) question = ctx.current_question;
    if (question) return question;

    return {
      que_id: ids[0] || ctx.current_question_id || (visibleText ? `dom-${domHash(visibleText)}` : null),
      content_html: visibleText || null,
      answers: []
    };
  }

  function rememberVisibleQuestion(element) {
    const question = resolveQuestionForElement(element);
    const id = questionId(question);
    if (!id && !question.content_html) return;
    if (id !== window.__zyxContext.current_question_id) {
      window.__zyxContext.current_question = question;
      window.__zyxContext.current_question_id = id;
      window.__zyxContext.current_question_started_at = Date.now();
    }
  }

  function selectedAnswers(element) {
    const scope = element && element.closest
      ? (element.closest('.question-item, .quest-item, .question-content, form') || document)
      : document;
    let answerNodes = Array.from(scope.querySelectorAll(
      'input:checked, [aria-checked="true"], .selected, .is-selected, .active.answer, .answer-selected'
    )).slice(0, 8);
    if (!answerNodes.length && element) answerNodes = [element];
    return [...new Set(answerNodes.map(node => {
      return answerValueFromElement(node);
    }).map(value => String(value).trim()).filter(Boolean))];
  }

  function answerValueFromElement(element) {
    if (!element) return '';
    const attrs = ['data-answer-id', 'data-answerid', 'data-option-id', 'data-optionid', 'data-value', 'data-answer', 'value'];
    for (const attr of attrs) {
      const value = element.getAttribute && element.getAttribute(attr);
      if (value != null && String(value).trim()) return String(value).trim();
    }
    const text = cleanQuestionText(element.innerText || element.textContent || '');
    const marker = text.match(/^([A-H])(?:[.、)\s]|$)/i);
    if (marker) return marker[1].toUpperCase();
    return text.slice(0, 160);
  }

  function isCorrectAnswer(answer) {
    if (!answer) return false;
    const value = answer.correct ?? answer.isCorrect ?? answer.iscorrect ?? answer.is_correct;
    return value === true || value === 1 || ['1', 'true', 'yes', 'y', 'correct', 'right'].includes(String(value).toLowerCase());
  }

  function correctAnswers(question) {
    if (!question || !Array.isArray(question.answers)) return [];
    return question.answers
      .filter(isCorrectAnswer)
      .map(answer => String(answer.id ?? answer.answer_id ?? answer.value ?? answer.content ?? '').trim())
      .filter(Boolean);
  }

  function answerCorrectness(question, selected) {
    const correct = correctAnswers(question);
    const chosen = (Array.isArray(selected) ? selected : [selected])
      .map(value => String(value == null ? '' : value).trim())
      .filter(Boolean);
    if (!correct.length || !chosen.length) return null;
    if (correct.length !== chosen.length) return false;
    const expected = new Set(correct);
    return chosen.every(value => expected.has(value));
  }

  function isAiHelpAction(text) {
    return /(?:\bai\b|ai(?:\s|-)*(?:help|assistant|tutor|answer|explain)|智能(?:答疑|助手|讲解)|(?:问|咨询|求助|答疑).{0,4}ai|ai.{0,4}(?:答疑|讲解|解析|辅导|求助)|学习助手|在线答疑|help|doubt|explain|解析|答疑|求助)/i.test(text || '');
  }

  function enrichQuestionContent(ev) {
    if (!ev) return ev;
    const ctx = window.__zyxContext || {};
    const questions = Array.isArray(ctx.questions) ? ctx.questions : [];
    const matches = (id) => questions.find(q => String(questionId(q) || '') === String(id || '') || String(q.wrapped_qid || '') === String(id || ''));
    if (ev.event_type === 'question_answered' && !ev.question_content) {
      const match = matches(ev.question_id) || ctx.current_question;
      if (match && (match.content_html || match.content || match.question_content)) {
        ev.question_content = match.content_html || match.content || match.question_content;
      }
    }
    if (Array.isArray(ev.per_question)) {
      ev.per_question = ev.per_question.map(row => {
        if (!row || row.question_content) return row;
        const match = matches(row.question_id || row.wrapped_qid);
        return match ? { ...row, question_content: match.content_html || match.content || match.question_content || null } : row;
      });
    }
    if (ev.event_type === 'assessment_graded') {
      // Aggregate knowledge points from loaded questions if not already present
      if (!Array.isArray(ev.knowledge_points) || !ev.knowledge_points.length) {
        const kpSet = new Set();
        questions.forEach(q => {
          (q.knowledge_tags || []).forEach(t => { if (t && t.name) kpSet.add(String(t.name).trim()); });
        });
        if (kpSet.size) ev.knowledge_points = Array.from(kpSet);
      }
      // Attach practice-session hint video watch stats (Sheet 3 & 4: 其中观看解题思路 次数/时长/完播或未完播)
      const hints = window.__zyxPracticeHints || { count: 0, total_ms: 0, completed: null };
      if (!ev.hint_watch_count && hints.count > 0) {
        ev.hint_watch_count = hints.count;
        ev.hint_watch_duration_ms = hints.total_ms;
        ev.hint_watch_completed = hints.completed;
      }
      window.__zyxPracticeHints = { count: 0, total_ms: 0, completed: null };
    }
    return ev;
  }

  function handleCapturedEvent(ev) {
    enrichQuestionContent(ev);
    rememberQuestionContext(ev);
    const user = getUser();
    if (user && user.account && window.__trackerIPC && window.__trackerIPC.send) {
      window.__trackerIPC.send('active-user-changed', { user_id: user.account, user_name: user.userName || null });
    }
    send(ev);
    if (ev.event_type === 'question_set_loaded') {
      relayQuestionsToPanel(ev);
    }
    if (ev.event_type === 'assessment_graded') relayToPanel(ev);
  }

  // ── XHR hook ─────────────────────────────────────────────────────────────
  const XHR = XMLHttpRequest.prototype;
  const origOpen = XHR.open;
  const origSend = XHR.send;

  XHR.open = function (method, url) {
    this.__zyx = { method, url };
    return origOpen.apply(this, arguments);
  };

  XHR.send = function (body) {
    const info = this.__zyx;
    if (info) {
      this.addEventListener('load', () => {
        try {
          const ev = window.__zyxExtract.buildEvent(
            info.url, info.method, body, this.responseText, this.status
          );
          if (ev) {
            handleCapturedEvent(ev);
          }
        } catch (e) { }
      });
    }
    return origSend.apply(this, arguments);
  };

  // ── fetch hook ───────────────────────────────────────────────────────────
  const origFetch = window.fetch;
  window.fetch = async function (input, init) {
    const url = typeof input === 'string' ? input : input.url;
    const method = (init && init.method) || 'GET';
    const body = init && init.body;
    const res = await origFetch.apply(this, arguments);
    try {
      const clone = res.clone();
      clone.text().then(text => {
        const ev = window.__zyxExtract.buildEvent(url, method, body, text, res.status);
        if (ev) {
          handleCapturedEvent(ev);
        }
      });
    } catch (e) { }
    return res;
  };

  // ── Relay assessment result & active questions to panel window via IPC ──────
  function relayQuestionsToPanel(ev) {
    if (!window.__trackerIPC || !window.__trackerIPC.send) return;
    const ctx = window.__zyxContext || {};
    const qs = (ev && Array.isArray(ev.questions) ? ev.questions : ctx.questions) || [];
    window.__trackerIPC.send('panel-questions-updated', {
      challenge_id: (ev && ev.challenge_id) || ctx.challenge_id || null,
      module: (ev && ev.module) || ctx.module || null,
      mode: (ev && ev.mode) || ctx.mode || 'autonomous',
      subject_id: (ev && ev.subject_id) || ctx.subject_id || null,
      subject_name: (ev && ev.subject_name) || ctx.subject_name || null,
      book_id: (ev && ev.book_id) || ctx.book_id || null,
      book_name: (ev && ev.book_name) || ctx.book_name || null,
      unit_id: (ev && ev.unit_id) || ctx.unit_id || null,
      unit_name: (ev && ev.unit_name) || ctx.unit_name || null,
      questions: qs.map((q, idx) => ({
        number: idx + 1,
        question_id: questionId(q),
        question_content: cleanQuestionText(q.content_html || q.content || q.question_content || '').slice(0, 120),
        is_correct: null
      }))
    });
  }

  function relayToPanel(ev) {
    const payload = {
      challenge_id: ev.challenge_id,
      module: ev.module || window.__zyxContext.module || null,
      mode: ev.mode || window.__zyxContext.mode || 'autonomous',
      subject_id: ev.subject_id || window.__zyxContext.subject_id || null,
      subject_name: ev.subject_name || window.__zyxContext.subject_name || null,
      book_id: ev.book_id || window.__zyxContext.book_id || null,
      book_name: ev.book_name || window.__zyxContext.book_name || null,
      unit_id: ev.unit_id || window.__zyxContext.unit_id || null,
      unit_name: ev.unit_name || window.__zyxContext.unit_name || null,
      questions: (ev.per_question || []).map((q, idx) => ({
        number: idx + 1,
        question_id: q.question_id,
        is_correct: q.is_correct,
        time_ms: q.time_ms,
        user_answer: null,      // filled by question_set_loaded context
        correct_answer: null
      }))
    };
    window.__trackerIPC.send('assessment-result', payload);
  }

  // Resolve a rendered question card for the native Electron capture path.
  // This intentionally returns null when the page does not expose a reliable
  // one-question boundary. The caller must refuse the request in that case;
  // capturing the app shell or the whole paper is never an acceptable fallback.
  window.__zyxGetQuestionForCapture = async function (questionNumber) {
    const rawNumber = Number(questionNumber);
    const num = Number.isFinite(rawNumber) ? Math.max(1, Math.floor(rawNumber)) : 1;
    const ctx = window.__zyxContext || {};
    const questions = Array.isArray(ctx.questions) ? ctx.questions : [];
    const qMeta = questions[num - 1] || null;
    const clean = value => cleanQuestionText(value || '');
    const idAttributes = [
      'data-question-team-id', 'data-questionteamid', 'data-question-id',
      'data-questionid', 'data-qid', 'data-que-id', 'data-queid'
    ];
    const rootSelectors = [
      '[data-question-team-id]', '[data-questionteamid]', '[data-question-id]',
      '[data-questionid]', '[data-qid]', '[data-que-id]', '[data-queid]',
      '.question-item', '.quest-item', '.exercise-item', '.exam-question',
      '.question-card', '[class*="question-wrap"]', '[class*="question-item"]',
      '[class*="exercise-item"]', '.question-content', '.question-box',
      '[class*="subject-item"]', '[id^="question-"]'
    ];
    const rootSelectorText = rootSelectors.join(', ');
    const typePattern = '(?:单选题|单项选择题|多选题|多项选择题|判断题|填空题|解答题|简答题|选择题)';
    const markerPattern = new RegExp(
      '^\\s*(\\d+)\\s*[.．、:：)]?\\s*' + typePattern + '(?:\\s*[（(][^）)]*[）)])?\\s*$',
      'i'
    );

    const textOf = element => clean(element && (element.innerText || element.textContent));
    const rendered = element => {
      if (!element || element.nodeType !== 1) return false;
      const style = getComputedStyle(element);
      if (style.display === 'none' || style.visibility === 'hidden') return false;
      const rect = element.getBoundingClientRect();
      return rect.width > 30 && rect.height > 20;
    };
    const isRootLike = element => {
      if (!element || !element.matches) return false;
      try { return element.matches(rootSelectorText); } catch (e) { return false; }
    };
    const markerNumber = element => {
      const match = markerPattern.exec(textOf(element));
      return match ? Number(match[1]) : null;
    };

    const allElements = () => Array.from(document.querySelectorAll('body *'));
    const markerNodes = () => allElements().filter(element => {
      if (!rendered(element) || markerNumber(element) == null) return false;
      return !Array.from(element.children || []).some(child => markerNumber(child) != null);
    });
    const markersInside = (element, markers) => markers
      .filter(marker => marker === element || element.contains(marker));
    const hasOneQuestion = (element, markers) => {
      const numbers = new Set(markersInside(element, markers).map(markerNumber));
      numbers.delete(null);
      return numbers.size <= 1;
    };
    const hasQuestionDetails = element => {
      if (!rendered(element)) return false;
      const text = textOf(element);
      if (text.length < 12) return false;
      const details = element.querySelector(
        'input, textarea, button, img, [role="radio"], [role="checkbox"], ' +
        '[class*="option"], [class*="answer"], [class*="choice"], [class*="knowledge"]'
      );
      const rect = element.getBoundingClientRect();
      return Boolean(details) || rect.height >= 80;
    };
    const rootScore = element => {
      if (!element || !element.matches) return -1;
      const className = String(element.className || '').toLowerCase();
      const id = String(element.id || '').toLowerCase();
      let score = 0;
      if (idAttributes.some(attr => element.hasAttribute(attr))) score += 100;
      if (/question-item|quest-item|exercise-item|exam-question/.test(className)) score += 60;
      if (/question-card|question-wrap/.test(className)) score += 45;
      if (/question-/.test(id)) score += 30;
      return score;
    };
    const chooseBest = (candidates, markers) => {
      const valid = candidates.filter(element => rendered(element) &&
        hasQuestionDetails(element) && hasOneQuestion(element, markers));
      valid.sort((a, b) => {
        const scoreDiff = rootScore(b) - rootScore(a);
        if (scoreDiff) return scoreDiff;
        const ar = a.getBoundingClientRect();
        const br = b.getBoundingClientRect();
        return (ar.width * ar.height) - (br.width * br.height);
      });
      return valid[0] || null;
    };
    const sameValue = (a, b) => a != null && b != null && String(a) === String(b);

    // If an answer-sheet pager exists, use only a number-only control. A
    // question card carrying data-index is not a pager and must not be clicked.
    let markers = markerNodes();
    const pagerCandidates = Array.from(document.querySelectorAll(
      '.question-num, .quest-num, .q-num, .answer-card li, .answer-card button, ' +
      '.card-num, .num-item, [data-question-num], [data-question-number], [data-index]'
    ));
    const pager = pagerCandidates.find(element => {
      if (!rendered(element)) return false;
      const text = textOf(element);
      if (!/^\\d{1,3}$/.test(text)) return false;
      const dataNumber = element.getAttribute('data-question-num') ||
        element.getAttribute('data-question-number');
      const dataIndex = element.getAttribute('data-index');
      return sameValue(dataNumber, num) || sameValue(dataIndex, num) || sameValue(dataIndex, num - 1) || text === String(num);
    });
    if (pager && typeof pager.click === 'function') {
      try { pager.click(); } catch (e) {}
      await new Promise(resolve => setTimeout(resolve, 120));
      markers = markerNodes();
    }

    const targetMarkerNodes = markers.filter(marker => markerNumber(marker) === num);
    let target = null;

    // First choice: a question-team/question id supplied by the learning API.
    const wantedId = qMeta && questionId(qMeta);
    if (wantedId) {
      const idMatches = allElements().filter(element => rendered(element) &&
        idAttributes.some(attr => sameValue(element.getAttribute(attr), wantedId)));
      target = chooseBest(idMatches, markers);
    }

    // Next use explicit per-question number attributes, then known question
    // card roots. These candidates are always rejected if they contain a
    // marker for another numbered question.
    if (!target) {
      const numberMatches = allElements().filter(element => {
        if (!rendered(element)) return false;
        const value = element.getAttribute('data-question-num') ||
          element.getAttribute('data-question-number') || element.getAttribute('data-qno');
        return sameValue(value, num);
      });
      target = chooseBest(numberMatches, markers);
    }
    if (!target) {
      const knownRoots = allElements().filter(isRootLike);
      const markerRoots = knownRoots.filter(root => targetMarkerNodes.some(marker => root.contains(marker)));
      target = chooseBest(markerRoots, markers);

      // When a page renders one root per question but omits marker text from
      // the DOM, the API order is the only safe fallback. It still requires a
      // recognized question-root class and a complete-looking card.
      if (!target && questions.length >= num) {
        for (const selector of rootSelectors) {
          let matches = [];
          try { matches = Array.from(document.querySelectorAll(selector)); } catch (e) {}
          matches = matches.filter(element => rendered(element) && hasQuestionDetails(element) && hasOneQuestion(element, markers));
          if (matches.length >= num) {
            target = matches[num - 1] || null;
            if (target) break;
          }
        }
      }
    }

    // If the marker exists but the page uses an unusual root class, accept a
    // nearby form/list item only when it is explicitly a question-like block.
    if (!target) {
      for (const marker of targetMarkerNodes) {
        for (let node = marker.parentElement; node && node !== document.body; node = node.parentElement) {
          const className = String(node.className || '').toLowerCase();
          const tag = String(node.tagName || '').toLowerCase();
          const questionLike = isRootLike(node) || tag === 'form' ||
            (tag === 'li' && /question|quest|exercise|problem/.test(className));
          if (questionLike && hasQuestionDetails(node) && hasOneQuestion(node, markers)) {
            target = node;
            break;
          }
        }
        if (target) break;
      }
    }

    // Last metadata match is still restricted to known question roots. There
    // is deliberately no main/#app/.content/document.body fallback.
    if (!target && qMeta) {
      const snippet = clean(qMeta.content_html || qMeta.content || qMeta.question_content).slice(0, 64);
      if (snippet.length >= 12) {
        const roots = allElements().filter(element => isRootLike(element) &&
          textOf(element).includes(snippet));
        target = chooseBest(roots, markers);
      }
    }

    if (target && target.scrollIntoView) {
      try { target.scrollIntoView({ behavior: 'instant', block: 'center', inline: 'nearest' }); } catch (e) {
        try { target.scrollIntoView({ block: 'center', inline: 'nearest' }); } catch (_) {}
      }
      await new Promise(resolve => {
        requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 60)));
      });
    }

    const rect = target && target.getBoundingClientRect();
    const left = rect ? Math.max(0, Math.floor(rect.left)) : 0;
    const top = rect ? Math.max(0, Math.floor(rect.top)) : 0;
    const right = rect ? Math.min(window.innerWidth, Math.ceil(rect.right)) : 0;
    const bottom = rect ? Math.min(window.innerHeight, Math.ceil(rect.bottom)) : 0;
    const captureRect = target && rect && right - left > 100 && bottom - top > 40
      ? { x: left, y: top, width: right - left, height: bottom - top }
      : null;
    const user = getUser() || {};
    return {
      rect: captureRect,
      question_number: num,
      question_id: (qMeta && questionId(qMeta)) || ctx.current_question_id || `q-${num}`,
      question_content: clean((qMeta && (qMeta.content_html || qMeta.content)) || (target && target.innerText) || '').slice(0, 500),
      answers: (qMeta && qMeta.answers) || [],
      user_id: user.account || null,
      user_name: user.userName || null,
      module: ctx.module || null,
      mode: ctx.mode || 'autonomous',
      subject_id: ctx.subject_id || null,
      subject_name: ctx.subject_name || null,
      book_id: ctx.book_id || null,
      book_name: ctx.book_name || null,
      unit_id: ctx.unit_id || null,
      unit_name: ctx.unit_name || null,
      challenge_id: ctx.challenge_id || null
    };
  };

  // ── Floating "?" button ──────────────────────────────────────────────────
  const floatBtn = document.createElement('div');
  floatBtn.id = '__zyx_float';
  floatBtn.innerHTML = '?';
  floatBtn.style.cssText = `
    position: fixed; right: 240px; top: 50%;
    width: 44px; height: 44px; border-radius: 50%;
    background: #2563eb; color: white; font-size: 20px;
    display: flex; align-items: center; justify-content: center;
    cursor: pointer; z-index: 999999; box-shadow: 0 2px 8px rgba(0,0,0,.3);
    user-select: none; display: none;
  `;
  floatBtn.addEventListener('click', async () => {
    const current = window.__zyxContext.current_question;
    if (!current) return;
    await sendExplain({
      source: 'floating_button',
      question: current,
      user_answer: window.__zyxContext.current_user_answer || []
    });
  });
  document.documentElement.appendChild(floatBtn);

  // Listen for explain requests forwarded from panel via main process
  window.__trackerIPC.on('incoming-explain-request', async (payload) => {
    await sendExplain(payload);
  });

  // ── Explain request ──────────────────────────────────────────────────────
  async function sendExplain(payload) {
    const user = getUser();
    if (!user || !user.account) {
      if (pendingExplainPayloads.length < 20) pendingExplainPayloads.push(payload);
      return;
    }
    const question = payload.question || {};
    const body = {
      event_id: payload.event_id || createEventId(),
      event_type: 'explain_requested',
      user_id: user.account || user.userId || null,
      user_name: user.userName || null,
      challenge_id: payload.challenge_id || window.__zyxContext.challenge_id,
      question_id: questionId(question) || payload.question_id || window.__zyxContext.current_question_id || null,
      question_number: payload.question_number ?? null,
      source: payload.source,
      question_content: question.content_html || payload.question_content || null,
      screenshot_data: payload.screenshot_data || null,
      imgkey: payload.imgkey || null,
      answers: question.answers || payload.answers || [],
      user_answer: payload.user_answer || [],
      correct_answer: payload.correct_answer || [],
      is_correct: payload.is_correct === true || payload.is_correct === 1
        ? true
        : payload.is_correct === false || payload.is_correct === 0
          ? false
          : null,
      time_on_question_ms: payload.time_on_question_ms ?? null,
      module: payload.module || window.__zyxContext.module || null,
      mode: payload.mode || window.__zyxContext.mode || 'autonomous',
      subject_id: payload.subject_id || window.__zyxContext.subject_id || null,
      subject_name: payload.subject_name || window.__zyxContext.subject_name || null,
      book_id: payload.book_id || window.__zyxContext.book_id || null,
      book_name: payload.book_name || window.__zyxContext.book_name || null,
      unit_id: payload.unit_id || window.__zyxContext.unit_id || null,
      unit_name: payload.unit_name || window.__zyxContext.unit_name || null,
      task_id: window.__zyxContext.task_id || null,
      occurred_at: new Date().toISOString()
    };
    decorateEvent(body);

    // Write to WAL first, then attempt immediate delivery
    if (window.__zyxQueue) await window.__zyxQueue.put(body);
    if (window.__trackerIPC && window.__trackerIPC.send) {
      window.__trackerIPC.send('ingest-explain', body);
    }
    try {
      const res = await fetch(EXPLAIN_API, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        keepalive: true
      });
      if (res.ok && window.__zyxQueue) await window.__zyxQueue.remove(body.event_id);
    } catch (e) { }
  }

  // ── Show float button when a question is present in DOM ──────────────────
  // Read the rendered frontend as a second source of truth. API payloads do
  // not always carry the selected tab/subject, while the page usually exposes
  // them through active navigation labels or data attributes.
  const PAGE_SUBJECT_NAMES = {
    '010': 'Chinese', '020': 'Mathematics', '030': 'English', '040': 'Science',
    '050': 'Physics', '060': 'Chemistry', '070': 'Biology', '080': 'Geography',
    '090': 'Politics', '100': 'History'
  };
  let pageContextTimer = null;
  let lastPageContextSignature = null;

  function pageText(value, max = 180) {
    return String(value == null ? '' : value).replace(/<[^>]*>/g, ' ')
      .replace(/\s+/g, ' ').trim().slice(0, max);
  }

  function pageModule(value) {
    const text = pageText(value, 240).toLowerCase();
    if (/(?:sqtraining|summer[_-]?training|summer|\u6691\u671f)/i.test(text)) return 'summer_training';
    if (/(?:qjtraining|strong[_-]?foundation|intensive|qiangji|\u5f3a\u57fa|\u4e13\u9879)/i.test(text)) return 'training';
    if (/(?:zntraining|intelligent[_-]?training|\u667a\u80fd\u8bad\u7ec3)/i.test(text)) return 'intelligent_training';
    if (/(?:sync[_-]?training|tongbu|\u540c\u6b65)/i.test(text)) return 'sync_training';
    if (/(?:wrongbook|wrong[_-]?book|\u9519\u9898\u672c)/i.test(text)) return 'wrong_book';
    return null;
  }

  function pageSubject(value) {
    const text = pageText(value, 180);
    const code = text.match(/(?:^|[^0-9])(0[1-9][0-9])(?:[^0-9]|$)/);
    if (code && PAGE_SUBJECT_NAMES[code[1]]) return { id: code[1], name: PAGE_SUBJECT_NAMES[code[1]] };
    const lower = text.toLowerCase();
    const aliases = [
      ['\u8bed\u6587', '010', 'Chinese'], ['chinese', '010', 'Chinese'],
      ['\u6570\u5b66', '020', 'Mathematics'], ['mathematics', '020', 'Mathematics'], ['math', '020', 'Mathematics'],
      ['\u82f1\u8bed', '030', 'English'], ['english', '030', 'English'],
      ['\u79d1\u5b66', '040', 'Science'], ['science', '040', 'Science'],
      ['\u7269\u7406', '050', 'Physics'], ['physics', '050', 'Physics'],
      ['\u5316\u5b66', '060', 'Chemistry'], ['chemistry', '060', 'Chemistry'],
      ['\u751f\u7269', '070', 'Biology'], ['biology', '070', 'Biology'],
      ['\u5730\u7406', '080', 'Geography'], ['geography', '080', 'Geography'],
      ['\u653f\u6cbb', '090', 'Politics'], ['politics', '090', 'Politics'],
      ['\u5386\u53f2', '100', 'History'], ['history', '100', 'History']
    ];
    const found = aliases.find(([alias]) => lower.includes(alias.toLowerCase()));
    return found ? { id: found[1], name: found[2] } : null;
  }

  function readPageContext() {
    const url = String(window.location.href || '');
    const title = pageText(document.title, 160);
    const activeNodes = Array.from(document.querySelectorAll(
      '[aria-selected="true"], [aria-current="page"], [data-active="true"], .tab.active, .nav-item.active, .menu-item.active, .selected'
    )).slice(0, 30);
    const attrNodes = [document.documentElement, document.body, ...activeNodes].filter(Boolean);
    const moduleAttrs = [];
    const subjectAttrs = [];
    attrNodes.forEach(node => {
      ['data-module', 'data-module-name', 'data-training-module', 'data-training-type'].forEach(attr => {
        const value = node.getAttribute && node.getAttribute(attr);
        if (value) moduleAttrs.push(value);
      });
      ['data-subject-id', 'data-subject', 'data-subject-name', 'data-course-id', 'data-course-name'].forEach(attr => {
        const value = node.getAttribute && node.getAttribute(attr);
        if (value) subjectAttrs.push(value);
      });
    });
    const activeText = activeNodes.map(node => pageText(node.innerText || node.textContent, 140)).filter(Boolean);
    const headings = Array.from(document.querySelectorAll('h1, h2, h3, [role="heading"]'))
      .slice(0, 8).map(node => pageText(node.innerText || node.textContent, 140)).filter(Boolean);

    let module = pageModule(url);
    let moduleSource = module ? 'url' : null;
    if (!module) {
      for (const value of moduleAttrs) {
        module = pageModule(value);
        if (module) { moduleSource = 'dom_attribute'; break; }
      }
    }
    if (!module) {
      for (const value of activeText) {
        module = pageModule(value);
        if (module) { moduleSource = 'active_tab'; break; }
      }
    }
    if (!module) {
      for (const value of [...headings, title]) {
        module = pageModule(value);
        if (module) { moduleSource = 'page_heading'; break; }
      }
    }

    let subject = null;
    let subjectSource = null;
    const subjectCode = url.match(/(?:subject(?:Id|_id)?|sub(?:ject)?[_-]?id)[=\/_-]?(0[1-9][0-9])(?:[^0-9]|$)/i) || url.match(/\/(0[1-9][0-9])(?:\/|$)/);
    if (subjectCode && PAGE_SUBJECT_NAMES[subjectCode[1] || subjectCode[2]]) {
      const id = subjectCode[1] || subjectCode[2];
      subject = { id, name: PAGE_SUBJECT_NAMES[id] };
      subjectSource = 'url';
    }
    for (const value of subjectAttrs) {
      const candidate = pageSubject(value);
      if (candidate) { subject = candidate; subjectSource = 'dom_attribute'; break; }
    }
    if (!subject) {
      for (const value of activeText) {
        const candidate = pageSubject(value);
        if (candidate) { subject = candidate; subjectSource = 'active_tab'; break; }
      }
    }
    if (!subject) {
      for (const value of [...headings, title]) {
        const candidate = pageSubject(value);
        if (candidate) { subject = candidate; subjectSource = 'page_heading'; break; }
      }
    }
    return {
      module,
      moduleSource,
      subject_id: subject && subject.id,
      subject_name: subject && subject.name,
      subjectSource,
      page_title: title,
      page_heading: headings[0] || activeText[0] || null,
      page_url: url
    };
  }

  // ── Subject Enter / Exit session tracking (开始学习 / 退出学习) ───────────
  let activeSubjectSession = null;

  function emitSubjectExit(reason) {
    if (!activeSubjectSession) return;
    const user = getUser();
    const exitedAt = new Date().toISOString();
    const durationMs = Math.max(0, Date.now() - activeSubjectSession.started_ms);
    const ev = {
      event_id: createEventId(),
      event_type: 'subject_exit',
      user_id: (user && user.account) || activeSubjectSession.user_id || null,
      user_name: (user && user.userName) || activeSubjectSession.user_name || null,
      occurred_at: exitedAt,
      module: activeSubjectSession.module,
      mode: activeSubjectSession.mode,
      subject_id: activeSubjectSession.subject_id,
      subject_name: activeSubjectSession.subject_name,
      entered_at: activeSubjectSession.entered_at,
      exited_at: exitedAt,
      session_duration_ms: durationMs,
      exit_reason: reason || 'navigation',
      payload: {
        entered_at: activeSubjectSession.entered_at,
        exited_at: exitedAt,
        session_duration_ms: durationMs,
        exit_reason: reason || 'navigation',
        subject_id: activeSubjectSession.subject_id,
        subject_name: activeSubjectSession.subject_name,
        module: activeSubjectSession.module
      }
    };
    activeSubjectSession = null;
    if (reason === 'unload' && ev.user_id) {
      try {
        if (window.__trackerIPC && window.__trackerIPC.send) {
          window.__trackerIPC.send('ingest-event', ev);
        }
        navigator.sendBeacon(API, new Blob([JSON.stringify({ events: [ev] })], { type: 'application/json' }));
      } catch (e) {}
    } else {
      send(ev);
    }
  }

  function syncSubjectSession(page) {
    const user = getUser();
    if (!user || !user.account) return;
    if (window.__trackerIPC && window.__trackerIPC.send) {
      window.__trackerIPC.send('active-user-changed', { user_id: user.account, user_name: user.userName || null });
    }
    const isHome = /\/(?:member\/student\/index|home|login)/i.test(page.page_url || '') && !page.subject_id;
    if (isHome) {
      if (activeSubjectSession) emitSubjectExit('return_home');
      return;
    }
    if (!page.subject_id && !page.module) return;
    const key = `${page.module || ''}|${page.subject_id || ''}`;
    if (activeSubjectSession && activeSubjectSession.key === key) return;
    if (activeSubjectSession) emitSubjectExit('switch_subject');
    const enteredAt = new Date().toISOString();
    activeSubjectSession = {
      key,
      user_id: user.account,
      user_name: user.userName || null,
      module: page.module || null,
      mode: (window.__zyxContext && window.__zyxContext.mode) || 'autonomous',
      subject_id: page.subject_id || null,
      subject_name: page.subject_name || null,
      entered_at: enteredAt,
      started_ms: Date.now()
    };
    send({
      event_id: createEventId(),
      event_type: 'subject_enter',
      user_id: user.account,
      user_name: user.userName || null,
      occurred_at: enteredAt,
      module: activeSubjectSession.module,
      mode: activeSubjectSession.mode,
      subject_id: activeSubjectSession.subject_id,
      subject_name: activeSubjectSession.subject_name,
      entered_at: enteredAt,
      payload: {
        entered_at: enteredAt,
        subject_id: activeSubjectSession.subject_id,
        subject_name: activeSubjectSession.subject_name,
        module: activeSubjectSession.module
      }
    });
  }

  window.addEventListener('beforeunload', () => emitSubjectExit('unload'));
  window.addEventListener('pagehide', () => emitSubjectExit('unload'));

  function capturePageContext() {
    const page = readPageContext();
    const ctx = window.__zyxContext;
    if (page.module) ctx.module = page.module;
    if (page.subject_id) ctx.subject_id = page.subject_id;
    if (page.subject_name) ctx.subject_name = page.subject_name;
    syncSubjectSession(page);
    const signature = [page.page_url, page.module, page.subject_id, page.page_title, page.page_heading].join('|');
    if (!page.module && !page.subject_id && !page.page_heading) return;
    if (signature === lastPageContextSignature) return;
    lastPageContextSignature = signature;
    send({
      event_id: createEventId(),
      event_type: 'page_context',
      occurred_at: new Date().toISOString(),
      module: page.module || null,
      mode: ctx.mode || 'autonomous',
      subject_id: page.subject_id || null,
      subject_name: page.subject_name || null,
      page_url: page.page_url,
      page_title: page.page_title || null,
      page_heading: page.page_heading || null,
      context_source: { module: page.moduleSource, subject: page.subjectSource }
    });
  }

  function schedulePageContextCapture() {
    if (pageContextTimer) clearTimeout(pageContextTimer);
    pageContextTimer = setTimeout(() => {
      pageContextTimer = null;
      capturePageContext();
    }, 250);
  }

  schedulePageContextCapture();
  window.addEventListener('hashchange', schedulePageContextCapture);
  window.addEventListener('popstate', schedulePageContextCapture);

  let lastDomQuestionCount = 0;
  const mo = new MutationObserver(() => {
    schedulePageContextCapture();
    scanVideoElements();
    const qNodes = document.querySelectorAll('[data-question-team-id], [data-question-id], [data-questionid], [data-qid], .question-item, .quest-item, .exercise-item, .exam-question');
    const q = qNodes[0] || document.querySelector('.question-content, [class*="question"]');
    if (q) {
      floatBtn.style.display = 'flex';
      rememberVisibleQuestion(q);
      // Detect question count from DOM or pager numbers if API question_set_loaded hasn't arrived yet
      if ((!window.__zyxContext.questions || !window.__zyxContext.questions.length) && window.__trackerIPC && window.__trackerIPC.send) {
        const pagerNums = Array.from(document.querySelectorAll('.answer-card li, .question-num, .quest-num, .num-item'))
          .filter(el => /^\d{1,2}$/.test((el.innerText || '').trim()));
        const detectedCount = Math.max(qNodes.length, pagerNums.length, 1);
        if (detectedCount !== lastDomQuestionCount) {
          lastDomQuestionCount = detectedCount;
          const items = [];
          for (let i = 1; i <= detectedCount; i++) {
            items.push({ number: i, question_id: `q-${i}`, is_correct: null });
          }
          window.__trackerIPC.send('panel-questions-updated', {
            challenge_id: window.__zyxContext.challenge_id || null,
            module: window.__zyxContext.module || null,
            mode: window.__zyxContext.mode || 'autonomous',
            subject_id: window.__zyxContext.subject_id || null,
            subject_name: window.__zyxContext.subject_name || null,
            questions: items
          });
        }
      }
    }
  });
  mo.observe(document.documentElement, { childList: true, subtree: true });

  // Native HTML5 players are often rendered by a child component with no
  // stable API endpoint. Track their lifecycle directly and attach the
  // current source, position, duration, and watched time to the same event
  // stream as network-derived video activity.
  function trackVideoElement(video) {
    if (!video || video.__zyxVideoTracked) return;
    video.__zyxVideoTracked = true;
    let watchedMs = 0;
    let lastTickAt = null;

    function accumulateWatchTime() {
      if (lastTickAt != null) {
        watchedMs += Math.max(0, Date.now() - lastTickAt);
        lastTickAt = null;
      }
    }

    function emitVideoEvent(eventType) {
      const duration = Number.isFinite(video.duration) ? video.duration : null;
      const position = Number.isFinite(video.currentTime) ? video.currentTime : 0;
      const titleText = video.getAttribute('title') || video.getAttribute('aria-label') || (document.title || '');
      const nearbyText = cleanQuestionText((video.closest && video.closest('.modal, .dialog, .video-wrap, .player, section, div') || {}).innerText || '').slice(0, 120);
      const hintCheck = `${titleText} ${nearbyText} ${window.location.href}`.toLowerCase();
      let videoCategory = 'classroom_video';
      if (/解题思路|thinking|hint/i.test(hintCheck)) videoCategory = 'solution_thinking';
      else if (/习题讲解|exercise|讲题/i.test(hintCheck)) videoCategory = 'exercise_explanation';
      else if (/解析辅导|parsing|辅导/i.test(hintCheck)) videoCategory = 'parsing_tutoring';

      if (videoCategory === 'solution_thinking') {
        window.__zyxPracticeHints = window.__zyxPracticeHints || { count: 0, total_ms: 0, completed: null };
        if (eventType === 'video_play') window.__zyxPracticeHints.count += 1;
        if (eventType === 'video_pause' || eventType === 'video_complete') {
          window.__zyxPracticeHints.total_ms = Math.max(window.__zyxPracticeHints.total_ms, watchedMs);
          if (eventType === 'video_complete') window.__zyxPracticeHints.completed = true;
          else if (window.__zyxPracticeHints.completed !== true) window.__zyxPracticeHints.completed = false;
        }
      }

      send({
        event_id: createEventId(),
        event_type: eventType,
        occurred_at: new Date().toISOString(),
        video_src: video.currentSrc || video.src || null,
        video_title: video.getAttribute('title') || video.getAttribute('aria-label') || null,
        video_category: videoCategory,
        duration_s: duration,
        play_position_s: position,
        watched_duration_ms: watchedMs,
        is_completed: eventType === 'video_complete',
        module: window.__zyxContext.module || null,
        mode: window.__zyxContext.mode || 'autonomous',
        subject_id: window.__zyxContext.subject_id || null,
        subject_name: window.__zyxContext.subject_name || null,
        book_name: window.__zyxContext.book_name || null,
        unit_name: window.__zyxContext.unit_name || null,
        challenge_id: window.__zyxContext.challenge_id || null,
        payload: {
          source: 'native_video_event',
          video_category: videoCategory,
          video_src: video.currentSrc || video.src || null,
          current_time_s: position,
          duration_s: duration,
          watched_duration_ms: watchedMs
        }
      });
    }

    video.addEventListener('play', () => {
      lastTickAt = Date.now();
      emitVideoEvent('video_play');
    });
    video.addEventListener('timeupdate', () => {
      if (lastTickAt != null) {
        watchedMs += Math.max(0, Date.now() - lastTickAt);
        lastTickAt = Date.now();
      }
    });
    video.addEventListener('pause', () => {
      accumulateWatchTime();
      emitVideoEvent('video_pause');
    });
    video.addEventListener('ended', () => {
      accumulateWatchTime();
      emitVideoEvent('video_complete');
    });

    // A source can be attached after the element is created. Re-scan when it
    // becomes playable so later events contain the final media metadata.
    video.addEventListener('loadedmetadata', () => {
      if (video.currentSrc || video.src) schedulePageContextCapture();
    });
  }

  function scanVideoElements() {
    document.querySelectorAll('video').forEach(trackVideoElement);
  }

  scanVideoElements();

  // Framework players often replace their video node during route changes.
  // Keep discovery alive without adding duplicate listeners to known nodes.
  const videoScanTimer = setInterval(scanVideoElements, 1000);
  window.addEventListener('beforeunload', () => clearInterval(videoScanTimer), { once: true });

  // ── Intelligent DOM Click Capture ──────────────────────────────────────────
  function initClickCapture() {
    document.addEventListener('click', (event) => {
      try {
        const target = event.target;
        if (!target || target === floatBtn || (floatBtn && floatBtn.contains(target))) return;

        // Find nearest clickable container (button, a, option, card, input)
        const clickable = target.closest(
          'button, a, input, select, textarea, [role="button"], ' +
          '.option, .opt-item, .answer-item, .quest-item, .question-item, ' +
          '.video-btn, .explain-btn, .submit-btn, [data-action], [data-id], [data-qid]'
        ) || target;

        const text = (clickable.innerText || clickable.value || target.innerText || '').trim().slice(0, 100);
        const tagName = (clickable.tagName || '').toLowerCase();
        const className = String(clickable.className || '');
        const id = clickable.id || '';
        const targetLabel = (clickable.getAttribute && (
          clickable.getAttribute('aria-label') || clickable.getAttribute('title') ||
          clickable.getAttribute('alt') || clickable.getAttribute('name') ||
          clickable.getAttribute('data-action') || clickable.getAttribute('data-testid') ||
          clickable.getAttribute('data-qid') || clickable.getAttribute('data-question-id')
        )) || '';
        const clickedContextText = [text, targetLabel, className, id].filter(Boolean).join(' ');
        const clickedModule = pageModule(clickedContextText);
        const clickedSubject = pageSubject(clickedContextText);
        const pageContext = window.__zyxContext;
        // A module/subject tab tells us the next context before the SPA route
        // finishes navigating. Do not let the previous page (for example
        // Politics) leak into that click event.
        if (clickedModule) {
          pageContext.module = clickedModule;
          pageContext.subject_id = clickedSubject ? clickedSubject.id : null;
          pageContext.subject_name = clickedSubject ? clickedSubject.name : null;
        } else if (clickedSubject) {
          pageContext.subject_id = clickedSubject.id;
          pageContext.subject_name = clickedSubject.name;
        }

        // Only capture meaningful interactive clicks
        const isInteractive = tagName === 'button' || tagName === 'a' || tagName === 'input' ||
          clickable.getAttribute('role') === 'button' ||
          /option|answer|quest|choice|btn|video|submit|explain|click|item/i.test(className) ||
          clickable.hasAttribute('onclick') ||
          clickable.hasAttribute('data-action') ||
          clickable.hasAttribute('data-qid');

        if (!isInteractive && !text) return;

        // Categorize click intent
        let clickCategory = 'general_click';
        const lowerText = text.toLowerCase();
        const combined = (lowerText + ' ' + className.toLowerCase() + ' ' + id.toLowerCase());
        const aiHelp = isAiHelpAction(combined);

        if (aiHelp) {
          clickCategory = 'ai_help_requested';
        } else if (
          combined.match(/(submit|交卷|提交|完成交卷|确认提交)/i) ||
          (tagName === 'button' && /提交|交卷/i.test(text))
        ) {
          clickCategory = 'submit_clicked';
        } else if (
          combined.match(/(video|play|微课|播放|看视频|视频讲解|视频解析)/i) ||
          clickable.closest('video, .video-player, [data-video]')
        ) {
          clickCategory = 'media_clicked';
        } else if (
          combined.match(/(explain|parse|解析|答案|答疑|详解|错题解析|思路)/i)
        ) {
          clickCategory = 'explanation_clicked';
        } else if (
          combined.match(/(option|choice|answer|radio|checkbox)/i) ||
          /^[A-H][\.\、\s]/.test(text) ||
          clickable.closest('.option, .opt-item, .answer-item, .answers')
        ) {
          clickCategory = 'option_selected';
        } else if (
          combined.match(/(question|quest|item-num|number|que-index|qid)/i) ||
          (/^\d{1,3}$/.test(text) && clickable.closest('.sheet, .card, .numbers, .pagination, .question-list'))
        ) {
          clickCategory = 'question_switched';
        } else if (
          tagName === 'a' || combined.match(/(nav|menu|tab|back|return|home|unit|chapter)/i)
        ) {
          clickCategory = 'navigation_clicked';
        }

        const question = resolveQuestionForElement(clickable);
        const question_id = questionId(question);
        const question_content = cleanQuestionText(question.content_html || question.content || '') || null;
        const displayText = (text || targetLabel || question_content || question_id || tagName || 'interactive element')
          .replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 100);

        const user = getUser();
        if (!user || !user.account) return;
        const clickDetails = {
          click_category: clickCategory,
          target_tag: tagName,
          target_text: displayText,
          target_label: targetLabel || null,
          target_class: className.slice(0, 100),
          target_id: id,
          question_id,
          question_content,
          context_source: clickedModule || clickedSubject ? 'click_label' : 'page_context',
          x: event.clientX,
          y: event.clientY,
          page_url: window.location.href,
          window_size: `${window.innerWidth}x${window.innerHeight}`
        };
        const clickEvent = {
          event_id: createEventId(),
          event_type: 'student_click',
          user_id: user.account || user.userId || null,
          user_name: user.userName || null,
          occurred_at: new Date().toISOString(),
          module: window.__zyxContext.module || null,
          mode: window.__zyxContext.mode || 'autonomous',
          subject_id: window.__zyxContext.subject_id || null,
          subject_name: window.__zyxContext.subject_name || null,
          challenge_id: window.__zyxContext.challenge_id || null,
          ...clickDetails,
          payload: clickDetails
        };

        send(clickEvent);

        const startedAt = window.__zyxContext.current_question_started_at;
        const time_on_question_ms = startedAt ? Math.max(0, Date.now() - startedAt) : null;

        // Some page versions only update the answer in the DOM and make no
        // answer API request. Emit a normalized answer event from the click so
        // single-question answering is still captured.
        if (clickCategory === 'option_selected') {
          const user_answer = selectedAnswers(clickable);
          if (!user_answer.length) {
            const clickedAnswer = answerValueFromElement(clickable);
            if (clickedAnswer) user_answer.push(clickedAnswer);
          }
          const correct_answer = correctAnswers(question);
          const is_correct = answerCorrectness(question, user_answer);
          const context = window.__zyxContext;
          send({
            event_id: createEventId(),
            event_type: 'question_answered',
            user_id: user.account,
            user_name: user.userName || null,
            occurred_at: new Date().toISOString(),
            module: window.__zyxContext.module || null,
            mode: window.__zyxContext.mode || 'autonomous',
            subject_id: context.subject_id || null,
            subject_name: context.subject_name || null,
            book_id: context.book_id || null,
            book_name: context.book_name || null,
            unit_id: context.unit_id || null,
            task_id: context.task_id || null,
            challenge_id: context.challenge_id || null,
            question_id,
            question_content,
            answers: question.answers || [],
            user_answer,
            correct_answer,
            is_correct,
            time_on_question_ms,
            answer_source: 'dom_answer_selection',
            payload: {
              source: 'dom_answer_selection',
              answer_source: 'dom_answer_selection',
              question_id,
              question_content,
              user_answer,
              correct_answer,
              is_correct,
              book_id: context.book_id || null,
              unit_id: context.unit_id || null,
              task_id: context.task_id || null,
              subject_id: context.subject_id || null,
              subject_name: context.subject_name || null
            }
          });
        }

        // HTML5/video-player variants may not call a recognizable video API.
        // Treat the media click as a playback start fallback.
        if (clickCategory === 'media_clicked') {
          send({
            event_id: createEventId(),
            event_type: 'video_play',
            user_id: user.account,
            user_name: user.userName || null,
            occurred_at: new Date().toISOString(),
            module: window.__zyxContext.module || null,
            mode: window.__zyxContext.mode || 'autonomous',
            subject_id: window.__zyxContext.subject_id || null,
            subject_name: window.__zyxContext.subject_name || null,
            challenge_id: window.__zyxContext.challenge_id || null,
            video_title: text || null,
            play_position_s: 0,
            payload: { source: 'dom_media_click', target_text: text }
          });
        }

        // Capture video / parsing learning feedback clicks (看懂了 / 没看懂 / 听懂了 / 没听懂)
        if (/^(?:看懂了|没看懂|听懂了|没听懂|已看懂|未看懂)$/i.test(text.trim())) {
          send({
            event_id: createEventId(),
            event_type: 'explanation_viewed',
            user_id: user.account,
            user_name: user.userName || null,
            occurred_at: new Date().toISOString(),
            module: window.__zyxContext.module || null,
            mode: window.__zyxContext.mode || 'autonomous',
            subject_id: window.__zyxContext.subject_id || null,
            subject_name: window.__zyxContext.subject_name || null,
            book_name: window.__zyxContext.book_name || null,
            unit_name: window.__zyxContext.unit_name || null,
            question_id,
            video_category: 'parsing_tutoring',
            feedback: text.trim(),
            payload: { source: 'dom_video_feedback', feedback: text.trim(), question_id }
          });
        }

        if (aiHelp || clickCategory === 'explanation_clicked') {
          const helpAnswers = selectedAnswers(clickable);
          sendExplain({
            source: 'ai_help',
            question,
            question_id,
            user_answer: helpAnswers,
            correct_answer: correctAnswers(question),
            is_correct: answerCorrectness(question, helpAnswers),
            time_on_question_ms
          });
        }
      } catch (err) {
        // Safe fail — never block student interactions
      }
    }, true);
  }

  initClickCapture();

})();
