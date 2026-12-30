const { ipcRenderer } = require('electron');

let latestConsultPayload = null;
ipcRenderer.on('consult-payload', (_e, data) => {
  latestConsultPayload = data;
  try {
    window.__zyxConsultPayload = data;
    window.dispatchEvent(new CustomEvent('zyx:consultPayload', { detail: data }));
  } catch (e) {}
});

function normalizeFeedback(text) {
  const t = String(text || '').trim();
  if (/没学会|未学会|不懂|没看懂|没听懂|不会|confused|not_learned/i.test(t)) return '没学会';
  if (/学会了|已学会|懂了|看懂了|听懂了|learned|understood/i.test(t)) return '学会了';
  return t || '学会了';
}

const desktopBridge = {
  openLearningSystem(url) {
    ipcRenderer.send('open-learning-window', { url: url || 'https://zhiyouxue100.com/trot/member/student/index' });
  },
  submitConsultFeedback(payload = {}) {
    const data = typeof payload === 'string'
      ? { feedback: normalizeFeedback(payload) }
      : { ...payload, feedback: normalizeFeedback(payload.feedback || payload.result || payload.status) };
    ipcRenderer.send('consult-feedback-return', data);
  },
  returnToLearning(payload = {}) {
    ipcRenderer.send('consult-feedback-return', typeof payload === 'string' ? { feedback: normalizeFeedback(payload) } : payload);
  },
  getConsultPayload() {
    return latestConsultPayload || window.__zyxConsultPayload || null;
  }
};

window.zhiyouxueDesktop = desktopBridge;
window.__zyxBridge = desktopBridge;

// Support postMessage integration from remote aibx.zhiyouxuekeji.com pages
window.addEventListener('message', (event) => {
  const msg = event && event.data;
  if (!msg || typeof msg !== 'object') return;
  if (msg.type === 'ZYX_OPEN_LEARNING' || msg.action === 'openLearningSystem') {
    desktopBridge.openLearningSystem(msg.url);
  } else if (msg.type === 'ZYX_CONSULT_FEEDBACK' || msg.type === 'ZYX_RETURN_LEARNING' || msg.action === 'returnToLearning') {
    desktopBridge.submitConsultFeedback(msg);
  }
});

// Support CustomEvent integration
window.addEventListener('zyx:openLearning', (e) => {
  desktopBridge.openLearningSystem(e && e.detail && e.detail.url);
});
window.addEventListener('zyx:consultFeedback', (e) => {
  desktopBridge.submitConsultFeedback((e && e.detail) || {});
});
window.addEventListener('zyx:returnLearning', (e) => {
  desktopBridge.returnToLearning((e && e.detail) || {});
});

// The member/consult BrowserView does not use the telemetry preload, but its
// remote pages can still contain custom HTML5 video players. Install the
// browser-side fullscreen fallback there as well.
function injectBrowserFullscreenSupport() {
  if (!document.documentElement || window.__zyxBrowserFullscreenLoaded) return;
  try {
    const fs = require('fs');
    const path = require('path');
    const code = fs.readFileSync(path.join(__dirname, 'src', 'browser-fullscreen.js'), 'utf8');
    const script = document.createElement('script');
    script.textContent = code;
    document.documentElement.appendChild(script);
  } catch (e) {}
}

injectBrowserFullscreenSupport();
window.addEventListener('DOMContentLoaded', injectBrowserFullscreenSupport, { once: true });

// Automatic DOM click detection so member.html & consult.html work seamlessly
// even before explicit bridge calls are added on the remote page.
window.addEventListener('DOMContentLoaded', () => {
  document.addEventListener('click', (event) => {
    try {
      const target = event.target;
      const clickable = target && target.closest
        ? (target.closest('button, a, [role="button"], .btn, input[type="button"], input[type="submit"]') || target)
        : target;
      if (!clickable) return;

      const text = String(clickable.innerText || clickable.value || clickable.getAttribute && clickable.getAttribute('aria-label') || '').trim();
      const href = (clickable.getAttribute && clickable.getAttribute('href')) || '';
      const url = String(window.location.href || '').toLowerCase();

      // Step 2: Clicking "登录学习系统" on member.html opens Window 2 (zhiyouxue100)
      if (/登录学习系统|进入学习系统|打开学习系统|去学习|login.*learning|learning.*system|zhiyouxue100/i.test(text) || /zhiyouxue100\.com/i.test(href)) {
        if (/zhiyouxue100\.com/i.test(href)) event.preventDefault();
        desktopBridge.openLearningSystem(/zhiyouxue100\.com/i.test(href) ? href : undefined);
        return;
      }

      // Step 4: Clicking "学会了" / "没学会" on consult.html returns to Window 2 (zhiyouxue100)
      if (url.includes('consult') && /^(?:学会了|没学会|已学会|未学会|听懂了|没听懂|返回学习系统|返回学习|继续做题)/.test(text)) {
        desktopBridge.submitConsultFeedback({
          feedback: normalizeFeedback(text),
          source: 'consult_dom_click'
        });
      }
    } catch (e) {}
  }, true);
});
