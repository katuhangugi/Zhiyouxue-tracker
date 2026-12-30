(function () {
  let currentChallenge = null;
  let currentQuestions = defaultQuestions(8);
  let selectedIdx = null;
  let sentSet = new Set();

  function defaultQuestions(count) {
    const arr = [];
    for (let i = 1; i <= count; i++) {
      arr.push({ number: i, question_id: `q-${i}`, is_correct: null });
    }
    return arr;
  }

  function updateContext(payload) {
    const bar = document.getElementById('contextBar');
    if (!bar) return;
    const parts = [payload.subject_name, payload.book_name, payload.unit_name].filter(Boolean);
    if (parts.length) {
      bar.title = parts.join(' · ');
    }
  }

  function renderStats(questions) {
    const stats = document.getElementById('stats');
    const graded = questions.some(q => q.is_correct === true || q.is_correct === false);
    if (!graded) {
      stats.innerHTML = '';
      return;
    }
    const correct = questions.filter(q => q.is_correct === true).length;
    const wrong = questions.filter(q => q.is_correct === false).length;
    stats.innerHTML = `
      <div class="stat-chip correct">
        <span class="val">${correct}</span>
        <span class="lbl">正确</span>
      </div>
      <div class="stat-chip wrong">
        <span class="val">${wrong}</span>
        <span class="lbl">错题</span>
      </div>
    `;
  }

  function updateSelectedUI() {
    const btn = document.getElementById('btnGetHelp');
    if (selectedIdx == null || !currentQuestions[selectedIdx]) {
      btn.disabled = true;
      btn.textContent = '开始咨询';
    } else {
      btn.disabled = false;
      btn.textContent = '开始咨询';
    }
  }

  function renderGrid(questions) {
    const grid = document.getElementById('grid');
    grid.innerHTML = '';
    questions.forEach((q, idx) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.setAttribute('aria-label', `选择第 ${q.number || (idx + 1)} 题`);
      let cls = 'num';
      if (q.is_correct === true) cls += ' correct';
      else if (q.is_correct === false) cls += ' wrong';
      if (selectedIdx === idx) cls += ' selected';
      if (sentSet.has(idx)) cls += ' sent';
      btn.className = cls;
      btn.textContent = q.number || (idx + 1);
      btn.dataset.idx = idx;
      btn.addEventListener('click', () => {
        selectedIdx = idx;
        renderGrid(currentQuestions);
        updateSelectedUI();
      });
      grid.appendChild(btn);
    });
    updateSelectedUI();
  }

  function showStatus(msg) {
    const el = document.getElementById('status');
    if (!el) return;
    if (!msg) {
      el.textContent = '';
      el.classList.remove('visible');
    } else {
      el.textContent = msg;
      el.classList.add('visible');
    }
  }

  document.getElementById('btnGetHelp').addEventListener('click', async () => {
    if (selectedIdx == null || !currentQuestions[selectedIdx]) return;
    const q = currentQuestions[selectedIdx];
    const qNum = q.number || (selectedIdx + 1);
    const btn = document.getElementById('btnGetHelp');
    showStatus('');
    btn.disabled = true;
    btn.textContent = '正在截图上传...';
    try {
      if (window.__trackerIPC && window.__trackerIPC.invoke) {
        const res = await window.__trackerIPC.invoke('panel-get-help', {
          questionNumber: qNum,
          question_id: q.question_id,
          challenge_id: currentChallenge,
          is_correct: q.is_correct,
          time_on_question_ms: q.time_ms
        });
        if (res && res.ok) {
          sentSet.add(selectedIdx);
          renderGrid(currentQuestions);
        } else {
          showStatus((res && res.error) || '未检测到题目区域，请在做题页面再试');
        }
      } else if (window.__trackerIPC && window.__trackerIPC.send) {
        window.__trackerIPC.send('panel-get-help', { questionNumber: qNum, question_id: q.question_id });
      }
    } catch (err) {
      console.error('[咨询老师] request failed:', err);
      showStatus('请求失败，请重试');
    } finally {
      updateSelectedUI();
    }
  });

  const focusBtn = document.getElementById('btnFocusConsult');
  if (focusBtn) focusBtn.addEventListener('click', () => {
    if (window.__trackerIPC && window.__trackerIPC.send) {
      window.__trackerIPC.send('focus-consult-window');
    }
  });

  if (window.__trackerIPC && window.__trackerIPC.on) {
    window.__trackerIPC.on('panel-questions-updated', (payload) => {
      if (!payload || !Array.isArray(payload.questions) || !payload.questions.length) return;
      currentChallenge = payload.challenge_id || currentChallenge;
      currentQuestions = payload.questions;
      if (selectedIdx != null && selectedIdx >= currentQuestions.length) selectedIdx = null;
      updateContext(payload);
      renderStats(currentQuestions);
      renderGrid(currentQuestions);
    });

    window.__trackerIPC.on('assessment-result', (payload) => {
      if (!payload || !Array.isArray(payload.questions) || !payload.questions.length) return;
      currentChallenge = payload.challenge_id || currentChallenge;
      currentQuestions = payload.questions;
      sentSet = new Set();
      selectedIdx = null;
      updateContext(payload);
      renderStats(currentQuestions);
      renderGrid(currentQuestions);
    });

    window.__trackerIPC.on('consult-feedback-done', (payload) => {
      // Feedback is handled by the learning page; the side tab remains silent.
    });
  }

  renderGrid(currentQuestions);
})();
