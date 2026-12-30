/**
 * ZhiYouXue Telemetry Console — Client Controller v2
 * Handcrafted vanilla JS, zero external runtime dependencies.
 */

(function () {
  'use strict';

  let activeTab = 'tab-overview';
  let pollIntervalMs = 2000;
  let pollTimer = null;
  let currentEvents = [];
  let currentExplains = [];
  let currentStudents = [];
  let currentConfig = null;
  let selectedEventType = 'all';
  let selectedCategory = 'all';
  let searchQuery = '';

  const PRETTY_NAMES = {
    intelligent_training: '智能测评训练', summer_training: '暑期衔接专练',
    training: '专项培优强基', sync_training: '同步课时训练',
    task: '教师发布作业', wrong_book: '错题本精炼', english_memory: '英语天天记',
    content: '试题内容类', behavior: '学生行为类',
    assessment_graded: '测验打分完成', assessment_submitted: '测验交卷提交',
    question_set_loaded: '试卷题集加载', scoreboard_loaded: '成绩进度加载', question_viewed: '单题阅读呈现',
    unit_tree_loaded: '知识单元树加载', product_list_loaded: '学科产品目录',
    wrong_book_sync: '错题本快照同步', task_list_sync: '任务作业清单',
    explanation_viewed: '名师解析查看', video_play: '微课视频播放',
    video_pause: '微课视频暂停', video_complete: '微课完播记录',
    log_saved: '系统埋点日志', explain_requested: '学生求助答疑',
    consult_feedback: '答疑学习反馈', subject_enter: '开始学习', subject_exit: '退出学习',
    autonomous: '自主自由练习', question_answered: '单题作答记录',
    student_login: '学生账号登录', student_click: '学生交互点击', page_context: '前端页面上下文'
  };

  function maskAccount(acc) {
    const s = String(acc || '').trim();
    if (!s) return 'N/A';
    if (s.length >= 7) return s.slice(0, 3) + '****' + s.slice(-4);
    return s;
  }

  function fmtHms(ms) {
    const totalSec = Math.max(0, Math.floor((Number(ms) || 0) / 1000));
    const h = String(Math.floor(totalSec / 3600)).padStart(2, '0');
    const m = String(Math.floor((totalSec % 3600) / 60)).padStart(2, '0');
    const s = String(totalSec % 60).padStart(2, '0');
    return h + ':' + m + ':' + s;
  }

  function fmtExcelTime(iso) {
    if (!iso) return '--';
    const d = new Date(iso);
    if (isNaN(d.getTime())) return '--';
    return `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()}/${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`;
  }

  const MODE_CN = {
    intelligent_training: '智能训练',
    summer_training: '暑期训练',
    training: '强基训练',
    sync_training: '自主训练',
    wrong_book: '错题辅导',
    english_memory: '英语记忆'
  };

  const VIDEO_CAT_CN = {
    classroom_video: '观看课堂视频',
    solution_thinking: '观看解题思路',
    exercise_explanation: '观看习题讲解',
    parsing_tutoring: '观看解析辅导'
  };

  const EVENT_BADGE_CLASS = {
    assessment_graded: 'badge-green', question_set_loaded: 'badge-purple', scoreboard_loaded: 'badge-purple',
    explain_requested: 'badge-rose', video_play: 'badge-blue',
    video_complete: 'badge-blue', wrong_book_sync: 'badge-amber',
    product_list_loaded: 'badge-blue', question_answered: 'badge-blue',
    student_login: 'badge-green', student_click: 'badge-purple', page_context: 'badge-purple'
  };

  const ETC_COLOURS = ['#6366f1','#34d399','#f59e0b','#fb7185','#60a5fa','#a78bfa','#38bdf8','#f97316'];

  const SUBJECT_DISPLAY_NAMES = {
    '010': 'Chinese', '020': 'Mathematics', '030': 'English', '040': 'Science',
    '050': 'Physics', '060': 'Chemistry', '070': 'Biology', '080': 'Geography',
    '090': 'Politics', '100': 'History'
  };
  const SUBJECT_ALIASES = {
    chinese: 'Chinese', math: 'Mathematics', mathematics: 'Mathematics',
    english: 'English', science: 'Science', physics: 'Physics', chemistry: 'Chemistry',
    biology: 'Biology', geography: 'Geography', politics: 'Politics', history: 'History'
  };
  const SUBJECT_CHINESE_ALIASES = {
    '\u8bed\u6587': 'Chinese', '\u6570\u5b66': 'Mathematics', '\u82f1\u8bed': 'English',
    '\u79d1\u5b66': 'Science', '\u7269\u7406': 'Physics', '\u5316\u5b66': 'Chemistry',
    '\u751f\u7269': 'Biology', '\u5730\u7406': 'Geography', '\u653f\u6cbb': 'Politics',
    '\u5386\u53f2': 'History'
  };
  const MODULE_SUBJECT_PREFIX = {
    intelligent_training: 'Intelligent',
    summer_training: 'Summer',
    training: 'Strong Foundation',
    sync_training: 'Synchronous',
    wrong_book: 'Wrong Book'
  };

  function moduleFromText(value) {
    const text = String(value == null ? '' : value).toLowerCase();
    if (/(?:sqtraining|summer[_-]?training|summer|\u6691\u671f)/i.test(text)) return 'summer_training';
    if (/(?:qjtraining|strong[_-]?foundation|intensive|qiangji|\u5f3a\u57fa|\u4e13\u9879)/i.test(text)) return 'training';
    if (/(?:zntraining|intelligent[_-]?training|\u667a\u80fd\u8bad\u7ec3)/i.test(text)) return 'intelligent_training';
    if (/(?:sync[_-]?training|tongbu|\u540c\u6b65)/i.test(text)) return 'sync_training';
    if (/(?:wrongbook|wrong[_-]?book|\u9519\u9898\u672c)/i.test(text)) return 'wrong_book';
    return null;
  }

  function subjectFromText(value) {
    const text = String(value == null ? '' : value).trim();
    const code = text.match(/(?:^|[^0-9])(0[1-9][0-9])(?:[^0-9]|$)/);
    if (code && SUBJECT_DISPLAY_NAMES[code[1]]) return { id: code[1], name: SUBJECT_DISPLAY_NAMES[code[1]] };
    const lower = text.toLowerCase();
    const aliases = Object.keys(SUBJECT_ALIASES);
    const alias = aliases.find(key => lower.includes(key));
    if (alias) return { id: Object.keys(SUBJECT_DISPLAY_NAMES).find(id => SUBJECT_DISPLAY_NAMES[id].toLowerCase() === SUBJECT_ALIASES[alias].toLowerCase()) || null, name: SUBJECT_ALIASES[alias] };
    const chinese = Object.keys(SUBJECT_CHINESE_ALIASES).find(key => text.includes(key));
    if (chinese) return { id: Object.keys(SUBJECT_DISPLAY_NAMES).find(id => SUBJECT_DISPLAY_NAMES[id] === SUBJECT_CHINESE_ALIASES[chinese]) || null, name: SUBJECT_CHINESE_ALIASES[chinese] };
    return null;
  }

  function subjectModuleDisplay(ev, payload, active) {
    const p = payload || {};
    const context = active || {};
    const clickText = ev.event_type === 'student_click'
      ? [p.target_text, p.target_label, p.question_content].filter(Boolean).join(' ')
      : '';
    const clickedModule = moduleFromText(clickText);
    const clickedSubject = subjectFromText(clickText);
    const module = ev.module || p.module || context.module || clickedModule || null;
    // A stored click row may still contain the previous page's subject at the
    // event root. Prefer the label that was actually clicked, and clear the
    // stale subject when a module tab itself was clicked.
    const raw = (ev.event_type === 'student_click' && clickedModule)
      ? ((clickedSubject && clickedSubject.name) || null)
      : (p.subject_name || ev.subject_name || p.subjectName ||
        context.subject || ev.subject_id || p.subject_id || (clickedSubject && clickedSubject.name) || null);
    const rawText = raw == null ? '' : String(raw).trim();
    const normalizedRaw = rawText
      .replace(/^(?:智能|同步训练|暑期|暑假|强基训练|专项训练)\s*/u, '')
      .replace(/^(?:intelligent|summer|strong\s+foundation|sync(?:hronous)?)(?:\s+training)?\s+/i, '');
    const codeName = SUBJECT_DISPLAY_NAMES[rawText] || SUBJECT_DISPLAY_NAMES[normalizedRaw];
    const unknown = !rawText || rawText === '-' || (/^\d+$/.test(rawText) && !codeName) ||
      /^(?:undetermined|unknown|未定|暂无|none|null)$/i.test(rawText);
    let subject = unknown ? null : (codeName || SUBJECT_ALIASES[normalizedRaw.toLowerCase()] || SUBJECT_CHINESE_ALIASES[normalizedRaw] || rawText);
    const prefix = MODULE_SUBJECT_PREFIX[module] || null;
    if (subject && prefix && !subject.toLowerCase().startsWith(prefix.toLowerCase() + ' ')) {
      // The site labels the summer mathematics track as “Summer Math”; keep
      // the other tracks' full “Mathematics” wording.
      const subjectWord = module === 'summer_training' && subject === 'Mathematics' ? 'Math' : subject;
      subject = prefix + ' ' + subjectWord;
    }
    return {
      subject: subject || 'Undetermined discipline',
      module: module || 'Undetermined module'
    };
  }

  document.addEventListener('DOMContentLoaded', () => {
    initNavigation();
    initFilters();
    initDrawer();
    initPollingControl();
    initConfigEvents();
    initImportModal();
    initSyncModal();
    initWeaknessFilter();
    initProgressControls();
    initNotificationControls();
    initExtraModals();

    // ── Instant Cache Display (Zero delay, renders immediately at frame 0) ──
    try {
      const cachedStats = JSON.parse(localStorage.getItem('zyx_stats_cache') || 'null');
      if (cachedStats) renderStats(cachedStats);
      const cachedEvents = JSON.parse(localStorage.getItem('zyx_events_cache') || 'null');
      if (cachedEvents && cachedEvents.length) {
        currentEvents = cachedEvents;
        renderEventsTable(cachedEvents);
      }
      const cachedStudents = JSON.parse(localStorage.getItem('zyx_students_cache') || 'null');
      if (cachedStudents && cachedStudents.length) {
        currentStudents = cachedStudents;
        renderStudentCards(cachedStudents);
      }
      const cachedExplains = JSON.parse(localStorage.getItem('zyx_explains_cache') || 'null');
      if (cachedExplains && cachedExplains.length) {
        currentExplains = cachedExplains;
        renderExplainsTable(cachedExplains);
      }
    } catch(e) {}

    if (window.location.hash) {
      const t = 'tab-' + window.location.hash.replace('#','');
      const btn = document.querySelector('.nav-tab[data-tab="' + t + '"]');
      if (btn) btn.click();
    }

    // Immediate network fetch to update data without any delay
    refreshAllData();
    startPolling();

    window.addEventListener('focus', () => { pollActiveTab(); });
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') pollActiveTab();
    });
    probeSite();
    setInterval(probeSite, 30000);
  });

  function initNavigation() {
    const tabs = document.querySelectorAll('.nav-tab');
    tabs.forEach(btn => {
      btn.addEventListener('click', () => {
        tabs.forEach(t => t.classList.remove('active'));
        document.querySelectorAll('.tab-panel').forEach(p => p.classList.remove('active'));
        btn.classList.add('active');
        activeTab = btn.dataset.tab;
        const panel = document.getElementById(activeTab);
        if (panel) panel.classList.add('active');
        history.replaceState(null, null, '#' + activeTab.replace('tab-',''));
        if (activeTab !== 'tab-system') stopSystemRefresh();

        // Immediately load and render the selected tab
        if (activeTab === 'tab-overview') { loadStats(); loadEvents(); }
        else if (activeTab === 'tab-settings') loadConfig();
        else if (activeTab === 'tab-weaknesses') loadWeaknesses();
        else if (activeTab === 'tab-explains') loadExplains();
        else if (activeTab === 'tab-students') loadStudents();
        else if (activeTab === 'tab-progress') loadProgressOverview();
        else if (activeTab === 'tab-notifications') loadNotifications();
        else if (activeTab === 'tab-system') startSystemRefresh();
      });
    });
    document.getElementById('btnRefreshAll').addEventListener('click', () => {
      refreshAllData();
      showToast('数据已实时同步更新');
    });
    document.getElementById('btnRefreshStudents') && document.getElementById('btnRefreshStudents').addEventListener('click', loadStudents);
  }

  let systemRefreshTimer = null;
  async function pollActiveTab() {
    if (activeTab === 'tab-overview') {
      await Promise.allSettled([loadStats(), loadEvents()]);
    } else if (activeTab === 'tab-students') {
      await Promise.allSettled([loadStats(), loadStudents()]);
    } else if (activeTab === 'tab-explains') {
      await Promise.allSettled([loadStats(), loadExplains()]);
    } else if (activeTab === 'tab-progress') {
      await loadProgressOverview();
    } else if (activeTab === 'tab-notifications') {
      await loadNotifications();
    } else if (activeTab === 'tab-weaknesses') {
      await loadWeaknesses();
    } else if (activeTab === 'tab-system') {
      await loadSystemStats();
    }
  }

  function startPolling() { stopPolling(); if (pollIntervalMs > 0) pollTimer = setInterval(pollActiveTab, pollIntervalMs); }
  function stopPolling() { if (pollTimer) clearInterval(pollTimer); pollTimer = null; }
  function startSystemRefresh() {
    stopSystemRefresh();
    loadSystemStats();
    systemRefreshTimer = setInterval(loadSystemStats, 10000);
  }
  function stopSystemRefresh() { if (systemRefreshTimer) clearInterval(systemRefreshTimer); systemRefreshTimer = null; }
  function initPollingControl() {
    document.getElementById('pollIntervalSelect').addEventListener('change', e => {
      pollIntervalMs = Number(e.target.value);
      startPolling();
      showToast(pollIntervalMs > 0 ? '轮询间隔: ' + pollIntervalMs/1000 + 's' : '实时轮询已暂停');
    });
  }

  async function refreshAllData() {
    // 1. Immediately fetch and display stats + active tab
    const activePromise = activeTab === 'tab-students' ? loadStudents()
      : activeTab === 'tab-explains' ? loadExplains()
      : activeTab === 'tab-weaknesses' ? loadWeaknesses()
      : activeTab === 'tab-system' ? loadSystemStats()
      : loadEvents();

    try {
      await Promise.allSettled([loadStats(), activePromise]);
    } catch(e) {}

    // 2. Pre-fetch remaining views in background without holding up active view
    if (activeTab !== 'tab-students') loadStudents().catch(() => {});
    if (activeTab !== 'tab-explains') loadExplains().catch(() => {});
  }

  function renderStats(d) {
    if (!d) return;
    setText('kpiTotalEvents', fmtNum(d.total_events));
    setText('kpiStudents', fmtNum(d.students));
    setText('kpiAssessments', fmtNum(d.assessments));
    setText('kpiExplains', fmtNum(d.total_explains));
    setText('studentCountBadge', fmtNum(d.students));
    if (d.avg_accuracy != null) {
      const pct = Math.round(d.avg_accuracy * 100);
      setText('kpiAvgAccuracy', pct + '%');
      const bar = document.getElementById('kpiAccuracyBar');
      const wrap = document.getElementById('kpiAccuracyBarWrap');
      if (bar && wrap) { wrap.style.display='block'; bar.style.width=pct+'%'; }
    } else {
      setText('kpiAvgAccuracy', '--%');
      const w = document.getElementById('kpiAccuracyBarWrap');
      if (w) w.style.display='none';
    }
    setText('eventCountBadge', fmtNum(d.total_events));
    setText('explainCountBadge', fmtNum(d.total_explains));
    const s = d.engine_uptime_s||0;
    const ut = s<60?s+'s':Math.floor(s/60)+'m '+(s%60)+'s';
    setText('uptimeBadge', ut); setText('diagUptime', ut);
    renderEventTypeChart(d.by_type||[], d.total_events);
    renderModeChart(d.by_mode||[], d.total_events);
  }

  async function loadStats() {
    try {
      const res = await fetch('/api/stats');
      if (!res.ok) return;
      const d = await res.json();
      renderStats(d);
      try { localStorage.setItem('zyx_stats_cache', JSON.stringify(d)); } catch(e) {}
    } catch(e) {}
  }

  function renderEventTypeChart(byType, total) {
    const c = document.getElementById('eventTypeChart');
    const lbl = document.getElementById('chartTotalLabel');
    if (!c) return;
    if (lbl) lbl.textContent = fmtNum(total) + ' 条事件';
    if (!byType.length) { c.innerHTML = '<div style="color:var(--text-muted);font-size:12px;padding:8px 0">暂无事件数据</div>'; return; }
    const mx = Math.max(...byType.map(r=>r.count),1);
    c.innerHTML = byType.slice(0,8).map((row,i) => {
      const pct = Math.round(row.count/mx*100);
      const col = ETC_COLOURS[i%ETC_COLOURS.length];
      const lbl = PRETTY_NAMES[row.event_type] || row.event_type;
      return '<div class="etc-row"><div class="etc-label" title="' + escapeHtml(row.event_type) + '">' + escapeHtml(lbl) + '</div>' +
        '<div class="etc-bar-bg"><div class="etc-bar-fill" style="width:' + pct + '%;background:' + col + '"></div></div>' +
        '<div class="etc-count">' + row.count + '</div></div>';
    }).join('');
  }

  function renderModeChart(byMode, total) {
    const c = document.getElementById('modeChart');
    if (!c) return;
    const tot = byMode.reduce((s,r)=>s+r.count,0);
    if (!tot) { c.innerHTML = '<div class="donut-placeholder">暂无数据</div>'; return; }
    const modeColours = { autonomous:'#6366f1', task:'#34d399', unspecified:'#475569' };
    const modeLabels = { autonomous:'自主刷题', task:'作业任务', unspecified:'未指定模式' };
    c.innerHTML = byMode.map(row => {
      const pct = Math.round(row.count/tot*100);
      const col = modeColours[row.mode]||'#475569';
      const lbl = modeLabels[row.mode]||row.mode;
      return '<div class="mode-row"><div class="mode-row-header"><span class="mode-row-label">'+escapeHtml(lbl)+'</span><span class="mode-row-pct">'+row.count+' ('+pct+'%)</span></div>' +
        '<div class="progress-bar-bg"><div class="progress-bar-fill" style="width:'+pct+'%;background:'+col+'"></div></div></div>';
    }).join('');
  }

  async function loadEvents() {
    try {
      let url = '/api/events?limit=80';
      if (selectedCategory && selectedCategory !== 'all') url += '&category=' + encodeURIComponent(selectedCategory);
      else if (selectedEventType !== 'all') url += '&type=' + encodeURIComponent(selectedEventType);
      if (searchQuery.trim()) url += '&search=' + encodeURIComponent(searchQuery.trim());
      const res = await fetch(url);
      if (!res.ok) return;
      currentEvents = await res.json();
      renderEventsTable(currentEvents);
      if (selectedCategory === 'all' && selectedEventType === 'all' && !searchQuery.trim()) {
        try { localStorage.setItem('zyx_events_cache', JSON.stringify(currentEvents)); } catch(e) {}
      }
    } catch(e) {}
  }

  // Older tracker builds stored click details under payload.payload, while
  // newer builds also put the fields at the event root. Merge both shapes so
  // historical Interactive Click rows render correctly after an upgrade.
  function eventPayload(ev) {
    const raw = ev && ev.payload;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
    const nested = raw.payload;
    return nested && typeof nested === 'object' && !Array.isArray(nested)
      ? Object.assign({}, nested, raw)
      : raw;
  }

  function renderTableHeadersForCategory(cat) {
    const thead = document.getElementById('eventsTableHead');
    if (!thead) return;
    if (cat === 'login') {
      thead.innerHTML = '<tr><th>发生时间</th><th>姓名/账号</th><th>登录事件</th><th>事件描述</th><th>科目</th><th>在线时长</th><th style="width:65px">操作</th></tr>';
    } else if (cat === 'training') {
      thead.innerHTML = '<tr><th>发生时间</th><th>账户姓名</th><th>学习模式</th><th>科目</th><th>教材名称</th><th>练习章节</th><th>本次练习时长</th><th>观看解题思路</th><th>正确率</th><th>正确数/题数</th><th>本次评价</th><th>相关知识点</th><th style="width:65px">操作</th></tr>';
    } else if (cat === 'video') {
      thead.innerHTML = '<tr><th>发生时间</th><th>账户姓名</th><th>视频播放</th><th>科目</th><th>教材名称</th><th>练习章节</th><th>相关知识点</th><th>视频观看时长</th><th>学习反馈</th><th style="width:65px">操作</th></tr>';
    } else if (cat === 'help') {
      thead.innerHTML = '<tr><th>发生时间</th><th>账户姓名</th><th>学习模式</th><th>科目</th><th>教材/章节</th><th>答疑题号</th><th>题目</th><th>答疑用时</th><th>学习反馈</th><th style="width:65px">操作</th></tr>';
    } else if (cat === 'info') {
      thead.innerHTML = '<tr><th>发生时间</th><th>账户姓名</th><th>信息分类</th><th>详情摘要</th><th style="width:65px">操作</th></tr>';
    } else {
      thead.innerHTML = '<tr><th style="width:130px">时间</th><th style="width:160px">事件类型</th><th style="width:150px">学生账号 / 姓名</th><th style="width:110px">模式</th><th style="width:130px">学科 / 模块</th><th>摘要 (分数 / 正确率 / 耗时)</th><th style="width:70px;text-align:center">操作</th></tr>';
    }
  }

  function renderEventsTable(events) {
    renderTableHeadersForCategory(selectedCategory);
    const tbody = document.getElementById('eventsTableBody');
    const colCount = selectedCategory === 'training' ? 13 : selectedCategory === 'help' ? 10 : selectedCategory === 'video' ? 10 : selectedCategory === 'login' ? 7 : selectedCategory === 'info' ? 5 : 7;
    if (!events||!events.length) {
      tbody.innerHTML = '<tr><td colspan="'+colCount+'" class="empty-state"><div class="empty-box">' +
        '<svg width="36" height="36" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"><circle cx="12" cy="12" r="10"></circle><polyline points="12 6 12 12 14 14"></polyline></svg>' +
        '<h4>暂无符合条件的遥测事件</h4><p>完成学生端操作后，捕获的数据会自动显示在这里。</p></div></td></tr>';
      return;
    }

    if (selectedCategory === 'login') {
      tbody.innerHTML = events.map((ev, idx) => {
        const p = eventPayload(ev);
        const loginEvt = ev.event_type === 'subject_enter' ? '开始学习' : ev.event_type === 'subject_exit' ? '退出学习' : '登录系统';
        const desc = ev.event_type === 'student_login' ? '登录首页' : (MODE_CN[ev.module] || ev.module || '学习训练');
        const subj = p.subject_name || ev.subject_name || ev.subject_id || '全部可用科目';
        const dur = ev.event_type === 'subject_exit' && p.session_duration_ms != null ? fmtHms(p.session_duration_ms) : (p.cumulative_online_ms != null ? fmtHms(p.cumulative_online_ms) : '—');
        return `<tr>
          <td class="code" style="font-size:11.5px">${fmtExcelTime(ev.occurred_at)}</td>
          <td><b>${escapeHtml(ev.user_name || '学生')}</b> / <span class="code">${maskAccount(ev.user_id)}</span></td>
          <td><span class="badge badge-green">${loginEvt}</span></td>
          <td>${escapeHtml(desc)}</td>
          <td>${escapeHtml(subj)}</td>
          <td class="code">${dur}</td>
          <td><button class="btn btn-xs btn-outline" onclick="window.inspectEvent(${idx})">审查</button></td>
        </tr>`;
      }).join('');
      return;
    }

    if (selectedCategory === 'training') {
      tbody.innerHTML = events.map((ev, idx) => {
        const p = eventPayload(ev);
        const modeLbl = ev.mode === 'task' ? '任务训练' : (MODE_CN[ev.module] || ev.module || '智能训练');
        const subj = p.subject_name || ev.subject_name || ev.subject_id || '-';
        const book = p.book_name || '-';
        const chapter = p.unit_name || p.knowledge || '-';
        const dur = p.use_time_ms != null ? fmtHms(p.use_time_ms) : (p.time_on_question_ms != null ? fmtHms(p.time_on_question_ms) : '--');
        const hintCnt = p.hint_watch_count || 0;
        const hintDur = fmtHms(p.hint_watch_duration_ms || 0);
        const hintDone = p.hint_watch_completed === true ? '完播' : (hintCnt > 0 ? '未完播' : '—');
        const acc = p.accuracy != null ? Math.round(Number(p.accuracy) * 100) + '%' : (p.is_correct === true ? '100%' : p.is_correct === false ? '0%' : '--');
        const ratio = (p.right_num != null && p.total_num != null) ? `${p.right_num}/${p.total_num}` : '--';
        const evalLbl = p.evaluation || p.score_abstract || '--';
        const kps = Array.isArray(p.knowledge_points) ? p.knowledge_points : (p.knowledge ? [p.knowledge] : []);
        const kpBtn = kps.length ? `<button class="btn btn-xs btn-outline" onclick="window.showKnowledgePoints(${idx})">相关知识点 (${kps.length})</button>` : '—';
        return `<tr>
          <td class="code" style="font-size:11px">${fmtExcelTime(ev.occurred_at)}</td>
          <td><b>${escapeHtml(ev.user_name || '学生')}</b>/${maskAccount(ev.user_id)}</td>
          <td><span class="badge badge-blue">${escapeHtml(modeLbl)}</span></td>
          <td>${escapeHtml(subj)}</td>
          <td>${escapeHtml(book)}</td>
          <td>${escapeHtml(chapter)}</td>
          <td class="code">${dur}</td>
          <td class="code" style="font-size:11px">${hintCnt}次 ${hintDur} ${hintDone}</td>
          <td><b>${acc}</b></td>
          <td class="code">${ratio}</td>
          <td><span class="badge badge-purple">${escapeHtml(evalLbl)}</span></td>
          <td>${kpBtn}</td>
          <td><button class="btn btn-xs btn-outline" onclick="window.inspectEvent(${idx})">审查</button></td>
        </tr>`;
      }).join('');
      return;
    }

    if (selectedCategory === 'video') {
      tbody.innerHTML = events.map((ev, idx) => {
        const p = eventPayload(ev);
        const cat = VIDEO_CAT_CN[p.video_category] || (ev.event_type === 'explanation_viewed' ? '观看解析辅导' : '观看课堂视频');
        const subj = p.subject_name || ev.subject_name || ev.subject_id || '-';
        const book = p.book_name || '-';
        const chapter = p.unit_name || '-';
        const kp = p.knowledge_point || p.video_title || '-';
        const watched = fmtHms(p.watched_duration_ms || ((p.play_position_s || 0) * 1000));
        const doneTag = (ev.event_type === 'video_complete' || p.is_completed) ? '完播' : '未完播';
        const fb = p.feedback || '—';
        return `<tr>
          <td class="code" style="font-size:11px">${fmtExcelTime(ev.occurred_at)}</td>
          <td><b>${escapeHtml(ev.user_name || '学生')}</b>/${maskAccount(ev.user_id)}</td>
          <td><span class="badge badge-blue">${cat}</span></td>
          <td>${escapeHtml(subj)}</td>
          <td>${escapeHtml(book)}</td>
          <td>${escapeHtml(chapter)}</td>
          <td>${escapeHtml(kp)}</td>
          <td class="code">${watched}/${doneTag}</td>
          <td>${escapeHtml(fb)}</td>
          <td><button class="btn btn-xs btn-outline" onclick="window.inspectEvent(${idx})">审查</button></td>
        </tr>`;
      }).join('');
      return;
    }

    if (selectedCategory === 'help') {
      tbody.innerHTML = events.map((ev, idx) => {
        const p = eventPayload(ev);
        const modeLbl = ev.mode === 'task' ? '任务训练' : (MODE_CN[ev.module] || ev.module || '选题答疑');
        const subj = p.subject_name || ev.subject_name || ev.subject_id || '-';
        const bookChap = [p.book_name, p.unit_name].filter(Boolean).join(' / ') || '-';
        const qNum = p.question_number ? `第${p.question_number}题` : (p.question_id || '-');
        const imgBtn = p.screenshot_data
          ? `<button class="btn btn-xs btn-accent" onclick="window.viewEventScreenshot(${idx})">查看题目图片</button>`
          : (p.question_content ? `<span title="${escapeHtml(p.question_content)}">${escapeHtml(String(p.question_content).slice(0, 20))}</span>` : '—');
        const consultDur = p.consult_duration_ms != null ? fmtHms(p.consult_duration_ms) : '待反馈';
        const fb = p.feedback ? `<span class="badge ${p.feedback === '学会了' ? 'badge-green' : 'badge-rose'}">${escapeHtml(p.feedback)}</span>` : '<span class="badge badge-amber">待反馈</span>';
        return `<tr>
          <td class="code" style="font-size:11px">${fmtExcelTime(ev.occurred_at)}</td>
          <td><b>${escapeHtml(ev.user_name || '学生')}</b>/${maskAccount(ev.user_id)}</td>
          <td>${escapeHtml(modeLbl)}</td>
          <td>${escapeHtml(subj)}</td>
          <td>${escapeHtml(bookChap)}</td>
          <td><b>${escapeHtml(qNum)}</b></td>
          <td>${imgBtn}</td>
          <td class="code">${consultDur}</td>
          <td>${fb}</td>
          <td><button class="btn btn-xs btn-outline" onclick="window.inspectEvent(${idx})">审查</button></td>
        </tr>`;
      }).join('');
      return;
    }

    if (selectedCategory === 'info') {
      const infoNames = {
        product_list_loaded: '可用科目 / 科目状态',
        task_list_sync: '任务列表',
        unit_tree_loaded: '章节目录',
        scoreboard_loaded: '进度概况',
        question_set_loaded: '试卷题集'
      };
      tbody.innerHTML = events.map((ev, idx) => {
        const p = eventPayload(ev);
        const cat = infoNames[ev.event_type] || ev.event_type;
        let detail = '-';
        if (ev.event_type === 'product_list_loaded') detail = `可用科目 ${(p.products || []).length} 个`;
        else if (ev.event_type === 'task_list_sync') detail = `布置任务 ${p.task_count || (p.tasks || []).length || 0} 项`;
        else if (ev.event_type === 'unit_tree_loaded') detail = `${p.book_name || '教材'} · 共 ${p.total_chapters || 0} 章节`;
        else if (ev.event_type === 'scoreboard_loaded') detail = `${p.book_name || '教材'} 进度概况`;
        else if (ev.event_type === 'question_set_loaded') detail = `${p.book_name || '试卷'} (${(p.questions || []).length} 题)`;
        return `<tr>
          <td class="code" style="font-size:11px">${fmtExcelTime(ev.occurred_at)}</td>
          <td><b>${escapeHtml(ev.user_name || '学生')}</b>/${maskAccount(ev.user_id)}</td>
          <td><span class="badge badge-amber">${escapeHtml(cat)}</span></td>
          <td>${escapeHtml(detail)} <button class="btn btn-xs btn-outline" style="margin-left:8px" onclick="document.querySelector('[data-tab=tab-progress]').click()">统计概况 ↗</button></td>
          <td><button class="btn btn-xs btn-outline" onclick="window.inspectEvent(${idx})">审查</button></td>
        </tr>`;
      }).join('');
      return;
    }
    // A login request can arrive before the first subject-specific API call.
    // Use the latest non-login event for that student to render the active
    // session context on the login row as well.
    const sessionContext = {};
    events.forEach(ev => {
      if (ev.event_type === 'student_login') return;
      const key = ev.user_id || ev.user_name || '';
      if (!key || sessionContext[key]) return;
      const p = eventPayload(ev);
      const subject = p.subject_name || ev.subject_name || ev.subject_id || null;
      const module = ev.module || p.module || null;
      if (subject || module) sessionContext[key] = { subject, module };
    });
    tbody.innerHTML = events.map((ev,idx) => {
      const p = eventPayload(ev);
      const active = sessionContext[ev.user_id || ev.user_name || ''] || {};
      const badgeCls = EVENT_BADGE_CLASS[ev.event_type]||'badge-blue';
      let summary = '-';
      if (ev.event_type === 'assessment_graded') {
        const acc = p.accuracy!=null ? Math.round(p.accuracy*100)+'%' : '--';
        const col = p.accuracy>=0.7?'var(--color-success)':p.accuracy>=0.4?'var(--color-warning)':'var(--color-danger)';
        const score = p.score===undefined || p.score===null || p.score==='' ? '--' : p.score;
        const right = p.right_num===undefined || p.right_num===null ? '--' : p.right_num;
        const total = p.total_num===undefined || p.total_num===null ? '--' : p.total_num;
        const elapsed = p.use_time_ms===undefined || p.use_time_ms===null ? '--' : Math.round(p.use_time_ms/1000)+'s';
        summary = '得分: <b>'+score+'</b> | 正确率: <b style="color:'+col+'">'+acc+'</b> ('+right+'/'+total+'题) | 耗时: '+elapsed;
      } else if (ev.event_type === 'question_set_loaded') {
        summary = '试卷载入: <b>'+escapeHtml(p.book_name||'诊断试卷')+'</b> ('+(p.total_num||p.question_number||'-')+' 题)';
      } else if (ev.event_type === 'explain_requested') {
        summary = '求助试题: <span class="code">'+(p.question_id||'-')+'</span> · '+escapeHtml(p.question_content ? p.question_content.slice(0, 24) + '...' : '错题释疑');
      } else if (ev.event_type === 'video_play') {
        summary = '微课视频: <b>'+escapeHtml(p.video_title||'难点精讲')+'</b> · 时长 '+(p.duration_s||360)+'s';
      } else if (ev.event_type === 'wrong_book_sync') {
        summary = '错题同步: <b>'+escapeHtml(p.subject_name||'学科')+'</b> 累计 <b>'+(p.wrong_times||0)+'</b> 道错题待练';
      } else if (ev.event_type === 'scoreboard_loaded') {
        const scores = Array.isArray(p.score_options) ? p.score_options.length : 0;
        const units = Array.isArray(p.unit_scores) ? p.unit_scores.length : 0;
        const rate = p.score_progress && p.score_progress.rate != null ? Math.round(Number(p.score_progress.rate) * 100) + '%' : '--';
        summary = '成绩进度: <b>'+scores+'</b> 个成绩档位 · <b>'+units+'</b> 个单元 · 完成率 <b>'+rate+'</b>';
      } else if (ev.event_type === 'product_list_loaded') {
        const products = Array.isArray(p.products) ? p.products.length : (p.product_count || 0);
        const modules = Array.isArray(p.available_modules) ? p.available_modules.length : 0;
        const subjects = Array.isArray(p.available_subjects) ? p.available_subjects.length : 0;
        summary = '前端产品目录: <b>'+products+'</b> 个产品 · <b>'+modules+'</b> 个模块 · <b>'+subjects+'</b> 个学科';
      } else if (ev.event_type === 'question_answered') {
        const correct = p.is_correct === true || p.is_correct === 1 || p.is_correct === '1' || p.is_correct === 'true';
        const incorrect = p.is_correct === false || p.is_correct === 0 || p.is_correct === '0' || p.is_correct === 'false';
        const corrTag = correct
          ? '<span style="color:var(--color-success);font-weight:600">✓ 正确</span>'
          : incorrect
            ? '<span style="color:var(--color-danger);font-weight:600">✗ 错误</span>'
            : '<span style="color:var(--text-muted);font-weight:600">? 未知</span>';
        const answerTime = p.time_on_question_ms==null ? '--' : Math.round(Number(p.time_on_question_ms)/1000)+'s';
        const questionLabel = p.question_content
          ? escapeHtml(String(p.question_content).replace(/<[^>]*>/g,' ').replace(/\s+/g,' ').trim().slice(0, 36))
          : escapeHtml(p.question_id || '题目');
        summary = '题目 '+questionLabel+': '+corrTag+' · 耗时 '+answerTime;
      } else if (ev.event_type === 'student_login') {
        const points = p.balance_coins ?? p.balance_amount ?? p.points ?? p.balanceAmount ?? '-';
        summary = '账号登录成功 · 绑定: '+(p.mobile||'-')+' · 积分: '+points;
      } else if (ev.event_type === 'student_click') {
        const catMap = {
          option_selected: '选择选项',
          question_switched: '切换题号',
          submit_clicked: '提交试卷',
          explanation_clicked: '查看解析',
          navigation_clicked: '切题翻页',
          media_clicked: '视频交互',
          general_click: '界面点击',
          ui_click: '界面点击'
        };
        const cat = catMap[p.click_category || p.action_category] || p.click_category || '点击';
        const target = p.target_text || p.target_label || p.question_content || p.question_id || p.target_id || p.target_tag || 'interactive element';
        const tag = p.target_tag ? ' (' + escapeHtml(p.target_tag) + ')' : '';
        summary = '<b>'+escapeHtml(cat)+'</b>: <span class="code" style="color:var(--color-primary)">'+escapeHtml(String(target))+'</span>'+tag;
      } else if (ev.event_type === 'page_context') {
        const pageName = p.page_title || p.page_heading || p.page_url || 'frontend page';
        summary = '<b>Page context</b>: <span class="code" style="color:var(--color-primary)">'+escapeHtml(String(pageName))+'</span>';
      }
      const subjectModule = subjectModuleDisplay(ev, p, ev.event_type === 'student_login' ? active : {});
      const subjectLabel = subjectModule.subject;
      const moduleLabel = subjectModule.module;
      const modeBadge = ev.mode==='task' ? '<span class="badge badge-purple">作业模式</span>' : '<span class="badge badge-blue">自主刷题</span>';
      return '<tr>' +
        '<td><div style="font-family:var(--font-mono);font-size:11.5px">'+fmtDate(ev.occurred_at)+'</div><div style="font-size:10.5px;color:var(--text-muted)">'+fmtTimeAgo(ev.occurred_at)+'</div></td>' +
        '<td><span class="badge '+badgeCls+'">'+ev.event_type+'</span></td>' +
        '<td><div style="font-weight:600">'+escapeHtml(ev.user_name||'未命名')+'</div><div class="code" style="font-size:11px;color:var(--text-muted)">'+( ev.user_id||'N/A')+'</div></td>' +
        '<td>'+modeBadge+'</td>' +
        '<td><div>'+escapeHtml(subjectLabel)+'</div><div style="font-size:10.5px;color:var(--text-muted)">'+moduleLabel+'</div></td>' +
        '<td style="font-size:12px">'+summary+'</td>' +
        '<td style="text-align:center"><button class="btn btn-xs btn-outline" onclick="window.inspectEvent('+idx+')">审查</button></td>' +
        '</tr>';
    }).join('');
  }

  function initFilters() {
    document.querySelectorAll('#eventCategoryTabs .cat-tab').forEach(tab => {
      tab.addEventListener('click', () => {
        const cat = tab.dataset.cat;
        if (cat === 'overview') {
          const progNav = document.querySelector('.nav-tab[data-tab="tab-progress"]');
          if (progNav) progNav.click();
          return;
        }
        document.querySelectorAll('#eventCategoryTabs .cat-tab').forEach(t => t.classList.remove('active'));
        tab.classList.add('active');
        selectedCategory = cat || 'all';
        loadEvents();
      });
    });
    document.querySelectorAll('#eventTypeFilters .pill').forEach(pill => {
      pill.addEventListener('click', () => {
        document.querySelectorAll('#eventTypeFilters .pill').forEach(p=>p.classList.remove('active'));
        pill.classList.add('active');
        selectedEventType = pill.dataset.type;
        loadEvents();
      });
    });
    const si = document.getElementById('eventSearchInput');
    let dt;
    si.addEventListener('input', e => { clearTimeout(dt); dt=setTimeout(()=>{searchQuery=e.target.value;loadEvents();},250); });
    window.addEventListener('keydown', e => { if (e.key==='/'&&document.activeElement!==si){e.preventDefault();si.focus();} });
  }

  async function loadExplains() {
    try {
      const res = await fetch('/api/explains?limit=50');
      if (!res.ok) return;
      currentExplains = await res.json();
      renderExplainsTable(currentExplains);
      try { localStorage.setItem('zyx_explains_cache', JSON.stringify(currentExplains)); } catch(e) {}
    } catch(e) {}
  }

  function renderExplainsTable(list) {
    const tbody = document.getElementById('explainsTableBody');
    if (!list||!list.length) { tbody.innerHTML='<tr><td colspan="10" class="empty-state">暂无学生发起的答疑请求</td></tr>'; return; }
    tbody.innerHTML = list.map((item,idx) => {
      const modeLbl = item.mode === 'task' ? '任务训练' : (MODE_CN[item.module] || item.module || '自主训练');
      const subjLbl = item.subject_name || SUBJECT_DISPLAY_NAMES[item.subject_id] || item.subject_id || '-';
      const bookChap = [item.book_name, item.unit_name].filter(Boolean).join(' / ') || (item.question_content ? String(item.question_content).slice(0, 28) : '-');
      const qNumLbl = item.question_number ? `第${item.question_number}题` : (item.question_id || '-');
      const imgBtn = item.screenshot_data
        ? `<button class="btn btn-xs btn-accent" onclick="window.viewExplainScreenshot(${idx})">查看题目截图</button>`
        : (item.imgkey ? `<span class="code">${escapeHtml(item.imgkey.slice(0, 10))}...</span>` : '<span style="color:var(--text-muted)">无截图</span>');
      const consultDur = item.consult_duration_ms != null ? fmtHms(item.consult_duration_ms) : '<span style="color:var(--text-muted)">待回传</span>';
      const fbBadge = item.feedback === '学会了'
        ? '<span class="badge badge-green">学会了</span>'
        : item.feedback === '没学会'
          ? '<span class="badge badge-rose">没学会</span>'
          : '<span class="badge badge-amber">待反馈</span>';
      return '<tr>' +
        '<td class="code" style="font-size:11px">'+fmtExcelTime(item.occurred_at)+'</td>' +
        '<td><div style="font-weight:600">'+escapeHtml(item.user_name||'未命名')+'</div><div class="code" style="font-size:10.5px;color:var(--text-muted)">'+maskAccount(item.user_id)+'</div></td>' +
        '<td><span class="badge badge-purple">'+escapeHtml(modeLbl)+'</span></td>' +
        '<td>'+escapeHtml(subjLbl)+'</td>' +
        '<td style="max-width:220px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="'+escapeHtml(bookChap)+'">'+escapeHtml(bookChap)+'</td>' +
        '<td><b>'+escapeHtml(qNumLbl)+'</b></td>' +
        '<td>'+imgBtn+'</td>' +
        '<td class="code">'+consultDur+'</td>' +
        '<td>'+fbBadge+'</td>' +
        '<td style="text-align:center"><button class="btn btn-xs btn-outline" onclick="window.inspectExplain('+idx+')">查看</button></td>' +
        '</tr>';
    }).join('');
  }

  function initWeaknessFilter() {
    const sel = document.getElementById('weaknessStudentFilter');
    if (sel) sel.addEventListener('change', loadWeaknesses);
  }

  async function loadWeaknesses() {
    try {
      const sel = document.getElementById('weaknessStudentFilter');
      let url = '/api/analytics/weaknesses?limit=16';
      if (sel&&sel.value) url += '&user_id='+encodeURIComponent(sel.value);
      const res = await fetch(url);
      if (!res.ok) return;
      const list = await res.json();
      const c = document.getElementById('weaknessList');
      if (!list||!list.length) { c.innerHTML='<div class="empty-state">暂无测验错题数据，提交测验后将自动聚合</div>'; return; }
      c.innerHTML = list.map(item => {
        const att=item.attempts||1, wrng=item.wrong_count||0;
        const er=Math.round(wrng/att*100);
        const fc=er>=70?'fill-high':er>=40?'fill-mid':'fill-low';
        const bc=er>=70?'badge-rose':er>=40?'badge-amber':'badge-blue';
        return '<div class="weakness-card">' +
           '<div class="weakness-top"><span class="code" style="font-weight:700">试题: '+escapeHtml(item.question_content||item.question_id||'-')+'</span><span class="badge '+bc+'">错误率 '+er+'%</span></div>' +
          '<div class="progress-bar-bg"><div class="progress-bar-fill '+fc+'" style="width:'+er+'%"></div></div>' +
          '<div style="display:flex;justify-content:space-between;font-size:11px;color:var(--text-muted)"><span>答错次数: <b style="color:var(--color-danger)">'+wrng+'</b></span><span>累计作答: <b>'+att+'</b> 次</span></div>' +
          '</div>';
      }).join('');
    } catch(e) {}
  }

  async function loadStudents() {
    try {
      const res = await fetch('/api/analytics/students');
      if (!res.ok) return;
      currentStudents = await res.json();
      renderStudentCards(currentStudents);
      try { localStorage.setItem('zyx_students_cache', JSON.stringify(currentStudents)); } catch(e) {}
      [document.getElementById('weaknessStudentFilter'), document.getElementById('progressStudentFilter')].forEach(sel => {
        if (!sel) return;
        const existing = Array.from(sel.options).map(o => o.value);
        currentStudents.forEach(s => {
          if (!existing.includes(s.user_id)) {
            const opt = document.createElement('option');
            opt.value = s.user_id;
            opt.textContent = (s.user_name || maskAccount(s.user_id));
            sel.appendChild(opt);
          }
        });
      });
    } catch(e) {}
  }

  function renderStudentCards(students) {
    const c = document.getElementById('studentCardsContainer');
    if (!c) return;
    if (!students||!students.length) { c.innerHTML='<div class="empty-state" style="padding:40px">暂无学生数据。完成一次学生端操作后，数据会自动显示在这里。</div>'; return; }
    c.innerHTML = students.map((s,idx) => {
      const avgAcc = s.avg_accuracy!=null ? Math.round(s.avg_accuracy*100) : null;
      const bestAcc = s.best_accuracy!=null ? Math.round(s.best_accuracy*100) : null;
      const worstAcc = s.worst_accuracy!=null ? Math.round(s.worst_accuracy*100) : null;
      const avgTs = s.avg_time_ms ? Math.round(s.avg_time_ms/1000) : null;
      const accColor = avgAcc==null?'var(--text-muted)':avgAcc>=70?'var(--color-success)':avgAcc>=40?'var(--color-warning)':'var(--color-danger)';
      const history = (s.recent_history||[]).slice().reverse();
      let spark = '';
      if (history.length>0) {
        spark = '<div><div class="sparkline-label">最近 '+history.length+' 次测验准确率趋势:</div><div class="student-sparkline">' +
          history.map(h => {
            const pct = Math.round((h.accuracy||0)*100);
            const bh = Math.max(4, Math.round(pct/100*36));
            const col = pct>=70?'#34d399':pct>=40?'#f59e0b':'#fb7185';
            return '<div class="sparkline-bar" style="height:'+bh+'px;background:'+col+'" title="'+pct+'% ('+( h.right_num||'?')+'/'+( h.total_num||'?')+'题)"></div>';
          }).join('') + '</div></div>';
      }
      const name = s.user_name||s.user_id||'?';
      const initials = name.charAt(0).toUpperCase();
      return '<div class="student-card" onclick="window.openStudentDetail('+idx+')">' +
        '<div class="student-card-header"><div class="student-avatar">'+initials+'</div><div><div class="student-name">'+escapeHtml(name)+'</div><div class="student-uid">'+s.user_id+'</div></div></div>' +
        '<div class="student-kpi-row">' +
          '<div class="student-kpi"><span class="student-kpi-val">'+(s.assessments||0)+'</span><span class="student-kpi-lbl">测验次数</span></div>' +
          '<div class="student-kpi"><span class="student-kpi-val" style="color:'+accColor+'">'+(avgAcc!=null?avgAcc+'%':'--')+'</span><span class="student-kpi-lbl">平均正确率</span></div>' +
          '<div class="student-kpi"><span class="student-kpi-val">'+(avgTs!=null?avgTs+'s':'--')+'</span><span class="student-kpi-lbl">平均耗时</span></div>' +
        '</div>' +
        spark +
        '<div style="display:flex;gap:6px;flex-wrap:wrap;font-size:11.5px">' +
          (s.task_count>0?'<span class="badge badge-purple">作业 '+s.task_count+' 次</span>':'')+
          (s.autonomous_count>0?'<span class="badge badge-blue">自主 '+s.autonomous_count+' 次</span>':'')+
          (bestAcc!=null?'<span class="badge badge-green">最高 '+bestAcc+'%</span>':'')+
          (worstAcc!=null?'<span class="badge badge-rose">最低 '+worstAcc+'%</span>':'')+
        '</div>' +
        '<div class="student-last-seen">最近活跃: '+fmtTimeAgo(s.last_seen)+'</div>' +
        '</div>';
    }).join('');
  }

  window.openStudentDetail = function(idx) {
    const s = currentStudents[idx];
    if (!s) return;
    const avgAcc = s.avg_accuracy!=null?Math.round(s.avg_accuracy*100):null;
    document.getElementById('drawerTitle').textContent = (s.user_name||s.user_id)+' · 学习档案';
    document.getElementById('drawerMetaGrid').innerHTML =
      '<div class="meta-card"><span class="lbl">学生 UID</span><span class="val">'+s.user_id+'</span></div>' +
      '<div class="meta-card"><span class="lbl">学生姓名</span><span class="val">'+escapeHtml(s.user_name||'—')+'</span></div>' +
      '<div class="meta-card"><span class="lbl">测验次数</span><span class="val">'+(s.assessments||0)+'</span></div>' +
      '<div class="meta-card"><span class="lbl">平均正确率</span><span class="val">'+(avgAcc!=null?avgAcc+'%':'—')+'</span></div>' +
      '<div class="meta-card"><span class="lbl">最高正确率</span><span class="val">'+(s.best_accuracy!=null?Math.round(s.best_accuracy*100)+'%':'—')+'</span></div>' +
      '<div class="meta-card"><span class="lbl">最低正确率</span><span class="val">'+(s.worst_accuracy!=null?Math.round(s.worst_accuracy*100)+'%':'—')+'</span></div>' +
      '<div class="meta-card"><span class="lbl">作业任务次数</span><span class="val">'+(s.task_count||0)+'</span></div>' +
      '<div class="meta-card"><span class="lbl">自主练习次数</span><span class="val">'+(s.autonomous_count||0)+'</span></div>' +
      '<div class="meta-card"><span class="lbl">首次活跃</span><span class="val">'+fmtDateFull(s.first_seen)+'</span></div>' +
      '<div class="meta-card"><span class="lbl">最近活跃</span><span class="val">'+fmtDateFull(s.last_seen)+'</span></div>';
    document.getElementById('drawerQuestionsSection').style.display='none';
    document.getElementById('drawerJsonContent').textContent = JSON.stringify(s,null,2);
    document.getElementById('inspectorDrawer').classList.add('active');
  };

  async function loadConfig() {
    try {
      const res = await fetch('/api/config');
      if (!res.ok) return;
      currentConfig = await res.json();
      setText('configVersionBadge', '策略版本: v'+(currentConfig.config_version||1));
      renderToggleGroup('group-modules','modules',currentConfig.modules||{});
      renderToggleGroup('group-categories','categories',currentConfig.categories||{});
      renderToggleGroup('group-events','events',currentConfig.events||{});
      renderToggleGroup('group-modes','modes',currentConfig.modes||{});
    } catch(e) {}
  }

  function renderToggleGroup(containerId, groupKey, map) {
    const c = document.getElementById(containerId);
    c.innerHTML='';
    Object.keys(map).forEach(key => {
      const checked=!!map[key], title=PRETTY_NAMES[key]||key;
      const item=document.createElement('div'); item.className='toggle-item';
      item.innerHTML='<div class="toggle-info"><span class="toggle-title">'+title+'</span><span class="toggle-key">'+groupKey+'.'+key+'</span></div>'+
        '<label class="toggle-switch"><input type="checkbox" data-group="'+groupKey+'" data-key="'+key+'"'+(checked?' checked':'')+'/><span class="slider"></span></label>';
      item.querySelector('input').addEventListener('change',e=>{if(!currentConfig[groupKey])currentConfig[groupKey]={};currentConfig[groupKey][key]=e.target.checked;});
      c.appendChild(item);
    });
  }

  function initConfigEvents() {
    document.getElementById('btnSaveConfig').addEventListener('click',async()=>{
      if (!currentConfig) return;
      try {
        const res=await fetch('/api/config',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(currentConfig)});
        const d=await res.json(); showToast('✓ 策略保存成功，v'+d.config_version); loadConfig();
      } catch(err) {showToast('保存失败: '+err.message);}
    });
    document.getElementById('btnResetConfig').addEventListener('click',()=>{loadConfig();showToast('已重置为服务器配置');});
  }

  window.clearTelemetryData = async function() {
    if (!confirm('确定要清空本地所有已采集的测试事件和答疑记录吗？此操作不可逆。')) return;
    try {
      await fetch('/api/events/clear',{method:'POST'});
      showToast('✓ 已成功清空所有遥测数据');
      refreshAllData(); loadStudents();
    } catch(e){showToast('清空失败: '+e.message);}
  };

  function initDrawer() {
    const drawer=document.getElementById('inspectorDrawer');
    document.getElementById('btnCloseDrawer').addEventListener('click',()=>drawer.classList.remove('active'));
    drawer.addEventListener('click',e=>{if(e.target===drawer)drawer.classList.remove('active');});
    document.getElementById('btnCopyJson').addEventListener('click',()=>{
      navigator.clipboard.writeText(document.getElementById('drawerJsonContent').textContent).then(()=>showToast('✓ JSON 已复制'));
    });
  }

  window.inspectEvent = function(idx) {
    const ev=currentEvents[idx]; if(!ev) return;
    const eventData = eventPayload(ev);
    const testId = ev.challenge_id || eventData.challenge_id || ev.task_id || eventData.task_id || ev.question_id || eventData.question_id || '-';
    const subjectId = ev.subject_id || eventData.subject_id || '-';
    const unitId = ev.unit_id || eventData.unit_id || '-';
    document.getElementById('drawerTitle').textContent=ev.event_type;
    document.getElementById('drawerMetaGrid').innerHTML=
      '<div class="meta-card"><span class="lbl">事件 ID</span><span class="val">'+ev.event_id+'</span></div>'+
      '<div class="meta-card"><span class="lbl">学生 ID / 姓名</span><span class="val">'+(ev.user_id||'-')+' ('+escapeHtml(ev.user_name||'-')+')</span></div>'+
      '<div class="meta-card"><span class="lbl">测验 ID</span><span class="val">'+(ev.challenge_id||'-')+'</span></div>'+
      '<div class="meta-card"><span class="lbl">学科 / 单元</span><span class="val">'+(ev.subject_id||'-')+' / '+(ev.unit_id||'-')+'</span></div>'+
      '<div class="meta-card"><span class="lbl">学习模式</span><span class="val">'+(ev.mode||'autonomous')+'</span></div>'+
      '<div class="meta-card"><span class="lbl">捕获时间戳</span><span class="val">'+ev.occurred_at+'</span></div>';
    const metaCards = document.querySelectorAll('#drawerMetaGrid .meta-card');
    if (metaCards[2]) metaCards[2].querySelector('.val').textContent = String(testId);
    if (metaCards[3]) metaCards[3].querySelector('.val').textContent = String(subjectId) + ' / ' + String(unitId);
    const qSec=document.getElementById('drawerQuestionsSection');
    const qCont=document.getElementById('drawerQuestionsContainer');
    const qs=eventData.per_question||[];
    if (qs.length>0) {
      qSec.style.display='block';
      qCont.innerHTML='<table class="data-table" style="margin-top:6px"><thead><tr><th>题号/ID</th><th>结果</th><th>耗时</th></tr></thead><tbody>'+
        qs.map((q,i)=>{ const correct=q.is_correct===true||q.is_correct===1||q.is_correct==='1'; const incorrect=q.is_correct===false||q.is_correct===0||q.is_correct==='0'; const result=!correct&&!incorrect?'<span class="badge badge-amber">未知</span>':correct?'<span class="badge badge-green">正确</span>':'<span class="badge badge-rose">错误</span>'; return '<tr><td class="code">#'+(i+1)+' ('+(q.question_id||q.wrapped_qid||'?')+')</td>'+
          '<td>'+result+'</td>'+
          '<td class="code">'+Math.round((q.time_ms||0)/1000)+'s</td></tr>'; }).join('')+
        '</tbody></table>';
    } else { qSec.style.display='none'; qCont.innerHTML=''; }
    document.getElementById('drawerJsonContent').textContent=JSON.stringify(ev.payload||ev,null,2);
    document.getElementById('inspectorDrawer').classList.add('active');
  };

  window.inspectExplain = function(idx) {
    const item=currentExplains[idx]; if(!item) return;
    document.getElementById('drawerTitle').textContent='答疑求助详情 · QID: '+item.question_id;
    document.getElementById('drawerMetaGrid').innerHTML=
      '<div class="meta-card"><span class="lbl">事件 ID</span><span class="val">'+item.event_id+'</span></div>'+
      '<div class="meta-card"><span class="lbl">求助学生</span><span class="val">'+(item.user_id||'-')+'</span></div>'+
      '<div class="meta-card"><span class="lbl">求助来源</span><span class="val">'+(item.source||'-')+'</span></div>'+
      '<div class="meta-card"><span class="lbl">原答题正误</span><span class="val">'+(item.is_correct==null?'未知':item.is_correct?'正确':'错误')+'</span></div>'+
      '<div class="meta-card"><span class="lbl">作答用时</span><span class="val">'+Math.round((item.time_on_question_ms||0)/1000)+'s</span></div>'+
      '<div class="meta-card"><span class="lbl">发生时间</span><span class="val">'+item.occurred_at+'</span></div>';
    document.getElementById('drawerQuestionsSection').style.display='none';
    document.getElementById('drawerJsonContent').textContent=JSON.stringify(item,null,2);
    document.getElementById('inspectorDrawer').classList.add('active');
  };

  function showToast(msg) {
    const t=document.getElementById('toast'); t.textContent=msg;
    t.classList.add('active'); setTimeout(()=>t.classList.remove('active'),3500);
  }

  function initImportModal() {
    const modal=document.getElementById('importModal');
    const urlIn=document.getElementById('importUrlInput');
    const jsIn=document.getElementById('importJsonInput');
    if (!modal) return;
    const btnOpen = document.getElementById('btnOpenImportModal');
    const btnClose = document.getElementById('btnCloseImportModal');
    const btnCancel = document.getElementById('btnCancelImport');
    if (btnOpen) btnOpen.addEventListener('click',()=>modal.classList.add('active'));
    if (btnClose) btnClose.addEventListener('click',()=>modal.classList.remove('active'));
    if (btnCancel) btnCancel.addEventListener('click',()=>modal.classList.remove('active'));
    modal.addEventListener('click',e=>{if(e.target===modal)modal.classList.remove('active');});
    document.getElementById('btnPresetSubmit') && document.getElementById('btnPresetSubmit').addEventListener('click',()=>{
      urlIn.value='https://zhiyouxue100.com/trot/challenge/submit';
      jsIn.value=JSON.stringify({wrapper:{challengeId:"cce3c0a9d68b4802",unitId:"050010001021100001001",score:8,totalNum:10,rightNum:8,wrongNum:2,useTime:145000,
        questionResultSet:[
          {questionTeamId:"aaa1",questionId:"wq_1001",questionResult:"1",questionAnswerTime:22000},
          {questionTeamId:"aaa2",questionId:"wq_1002",questionResult:"1",questionAnswerTime:15000},
          {questionTeamId:"aaa3",questionId:"wq_1003",questionResult:"0",questionAnswerTime:38000},
          {questionTeamId:"aaa4",questionId:"wq_1004",questionResult:"1",questionAnswerTime:19000},
          {questionTeamId:"aaa5",questionId:"wq_1005",questionResult:"1",questionAnswerTime:12000},
          {questionTeamId:"aaa6",questionId:"wq_1006",questionResult:"0",questionAnswerTime:41000},
          {questionTeamId:"aaa7",questionId:"wq_1007",questionResult:"1",questionAnswerTime:14000},
          {questionTeamId:"aaa8",questionId:"wq_1008",questionResult:"1",questionAnswerTime:17000},
          {questionTeamId:"aaa9",questionId:"wq_1009",questionResult:"1",questionAnswerTime:16000},
          {questionTeamId:"aaa10",questionId:"wq_1010",questionResult:"1",questionAnswerTime:21000}
        ]}},null,2);
    });
    document.getElementById('btnPresetQuests') && document.getElementById('btnPresetQuests').addEventListener('click',()=>{
      urlIn.value='https://zhiyouxue100.com/trot/quest/list';
      jsIn.value=JSON.stringify({wrapper:{challengeId:"cce3c0a9d68b4802",unitId:"050010001021100001001",bookId:"050010001021100",
        quests:[{queId:"f513ad10",wrappedQID:"wq_1001",type:11,content:"某乘客坐在列车里，下列说法正确的是：",
          qTags:[{tId:1001065,tName:"参考系与质点"}],
          answers:[{answerId:"ans_1",answerContent:"以列车为参考系，路旁的树木是向西运动的",iscorrect:1},{answerId:"ans_2",answerContent:"以地面为参考系，乘客是静止的",iscorrect:0}]
        }]}},null,2);
    });
    document.getElementById('btnSubmitImport').addEventListener('click',async()=>{
      const url=urlIn.value.trim(), js=jsIn.value.trim();
      if (!url||!js){alert('请填写请求 URL 和响应 JSON');return;}
      try {
        const res=await fetch('/api/ingest-raw',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({url,method:'POST',responseText:js})});
        const d=await res.json(); if(!res.ok) throw new Error(d.error||'解析失败');
        showToast('✓ 真实报文已成功解析入库 (Event: '+d.event.event_type+')');
        modal.classList.remove('active'); refreshAllData();
        if (activeTab==='tab-students') loadStudents();
      } catch(err){alert('导入失败: '+err.message);}
    });
  }

  function initSyncModal() {
    const modal = document.getElementById('syncModal');
    const btnOpen = document.getElementById('btnOpenSyncModal');
    const btnClose = document.getElementById('btnCloseSyncModal');
    const btnCancel = document.getElementById('btnCancelSync');
    const btnSubmit = document.getElementById('btnSubmitSync');
    const accInput = document.getElementById('syncAccountInput');
    const pwdInput = document.getElementById('syncPasswordInput');
    const progressMsg = document.getElementById('syncProgressMsg');

    if (!modal) return;
    if (btnOpen) btnOpen.addEventListener('click', () => modal.classList.add('active'));
    if (btnClose) btnClose.addEventListener('click', () => modal.classList.remove('active'));
    if (btnCancel) btnCancel.addEventListener('click', () => modal.classList.remove('active'));
    modal.addEventListener('click', (e) => { if (e.target === modal) modal.classList.remove('active'); });

    if (btnSubmit) {
      btnSubmit.addEventListener('click', async () => {
        const account = (accInput.value || '').trim();
        const password = (pwdInput.value || '').trim();
        if (!account || !password) {
          alert('请填写知优学账号和密码');
          return;
        }

        btnSubmit.disabled = true;
        btnSubmit.textContent = '⏳ 正在同步...';
        if (progressMsg) progressMsg.style.display = 'block';

        try {
          const res = await fetch('/api/sync', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ account, password })
          });
          const d = await res.json();
          if (!res.ok) throw new Error(d.error || '同步失败');

          showToast(`✓ 学生【${d.student || account}】数据同步完成！已采集 ${d.assessmentsCount || 0} 次测评、${d.eventsInserted || 0} 条真实遥测事件`);
          modal.classList.remove('active');
          refreshAllData();
          if (activeTab === 'tab-students') loadStudents();
        } catch (err) {
          alert('同步失败: ' + err.message);
        } finally {
          btnSubmit.disabled = false;
          btnSubmit.textContent = '🚀 开始全量同步';
          if (progressMsg) progressMsg.style.display = 'none';
        }
      });
    }
  }

  function setText(id,val){const e=document.getElementById(id);if(e)e.textContent=val;}
  function fmtNum(n){return Number(n||0).toLocaleString('zh-CN');}
  function fmtDate(iso){if(!iso)return'--:--:--';return new Date(iso).toLocaleTimeString('zh-CN',{hour12:false});}
  function fmtDateFull(iso){if(!iso)return'--';return new Date(iso).toLocaleString('zh-CN',{hour12:false});}
  function fmtTimeAgo(iso){
    if(!iso)return'';
    const d=Math.floor((Date.now()-new Date(iso).getTime())/1000);
    if(d<5)return'刚刚';if(d<60)return d+' 秒前';if(d<3600)return Math.floor(d/60)+' 分钟前';
    if(d<86400)return Math.floor(d/3600)+' 小时前';return Math.floor(d/86400)+' 天前';
  }
  function escapeHtml(s){if(!s)return'';return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');}


  // ── System Tab Stats (auto-refreshed every 10s while tab is active) ──────────
  async function loadSystemStats() {
    // Reuses loadStats which already populates diagUptime and diagDbSize
    await loadStats();
  }

  // ── Site Connectivity Probe ─────────────────────────────────────────────────
  async function probeSite() {
    const banner = document.getElementById('connectivityBanner');
    const dot = document.getElementById('connDot');
    const txt = document.getElementById('connStatusText');
    const detail = document.getElementById('connDetail');
    if (!banner) return;

    banner.className = 'connectivity-banner connectivity-checking';
    if (txt) txt.textContent = '正在探测 zhiyouxue100.com...';
    if (detail) detail.textContent = '';

    try {
      // First try via Electron IPC probe (uses net.request, bypasses all browser restrictions)
      if (window.__trackerIPC && window.__trackerIPC.invoke) {
        const r = await window.__trackerIPC.invoke('probe-site');
        if (r && r.ok) {
          banner.className = 'connectivity-banner connectivity-ok';
          if (txt) txt.textContent = '✓ zhiyouxue100.com 可正常访问 — 实时采集已激活';
          if (detail) detail.textContent = 'HTTP ' + (r.status || 200);
        } else {
          banner.className = 'connectivity-banner connectivity-blocked';
          if (txt) txt.textContent = '✗ zhiyouxue100.com 当前网络不可达 — 请切换手机热点或 VPN';
          if (detail) detail.textContent = r ? (r.reason || '连接被拒绝') : '未知错误';
        }
        return;
      }

      // Fallback: fetch HEAD request (may fail due to CORS but gives us connection info)
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 7000);
      try {
        const res = await fetch('https://zhiyouxue100.com', { method: 'HEAD', signal: controller.signal, mode: 'no-cors' });
        clearTimeout(timer);
        // no-cors means we get an "opaque" response, but if we got here without exception = reachable
        banner.className = 'connectivity-banner connectivity-ok';
        if (txt) txt.textContent = '✓ zhiyouxue100.com 网络连接正常 — 实时采集已激活';
        if (detail) detail.textContent = '响应正常';
      } catch (e) {
        clearTimeout(timer);
        if (e.name === 'AbortError') {
          banner.className = 'connectivity-banner connectivity-blocked';
          if (txt) txt.textContent = '✗ 连接超时 — zhiyouxue100.com 无法访问 (请切换网络)';
          if (detail) detail.textContent = '请求超时 (>7s)';
        } else {
          banner.className = 'connectivity-banner connectivity-blocked';
          if (txt) txt.textContent = '✗ 网络封锁 — 请切换至手机热点或 VPN 后重启应用';
          if (detail) detail.textContent = e.message;
        }
      }
    } catch(e) {}
  }

  document.getElementById('btnReprobe') && document.getElementById('btnReprobe').addEventListener('click', () => probeSite());

  // ── Extra Modals (Lightbox & Sheet 10 Training Detail) ────────────────────
  function initExtraModals() {
    const lb = document.getElementById('imageLightboxModal');
    const lbClose = document.getElementById('btnCloseLightbox');
    if (lb && lbClose) {
      lbClose.addEventListener('click', () => lb.classList.remove('active'));
      lb.addEventListener('click', (e) => { if (e.target === lb) lb.classList.remove('active'); });
    }
    const td = document.getElementById('trainingDetailModal');
    const tdClose = document.getElementById('btnCloseTdModal');
    if (td && tdClose) {
      tdClose.addEventListener('click', () => td.classList.remove('active'));
      td.addEventListener('click', (e) => { if (e.target === td) td.classList.remove('active'); });
    }
  }

  window.viewLightboxImage = function(src, title, meta) {
    const lb = document.getElementById('imageLightboxModal');
    if (!lb || !src) return;
    document.getElementById('lightboxTitle').textContent = title || '图片放大查看';
    document.getElementById('lightboxMeta').textContent = meta || '';
    document.getElementById('lightboxImage').src = src;
    lb.classList.add('active');
  };

  window.viewEventScreenshot = function(idx) {
    const ev = currentEvents[idx];
    if (!ev) return;
    const p = eventPayload(ev);
    const meta = `题号: ${p.question_number ? '第' + p.question_number + '题' : (p.question_id || '-')} · imgkey: ${p.imgkey || '无'} · 反馈: ${p.feedback || '待反馈'}`;
    window.viewLightboxImage(p.screenshot_data, '题目截图预览', meta);
  };

  window.viewExplainScreenshot = function(idx) {
    const item = currentExplains[idx];
    if (!item || !item.screenshot_data) return;
    const meta = `第${item.question_number || '?'}题 · imgkey: ${item.imgkey || '无'} · 答疑用时: ${item.consult_duration_ms != null ? fmtHms(item.consult_duration_ms) : '--'} · 学习反馈: ${item.feedback || '待反馈'}`;
    window.viewLightboxImage(item.screenshot_data, '选题答疑题目渲染图片', meta);
  };

  window.showKnowledgePoints = function(idx) {
    const ev = currentEvents[idx];
    if (!ev) return;
    const p = eventPayload(ev);
    const kps = Array.isArray(p.knowledge_points) ? p.knowledge_points : (p.knowledge ? [p.knowledge] : []);
    alert(`【相关知识点】\n${(p.book_name || '')} ${p.unit_name || ''}\n\n• ${kps.join('\n• ')}`);
  };

  // ── Sheet 5-10 Progress Overview & Training Detail ────────────────────────
  function initProgressControls() {
    const stuSel = document.getElementById('progressStudentFilter');
    const modSel = document.getElementById('progressModeFilter');
    const refBtn = document.getElementById('btnRefreshProgress');
    if (stuSel) stuSel.addEventListener('change', loadProgressOverview);
    if (modSel) modSel.addEventListener('change', loadProgressOverview);
    if (refBtn) refBtn.addEventListener('click', loadProgressOverview);
  }

  async function loadProgressOverview() {
    try {
      const stu = (document.getElementById('progressStudentFilter') || {}).value || '';
      const mod = (document.getElementById('progressModeFilter') || {}).value || '';
      const qs = new URLSearchParams();
      if (stu) qs.set('user_id', stu);
      if (mod) qs.set('mode', mod);
      const res = await fetch('/api/analytics/progress?' + qs.toString());
      if (!res.ok) return;
      const data = await res.json();
      renderProgressTables(data.progress_overview || [], stu);
      renderAvailableSubjects(data.available_subjects || []);
      renderSubjectOnline(data.subject_online_stats || []);
      renderTasksTable(data.tasks || [], data.task_summary || {});
      renderUnitTrees(data.unit_trees || []);
    } catch (e) {}
  }

  function renderProgressTables(rows, userId) {
    const container = document.getElementById('progressOverviewContainer');
    if (!container) return;
    if (!rows.length) {
      container.innerHTML = '<div class="card" style="padding:24px;text-align:center;color:var(--text-muted)">暂无学习进度概况数据，完成练习或同步数据后自动展示（Sheet 9）。</div>';
      return;
    }
    const grouped = new Map();
    rows.forEach(r => {
      const k = r.module || 'intelligent_training';
      if (!grouped.has(k)) grouped.set(k, []);
      grouped.get(k).push(r);
    });
    let html = '';
    for (const [mod, list] of grouped.entries()) {
      const tiers = (list[0] && list[0].tier_labels) || ['三本大学', '二本大学', '一本大学', '重点大学', '清华北大'];
      const displayTiers = tiers.filter(t => t !== '榜上无名' && t !== '闯关失败');
      html += `<div class="card table-container" style="padding:16px">
        <div class="chart-card-header"><span class="chart-card-title">${escapeHtml(MODE_CN[mod] || mod)} — 学习进度概况列表</span><span class="chart-card-sub">每章节仅计入1次当前最高评价</span></div>
        <table class="data-table">
          <thead><tr>
            <th>学习模式</th><th>科目</th><th>教材</th><th>详情</th>
            <th>平均正确率</th><th>学习进度</th><th>累计挑战次数</th><th>累计挑战用时</th><th>挑战平均用时</th>
            ${displayTiers.map(t => `<th>${escapeHtml(t)}</th>`).join('')}
          </tr></thead>
          <tbody>
            ${list.map(item => `<tr>
              <td><span class="badge badge-green">${escapeHtml(item.mode_label)}</span></td>
              <td>${escapeHtml(item.subject_name || '-')}</td>
              <td>${escapeHtml(item.book_name || '-')}</td>
              <td><button class="btn btn-xs btn-primary" onclick="window.openTrainingDetail('${escapeHtml(userId)}','${escapeHtml(item.module)}','${escapeHtml(item.book_id || '')}','${escapeHtml(item.book_name || '')}')">训练详情</button></td>
              <td><b>${item.avg_accuracy != null ? Math.round(item.avg_accuracy * 100) + '%' : '--'}</b></td>
              <td class="code">${item.practiced_chapters}/${item.total_chapters}</td>
              <td class="code">${item.total_challenges}</td>
              <td class="code">${fmtHms(item.total_time_ms)}</td>
              <td class="code">${fmtHms(item.avg_time_ms)}</td>
              ${displayTiers.map(t => `<td class="code">${(item.tier_counts && item.tier_counts[t]) || 0}</td>`).join('')}
            </tr>`).join('')}
          </tbody>
        </table>
      </div>`;
    }
    container.innerHTML = html;
  }

  window.openTrainingDetail = async function(userId, moduleName, bookId, bookName) {
    const modal = document.getElementById('trainingDetailModal');
    const body = document.getElementById('tdModalBody');
    if (!modal || !body) return;
    document.getElementById('tdModalTitle').textContent = `${MODE_CN[moduleName] || moduleName} · ${bookName || '教材'} 训练详情列表 (Sheet 10)`;
    document.getElementById('tdModalSub').textContent = '含章节评价分布、最高连对次数、8级扁平柱状图与常见错题链接';
    body.innerHTML = '<div style="padding:20px;color:var(--text-muted)">加载中...</div>';
    modal.classList.add('active');

    try {
      const qs = new URLSearchParams();
      if (userId) qs.set('user_id', userId);
      if (moduleName) qs.set('module', moduleName);
      if (bookId) qs.set('book_id', bookId);
      if (bookName) qs.set('book_name', bookName);
      const res = await fetch('/api/analytics/training-detail?' + qs.toString());
      const data = await res.json();
      const tiers = data.tiers || [];
      const details = data.details || [];
      if (!details.length) {
        body.innerHTML = '<div style="padding:20px;color:var(--text-muted)">暂无该教材的章节训练明细。</div>';
        return;
      }
      body.innerHTML = `<table class="data-table">
        <thead><tr>
          <th>章节单元</th><th>平均正确率</th><th>最高评价进度</th><th>8级趋势图</th><th>最高连对次数</th>
          <th>累计挑战</th><th>累计用时</th><th>平均用时</th>
          ${tiers.map(t => `<th>${escapeHtml(t)}</th>`).join('')}
          <th>常见错题</th>
        </tr></thead>
        <tbody>
          ${details.map(d => {
            const bars = (d.recent_8_levels || []).map(s => {
              const h = Math.max(4, Math.round(((s.level_index + 1) / Math.max(tiers.length, 1)) * 22));
              const col = s.accuracy >= 0.85 ? '#34d399' : s.accuracy >= 0.6 ? '#38bdf8' : '#fb7185';
              return `<span class="level-bar-cell" style="height:${h}px;background:${col}" title="${escapeHtml(s.tier_name)} (${Math.round(s.accuracy * 100)}%)"></span>`;
            }).join('');
            return `<tr>
              <td><b>${escapeHtml(d.unit_name)}</b></td>
              <td>${d.avg_accuracy != null ? Math.round(d.avg_accuracy * 100) + '%' : '--'}</td>
              <td><span class="badge badge-purple">${escapeHtml(d.highest_evaluation)} (${d.highest_level_index})</span></td>
              <td><div class="level-bars-8">${bars || '—'}</div></td>
              <td class="code">${d.max_consecutive_perfect || 0} 次</td>
              <td class="code">${d.total_challenges}</td>
              <td class="code">${fmtHms(d.total_time_ms)}</td>
              <td class="code">${fmtHms(d.avg_time_ms)}</td>
              ${tiers.map(t => `<td class="code">${(d.tier_breakdown && d.tier_breakdown[t]) || 0}</td>`).join('')}
              <td>${d.error_url ? `<a href="${escapeHtml(d.error_url)}" target="_blank" class="btn btn-xs btn-outline">常见错题</a>` : '—'}</td>
            </tr>`;
          }).join('')}
        </tbody>
      </table>`;
    } catch (err) {
      body.innerHTML = '<div style="padding:20px;color:var(--color-danger)">加载失败: ' + escapeHtml(err.message) + '</div>';
    }
  };

  function renderAvailableSubjects(list) {
    const box = document.getElementById('availableSubjectsBox');
    if (!box) return;
    if (!list.length) { box.innerHTML = '<div style="color:var(--text-muted);font-size:12.5px">暂无可用科目记录（登录首页后自动采集）</div>'; return; }
    box.innerHTML = `<table class="data-table"><thead><tr><th>科目</th><th>状态</th><th>到期日</th></tr></thead><tbody>
      ${list.map(s => `<tr>
        <td><b>${escapeHtml(s.subject_name || '-')}</b></td>
        <td><span class="badge ${/到期/.test(s.subject_status) ? 'badge-rose' : /试用/.test(s.subject_status) ? 'badge-amber' : 'badge-green'}">${escapeHtml(s.subject_status || '开通中')}</span></td>
        <td class="code">${escapeHtml(s.expire_date || '—')}</td>
      </tr>`).join('')}
    </tbody></table>`;
  }

  function renderSubjectOnline(list) {
    const box = document.getElementById('subjectOnlineBox');
    if (!box) return;
    if (!list.length) { box.innerHTML = '<div style="color:var(--text-muted);font-size:12.5px">暂无科目在线时长记录</div>'; return; }
    box.innerHTML = `<table class="data-table"><thead><tr><th>学生</th><th>科目</th><th>最近本次时长</th><th>累计在线时长</th></tr></thead><tbody>
      ${list.map(s => `<tr>
        <td>${escapeHtml(s.user_name || maskAccount(s.user_id))}</td>
        <td>${escapeHtml(s.subject_name || s.subject_id || '-')}</td>
        <td class="code">${fmtHms(s.last_session_ms)}</td>
        <td class="code"><b>${fmtHms(s.cumulative_online_ms)}</b></td>
      </tr>`).join('')}
    </tbody></table>`;
  }

  function renderTasksTable(tasks, summary) {
    const badge = document.getElementById('taskSummaryBadge');
    if (badge) badge.textContent = `布置总数 ${summary.total_tasks || 0} · 已完成 ${summary.completed_tasks || 0} · 未完成 ${summary.pending_tasks || 0}`;
    const box = document.getElementById('taskListBox');
    if (!box) return;
    if (!tasks.length) { box.innerHTML = '<div style="color:var(--text-muted);font-size:12.5px">暂无任务列表记录（点击【做任务】时自动采集）</div>'; return; }
    box.innerHTML = `<table class="data-table"><thead><tr>
      <th>学员</th><th>学习模式</th><th>教材</th><th>任务列表</th><th>任务发布时间</th><th>最近练习时间</th><th>任务类型</th><th>任务目标</th><th>历史最高评价</th><th>任务状态</th>
    </tr></thead><tbody>
      ${tasks.map(t => `<tr>
        <td>${escapeHtml(t.user_name || maskAccount(t.user_id))}</td>
        <td>${escapeHtml(MODE_CN[t.module] || t.module || '-')}</td>
        <td>${escapeHtml(t.book_name || '-')}</td>
        <td><b>${escapeHtml(t.task_name || '-')}</b></td>
        <td class="code" style="font-size:11px">${escapeHtml(t.publish_time || '—')}</td>
        <td class="code" style="font-size:11px">${escapeHtml(t.last_practice_time || '—')}</td>
        <td>${escapeHtml(t.task_type || '—')}</td>
        <td>${escapeHtml(t.task_goal || '—')}</td>
        <td>${escapeHtml(t.highest_evaluation || '—')}</td>
        <td><span class="badge ${t.task_status === '已完成' ? 'badge-green' : t.task_status === '进行中' ? 'badge-blue' : 'badge-amber'}">${escapeHtml(t.task_status || '未开始')}</span></td>
      </tr>`).join('')}
    </tbody></table>`;
  }

  function renderUnitTrees(trees) {
    const box = document.getElementById('unitTreeBox');
    if (!box) return;
    if (!trees.length) { box.innerHTML = '<div style="color:var(--text-muted);font-size:12.5px">暂无教材章节目录记录（切换教材时自动采集）</div>'; return; }
    box.innerHTML = trees.map(tree => `
      <details style="margin-bottom:10px;background:rgba(255,255,255,0.02);padding:10px 14px;border-radius:8px;border:1px solid var(--border-subtle)">
        <summary style="cursor:pointer;font-weight:600;font-size:13px">${escapeHtml(tree.mode_label)} · ${escapeHtml(tree.book_name || tree.book_id || '教材')} <span class="code" style="color:var(--text-muted)">(共 ${tree.total_chapters} 章节)</span></summary>
        <div style="margin-top:10px;display:flex;flex-direction:column;gap:6px">
          ${(tree.units || []).map(u => `<div>
            <div style="font-weight:600;font-size:12.5px;color:var(--text-main)">${escapeHtml(u.unit_name || u.unit_id)}</div>
            <div style="padding-left:16px;display:flex;flex-wrap:wrap;gap:8px;margin-top:4px">
              ${(u.chapters || []).map(c => c.error_url
                ? `<a href="${escapeHtml(c.error_url)}" target="_blank" class="badge badge-blue" style="text-decoration:none">${escapeHtml(c.unit_name || c.unit_id)} · 常见错题</a>`
                : `<span class="badge badge-purple">${escapeHtml(c.unit_name || c.unit_id)}</span>`).join('')}
            </div>
          </div>`).join('')}
        </div>
      </details>
    `).join('');
  }

  // ── Sheet 11: Full-screen Notifications (霸屏通知配置 & 双向回传) ────────
  function collectNotifFormData() {
    const title = (document.getElementById('notifTitleInput').value || '').trim();
    const content = (document.getElementById('notifContentInput').value || '').trim();
    const target = (document.getElementById('notifTargetInput').value || '').trim() || null;
    const imageUrl = (document.getElementById('notifImgUrlInput').value || '').trim() || null;
    const borderlessImage = document.getElementById('notifBorderlessImg')
      ? document.getElementById('notifBorderlessImg').checked
      : true;
    const audioUrl = document.getElementById('notifAudioUrlInput')
      ? (document.getElementById('notifAudioUrlInput').value || '').trim() || null
      : null;
    const autoPlayAudio = document.getElementById('notifAutoPlayAudio')
      ? document.getElementById('notifAutoPlayAudio').checked
      : true;
    const btns = (document.getElementById('notifButtonsInput').value || '我知道了')
      .split(/[,，]/).map(s => s.trim()).filter(Boolean);
    const autoClose = Number(document.getElementById('notifAutoCloseInput').value || 0);
    const requireAck = document.getElementById('notifRequireAck').checked;
    const allowReply = document.getElementById('notifAllowReply').checked;
    return {
      target_user_id: target,
      title,
      content,
      image_url: imageUrl,
      borderless_image: borderlessImage,
      audio_url: audioUrl,
      auto_play_audio: autoPlayAudio,
      action_buttons: btns.length ? btns : ['我知道了'],
      auto_close_seconds: autoClose,
      require_ack: requireAck,
      allow_reply: allowReply
    };
  }

  function showBrowserFallbackPreview(notif) {
    let overlay = document.getElementById('browserNotifPreviewOverlay');
    if (overlay) overlay.remove();
    overlay = document.createElement('div');
    overlay.id = 'browserNotifPreviewOverlay';
    overlay.style.cssText = 'position:fixed;inset:0;z-index:9999;background:rgba(2,6,23,0.92);backdrop-filter:blur(8px);display:flex;align-items:center;justify-content:center;padding:28px;color:#f8fafc;';
    const btns = Array.isArray(notif.action_buttons) && notif.action_buttons.length ? notif.action_buttons : ['我知道了'];
    const borderless = notif.borderless_image !== false;
    overlay.innerHTML = `
      <div style="width:min(740px,100%);display:flex;flex-direction:column;gap:16px;align-items:${borderless ? 'center' : 'stretch'};text-align:${borderless ? 'center' : 'left'};${borderless ? '' : 'background:#0f172a;border:1px solid rgba(56,189,248,0.35);border-radius:16px;padding:28px;'}">
        <div style="width:100%;display:flex;justify-content:space-between;align-items:center;gap:10px">
          <span style="background:rgba(56,189,248,0.16);border:1px solid rgba(56,189,248,0.42);color:#7dd3fc;padding:4px 12px;border-radius:999px;font-size:12px;font-weight:700">📢 霸屏通知 · 测试预览</span>
          <button type="button" id="previewSoundBtn" style="padding:6px 14px;border-radius:999px;border:1px solid rgba(56,189,248,0.48);background:rgba(14,165,233,0.18);color:#e0f2fe;font-size:13px;font-weight:600;cursor:pointer">🔊 播放声音</button>
        </div>
        ${notif.image_url ? `<img src="${escapeHtml(notif.image_url)}" style="max-width:100%;max-height:300px;object-fit:contain;${borderless ? 'border:none;background:transparent;' : 'border-radius:8px;border:1px solid #334155;'}" alt="预览图片">` : ''}
        <h2 style="font-size:24px;margin:0;color:#fff">${escapeHtml(notif.title || '霸屏通知')}</h2>
        <div style="font-size:15px;line-height:1.7;color:#e2e8f0;white-space:pre-wrap">${escapeHtml(notif.content || '')}</div>
        <div style="display:flex;gap:10px;flex-wrap:wrap;justify-content:${borderless ? 'center' : 'flex-end'};margin-top:6px">
          ${btns.map((b, i) => `<button type="button" class="preview-action-btn" style="padding:10px 24px;border-radius:999px;border:${i === 0 ? 'none' : '1px solid #475569'};background:${i === 0 ? 'linear-gradient(135deg,#2563eb,#4f46e5)' : '#1e293b'};color:#fff;font-weight:700;cursor:pointer">${escapeHtml(b)}</button>`).join('')}
        </div>
      </div>
    `;
    document.body.appendChild(overlay);
    const playPreviewAudio = () => {
      try {
        if (notif.audio_url) { new Audio(notif.audio_url).play().catch(() => {}); return; }
        if (window.speechSynthesis && typeof SpeechSynthesisUtterance === 'function') {
          window.speechSynthesis.cancel();
          const u = new SpeechSynthesisUtterance(`${notif.title || ''}。${notif.content || ''}`);
          u.lang = 'zh-CN';
          window.speechSynthesis.speak(u);
        }
      } catch (e) {}
    };
    overlay.querySelector('#previewSoundBtn').addEventListener('click', playPreviewAudio);
    overlay.querySelectorAll('.preview-action-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        try { if (window.speechSynthesis) window.speechSynthesis.cancel(); } catch (e) {}
        overlay.remove();
      });
    });
    if (notif.auto_play_audio !== false) playPreviewAudio();
  }

  function initNotificationControls() {
    const fileIn = document.getElementById('notifImgFileInput');
    const urlIn = document.getElementById('notifImgUrlInput');
    const audioFileIn = document.getElementById('notifAudioFileInput');
    const audioUrlIn = document.getElementById('notifAudioUrlInput');
    const prevWrap = document.getElementById('notifImgPreviewWrap');
    const prevImg = document.getElementById('notifImgPreview');
    const sendBtn = document.getElementById('btnSendNotif');
    const previewBtn = document.getElementById('btnPreviewNotif');
    const fillTestBtn = document.getElementById('btnFillTestNotif');
    const useTestImgBtn = document.getElementById('btnUseTestImg');
    const refBtn = document.getElementById('btnRefreshNotifs');

    const updateImagePreview = (src) => {
      const v = String(src || '').trim();
      if (v) {
        prevImg.src = v;
        prevWrap.style.display = 'block';
      } else {
        prevWrap.style.display = 'none';
      }
    };

    const fillTestPreset = () => {
      document.getElementById('notifTitleInput').value = '今日重点错题巩固提醒';
      document.getElementById('notifContentInput').value = '同学们请注意：请先完成当前单元的 8 道强化练习，有疑问的题目可随时点击右侧「咨询老师」选择对应题号进行答疑讲解。';
      urlIn.value = '/assets/notify-test-banner.svg';
      document.getElementById('notifBorderlessImg').checked = true;
      document.getElementById('notifAutoPlayAudio').checked = true;
      document.getElementById('notifButtonsInput').value = '我知道了,立即去练习';
      updateImagePreview('/assets/notify-test-banner.svg');
      showToast('已载入测试无边框图文与语音模板');
    };

    if (fillTestBtn) fillTestBtn.addEventListener('click', fillTestPreset);
    if (useTestImgBtn) {
      useTestImgBtn.addEventListener('click', () => {
        urlIn.value = '/assets/notify-test-banner.svg';
        updateImagePreview('/assets/notify-test-banner.svg');
      });
    }

    if (fileIn) {
      fileIn.addEventListener('change', () => {
        const file = fileIn.files && fileIn.files[0];
        if (!file) return;
        const reader = new FileReader();
        reader.onload = () => {
          urlIn.value = reader.result;
          updateImagePreview(reader.result);
        };
        reader.readAsDataURL(file);
      });
    }
    if (audioFileIn && audioUrlIn) {
      audioFileIn.addEventListener('change', () => {
        const file = audioFileIn.files && audioFileIn.files[0];
        if (!file) return;
        const reader = new FileReader();
        reader.onload = () => { audioUrlIn.value = reader.result; };
        reader.readAsDataURL(file);
      });
    }
    if (urlIn) {
      urlIn.addEventListener('input', () => updateImagePreview(urlIn.value));
    }
    if (prevImg) {
      prevImg.addEventListener('click', () => window.viewLightboxImage(prevImg.src, '霸屏通知图片预览'));
    }
    if (refBtn) refBtn.addEventListener('click', loadNotifications);

    if (previewBtn) {
      previewBtn.addEventListener('click', async () => {
        const form = collectNotifFormData();
        if (!form.title) form.title = '今日重点错题巩固提醒（测试画面）';
        if (!form.content) form.content = '这是一条霸屏通知测试画面：支持无边框图片、文字说明、声音播放按钮及学生交互按钮回传。';
        if (!form.image_url) form.image_url = '/assets/notify-test-banner.svg';
        try {
          const res = await fetch('/api/notifications/preview', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(form)
          });
          const data = await res.json();
          if (res.ok && data.launched) {
            showToast('✓ 已触发桌面端霸屏通知测试画面');
          } else if (res.ok && data.notification) {
            showBrowserFallbackPreview(data.notification);
          } else {
            throw new Error(data.error || '预览失败');
          }
        } catch (err) {
          alert('测试弹出失败: ' + err.message);
        }
      });
    }

    if (sendBtn) {
      sendBtn.addEventListener('click', async () => {
        const payload = collectNotifFormData();
        if (!payload.title) { alert('请填写通知标题'); return; }
        try {
          const res = await fetch('/api/notifications', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload)
          });
          if (!res.ok) throw new Error('推送失败');
          showToast('✓ 霸屏通知已推送至学生端');
          document.getElementById('notifTitleInput').value = '';
          document.getElementById('notifContentInput').value = '';
          loadNotifications();
        } catch (err) {
          alert('推送失败: ' + err.message);
        }
      });
    }
  }

  async function loadNotifications() {
    const box = document.getElementById('notifListContainer');
    if (!box) return;
    try {
      const res = await fetch('/api/notifications');
      if (!res.ok) return;
      const list = await res.json();
      if (!list.length) {
        box.innerHTML = '<div style="color:var(--text-muted);font-size:12.5px">暂无已推送的霸屏通知。</div>';
        return;
      }
      box.innerHTML = list.map(n => {
        const acks = Array.isArray(n.acks) ? n.acks : [];
        return `<div class="notif-card">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px">
            <div style="font-weight:700;font-size:13.5px">${escapeHtml(n.title)}</div>
            <div style="display:flex;gap:6px;align-items:center">
              <span class="badge ${n.status === 'active' ? 'badge-green' : 'badge-amber'}">${n.status === 'active' ? '生效中' : escapeHtml(n.status)}</span>
              ${n.status === 'active' ? `<button class="btn btn-xs btn-outline" onclick="window.cancelNotification('${escapeHtml(n.notification_id)}')">停止</button>` : ''}
              <button class="btn btn-xs btn-outline" onclick="window.deleteNotification('${escapeHtml(n.notification_id)}')">删除</button>
            </div>
          </div>
          <div style="font-size:12px;color:var(--text-secondary)">${escapeHtml(n.content || '无正文')}</div>
          <div style="font-size:11px;color:var(--text-muted)">目标: ${n.target_user_id ? maskAccount(n.target_user_id) : '全部学生'} · 发布于 ${fmtDateFull(n.created_at)}</div>
          ${n.image_url ? `<div><img src="${escapeHtml(n.image_url)}" onclick="window.viewLightboxImage(this.src,'通知图片')" style="max-height:70px;border-radius:6px;cursor:zoom-in;border:1px solid var(--border-subtle)" alt="通知图片"></div>` : ''}
          <div style="font-size:11.5px;font-weight:600;margin-top:4px">学生回传记录 (${acks.length})</div>
          ${acks.length ? acks.map(a => `<div class="notif-ack-item">
            <span><b>${escapeHtml(a.user_name || maskAccount(a.user_id))}</b> · 点击「${escapeHtml(a.action_taken || '确认')}」${a.reply_text ? ' · 回复: ' + escapeHtml(a.reply_text) : ''}</span>
            <span class="code" style="color:var(--text-muted)">${fmtHms(a.duration_ms || 0)}</span>
          </div>`).join('') : '<div style="font-size:11px;color:var(--text-muted)">等待学生查看并回传...</div>'}
        </div>`;
      }).join('');
    } catch (e) {}
  }

  window.cancelNotification = async function(id) {
    await fetch('/api/notifications/' + encodeURIComponent(id), {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'cancelled' })
    });
    loadNotifications();
  };

  window.deleteNotification = async function(id) {
    await fetch('/api/notifications/' + encodeURIComponent(id), { method: 'DELETE' });
    loadNotifications();
  };

})();
