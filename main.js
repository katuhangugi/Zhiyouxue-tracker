/**
 * ZhiYouXue Tracker — Electron Main Process v4
 * Student desktop client — one-window browser-tab workflow:
 *   Tab 1: AIBX member/consult system
 *   Tab 2: zhiyouxue100 learning system + docked right-edge 咨询 window
 * Embedded telemetry API server + full-screen (霸屏) notification overlay.
 *
 * The administration console is intentionally not part of this process. It is
 * served separately as a browser-based admin website.
 */
const { app, BrowserWindow, BrowserView, ipcMain, session, net, screen } = require('electron');
const Module = require('module');
const path = require('path');
const fs = require('fs');
const http = require('http');
const https = require('https');
const crypto = require('crypto');

process.on('uncaughtException', (err) => {
  console.error('[MAIN uncaughtException]:', err);
});
process.on('unhandledRejection', (reason) => {
  console.error('[MAIN unhandledRejection]:', reason);
});

const MEMBER_URL = 'https://aibx.zhiyouxuekeji.com/index/stu/member.html';
const CONSULT_URL = 'https://aibx.zhiyouxuekeji.com/index/stu/consult.html';
const LEARNING_URL = 'https://zhiyouxue100.com/trot/member/student/index';
const SERVER_PORT = Number(process.env.ZYX_CLIENT_PORT || process.env.PORT || 3000);
// Match the compact consultation card dimensions ("窗口大小同黄框").
const PANEL_WIDTH = 343;
const PANEL_HEIGHT = 356;
const WINDOW_TOOLBAR_HEIGHT = 82;
const APP_ICON = path.join(__dirname, 'assets', 'zhiyouxue-icon.ico');

let memberWin = null;    // Single browser host window
let memberView = null;   // 答疑系统 BrowserView
let learningWin = null;  // Compatibility alias to memberWin while learning tab exists
let learningView = null; // 学习系统 BrowserView
let activeBrowserTab = 'member';
let htmlFullscreenView = null;
let htmlFullscreenOwnsWindow = false;
let panelWin = null;     // Right-edge 咨询 BrowserView inside the browser host
let panelTabWin = null;  // Collapsed side BrowserView inside the browser host
let panelCollapsed = false;
let notifyWin = null;    // Full-screen (霸屏) notification overlay
let appSession = null;
let cachedConfig = undefined;
let activeStudent = { user_id: null, user_name: null };
let activeConsultSession = null;
let activeNotificationId = null;
let activeNotificationData = null;
let notificationPollTimer = null;
let configWatchTimer = null;
let configMtimeMs = 0;

function getConfigPath() {
  // Client and admin apps use separate Electron userData directories so they
  // can run at the same time, but share one config file for tracking policy.
  const sharedDir = path.join(app.getPath('appData'), 'ZhiYouXue');
  const runtimePath = path.join(sharedDir, 'config.json');
  if (!fs.existsSync(runtimePath)) {
    try {
      fs.mkdirSync(sharedDir, { recursive: true });
      const bundledDefault = app.isPackaged
        ? path.join(process.resourcesPath, 'server', 'default-config.json')
        : path.join(__dirname, 'server', 'default-config.json');
      if (fs.existsSync(bundledDefault)) fs.copyFileSync(bundledDefault, runtimePath);
    } catch (e) {}
  }
  return runtimePath;
}

function readConfig() {
  if (cachedConfig !== undefined) return cachedConfig;
  const p = getConfigPath();
  if (!fs.existsSync(p)) {
    cachedConfig = null;
    return null;
  }
  try {
    cachedConfig = JSON.parse(fs.readFileSync(p, 'utf8'));
  } catch (e) {
    cachedConfig = null;
  }
  return cachedConfig;
}

function broadcastConfig(cfg) {
  [getMemberContents(), getLearningContents(), panelWin && panelWin.webContents]
    .filter((w, index, all) => w && all.indexOf(w) === index)
    .forEach(contents => {
      if (!contents.isDestroyed()) contents.send('config-updated', cfg);
    });
}

function startSharedConfigWatcher() {
  if (configWatchTimer) clearInterval(configWatchTimer);
  configWatchTimer = setInterval(() => {
    const configPath = getConfigPath();
    try {
      const stat = fs.statSync(configPath);
      if (stat.mtimeMs <= configMtimeMs) return;
      configMtimeMs = stat.mtimeMs;
      cachedConfig = JSON.parse(fs.readFileSync(configPath, 'utf8'));
      broadcastConfig(cachedConfig);
    } catch (e) {}
  }, 1500);
}

if (process.platform === 'win32') {
  app.setAppUserModelId('com.zhiyouxue.tracker');
}

try {
  const runtimeUserData = path.join(app.getPath('appData'), 'ZhiYouXueClient');
  fs.mkdirSync(runtimeUserData, { recursive: true });
  app.setPath('userData', runtimeUserData);
  app.setPath('cache', path.join(runtimeUserData, 'Cache'));
} catch (e) {}

app.disableHardwareAcceleration();
app.commandLine.appendSwitch('disable-gpu');
app.commandLine.appendSwitch('no-sandbox');
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
app.commandLine.appendSwitch('ignore-certificate-errors');
app.commandLine.appendSwitch('ignore-ssl-errors');
app.commandLine.appendSwitch('allow-running-insecure-content');
app.commandLine.appendSwitch('disable-web-security');
app.commandLine.appendSwitch('allow-insecure-localhost');

// Register custom protocol `zhiyouxue://` so remote pages can trigger window switches via URL navigation
try {
  app.setAsDefaultProtocolClient('zhiyouxue');
} catch (e) {}

// ── Embedded API Server ─────────────────────────────────────────────────────
function startEmbeddedServer() {
  try {
    if (app.isPackaged) {
      const appNodeModules = path.join(app.getAppPath(), 'node_modules');
      const nodePathEntries = (process.env.NODE_PATH || '')
        .split(path.delimiter)
        .filter(Boolean);
      if (!nodePathEntries.includes(appNodeModules)) {
        process.env.NODE_PATH = [appNodeModules, ...nodePathEntries].join(path.delimiter);
        Module._initPaths();
      }
    }

    const serverDir = app.isPackaged
      ? path.join(path.dirname(process.execPath), 'resources', 'server')
      : path.join(__dirname, 'server');

    const serverScript = path.join(serverDir, 'server.js');
    if (!fs.existsSync(serverScript)) {
      console.warn('[MAIN] server.js not found at:', serverScript);
      return;
    }

    process.env.ZYX_SERVER_DIR = serverDir;
    process.env.ZYX_CONFIG_PATH = getConfigPath();
    process.env.ZYX_SERVER_ROLE = 'client';
    process.env.PORT = String(SERVER_PORT);
    require(serverScript);
    console.log('[MAIN] Embedded server loaded OK');
  } catch (err) {
    console.error('[MAIN] Failed to load embedded server:', err.message, err.stack);
  }
}

// Local HTTP helper to talk directly to our embedded server
function localApiRequest(method, urlPath, bodyObj) {
  return new Promise((resolve) => {
    const body = bodyObj != null ? JSON.stringify(bodyObj) : null;
    const req = http.request({
      hostname: '127.0.0.1',
      port: SERVER_PORT,
      path: urlPath,
      method,
      headers: {
        'Content-Type': 'application/json',
        ...(body ? { 'Content-Length': Buffer.byteLength(body) } : {})
      }
    }, (res) => {
      let data = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { data += chunk; });
      res.on('end', () => {
        try {
          resolve({ ok: res.statusCode >= 200 && res.statusCode < 300, status: res.statusCode, data: JSON.parse(data) });
        } catch (e) {
          resolve({ ok: res.statusCode >= 200 && res.statusCode < 300, status: res.statusCode, raw: data });
        }
      });
    });
    req.on('error', (err) => resolve({ ok: false, error: err.message }));
    req.setTimeout(5000, () => { req.destroy(); resolve({ ok: false, error: 'timeout' }); });
    if (body) req.write(body);
    req.end();
  });
}

// Upload PNG buffer to https://aibx.zhiyouxuekeji.com/api/common/uploadTempImg
function uploadScreenshotBuffer(pngBuffer, filename = 'question.png') {
  return new Promise((resolve) => {
    try {
      const cfg = readConfig();
      const baseUrl = (cfg && cfg.forwarding && cfg.forwarding.base_url) || 'https://aibx.zhiyouxuekeji.com';
      const target = new URL('/api/common/uploadTempImg', `${baseUrl.replace(/\/+$/, '')}/`);
      const client = target.protocol === 'https:' ? https : http;
      const boundary = `----ZhiYouXueImg${Date.now().toString(16)}`;
      const prefix = Buffer.from(
        `--${boundary}\r\n` +
        `Content-Disposition: form-data; name="img"; filename="${filename}"\r\n` +
        `Content-Type: image/png\r\n\r\n`,
        'utf8'
      );
      const suffix = Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8');
      const body = Buffer.concat([prefix, pngBuffer, suffix]);

      const req = client.request(target, {
        method: 'POST',
        rejectUnauthorized: false,
        headers: {
          Accept: 'application/json',
          'Content-Type': `multipart/form-data; boundary=${boundary}`,
          'Content-Length': body.length,
          'User-Agent': 'ZhiYouXueClient/1.0'
        }
      }, (res) => {
        let raw = '';
        res.setEncoding('utf8');
        res.on('data', (c) => { raw += c; });
        res.on('end', () => {
          try {
            const parsed = JSON.parse(raw);
            resolve({
              ok: res.statusCode >= 200 && res.statusCode < 300 && String(parsed.code) === '200',
              imgkey: parsed.imgkey || null,
              data: parsed
            });
          } catch (e) {
            resolve({ ok: false, imgkey: null, raw });
          }
        });
      });
      req.on('error', (err) => resolve({ ok: false, imgkey: null, error: err.message }));
      req.setTimeout(8000, () => { req.destroy(); resolve({ ok: false, imgkey: null, error: 'timeout' }); });
      req.write(body);
      req.end();
    } catch (err) {
      resolve({ ok: false, imgkey: null, error: err.message });
    }
  });
}

function handleProtocolUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'zhiyouxue:') return;
    const action = (parsed.hostname || parsed.pathname || '').replace(/^\/+/, '').toLowerCase();
    if (action.includes('return-learning') || action.includes('learning')) {
      const feedback = parsed.searchParams.get('feedback') || '学会了';
      const eventId = parsed.searchParams.get('eventId') || undefined;
      returnToLearningWindow({ feedback, event_id: eventId, source: 'protocol_url' });
    } else if (action.includes('open-learning')) {
      const targetUrl = parsed.searchParams.get('url') || LEARNING_URL;
      openOrFocusLearningWindow(targetUrl);
    }
  } catch (e) {}
}

// ── Single-instance lock ────────────────────────────────────────────────────
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  console.warn('[MAIN] Another instance is already running.');
  app.quit();
} else {
  startEmbeddedServer();
  app.on('second-instance', (_event, argv) => {
    const protoArg = (argv || []).find(a => typeof a === 'string' && a.startsWith('zhiyouxue://'));
    if (protoArg) {
      handleProtocolUrl(protoArg);
      return;
    }
    const targetWin = learningWin && !learningWin.isDestroyed() ? learningWin : memberWin;
    if (targetWin && !targetWin.isDestroyed()) {
      if (targetWin.isMinimized()) targetWin.restore();
      targetWin.show();
      targetWin.focus();
    }
  });
}

app.on('certificate-error', (event, _wc, _url, _err, _cert, callback) => {
  event.preventDefault();
  callback(true);
});

// Expose window bridge to server.js so HTTP routes can drive Electron UI directly
global.__zyxWindowBridge = {
  openLearning: (url) => openOrFocusLearningWindow(url),
  returnToLearning: (payload) => returnToLearningWindow(payload),
  previewNotification: (notif) => showFullscreenNotification(notif),
  checkNotifications: () => pollPendingNotifications()
};

// ── Browser tab host: Member & Consult ──────────────────────────────────────
function getMemberContents() {
  return memberView && !memberView.webContents.isDestroyed() ? memberView.webContents : null;
}

function getLearningContents() {
  return learningView && !learningView.webContents.isDestroyed() ? learningView.webContents : null;
}

function getHostWindowForView(view) {
  if (view === memberView || view === learningView) return memberWin;
  return null;
}

function getActiveBrowserView() {
  return activeBrowserTab === 'learning' ? getLearningContents() : getMemberContents();
}

function sendWindowState(host, view, title) {
  if (!host || host.isDestroyed() || !host.webContents || host.webContents.isDestroyed()) return;
  if (view && view !== (activeBrowserTab === 'learning' ? learningView : memberView)) return;
  let url = '';
  try {
    if (view && !view.webContents.isDestroyed()) url = view.webContents.getURL() || '';
  } catch (e) {}
  host.webContents.send('browser-window-state', {
    title,
    url: /^https?:/i.test(url) ? url : '',
    activeTab: activeBrowserTab,
    tabs: { member: Boolean(memberView), learning: Boolean(learningView) }
  });
}

function sendAllWindowStates() {
  const view = activeBrowserTab === 'learning' ? learningView : memberView;
  sendWindowState(memberWin, view, activeBrowserTab === 'learning' ? '学习系统' : '答疑系统');
}

function layoutWindowView(host, view) {
  if (!host || host.isDestroyed()) return;
  if (!view || view.webContents.isDestroyed()) return;
  try {
    const bounds = host.getContentBounds();
    const top = view === htmlFullscreenView ? 0 : WINDOW_TOOLBAR_HEIGHT;
    view.setBounds({
      x: 0,
      y: top,
      width: Math.max(1, bounds.width),
      height: Math.max(1, bounds.height - top)
    });
  } catch (e) {}
}

function layoutAllWindowViews() {
  layoutWindowView(memberWin, activeBrowserTab === 'learning' ? learningView : memberView);
}

function activateBrowserTab(tab) {
  const nextTab = tab === 'learning' && learningView ? 'learning' : 'member';
  const nextView = nextTab === 'learning' ? learningView : memberView;
  if (!memberWin || memberWin.isDestroyed() || !nextView || nextView.webContents.isDestroyed()) return;

  activeBrowserTab = nextTab;
  try {
    for (const view of [memberView, learningView]) {
      if (view && view !== nextView && !view.webContents.isDestroyed()) {
        try { memberWin.removeBrowserView(view); } catch (e) {}
      }
    }
    memberWin.addBrowserView(nextView);
    layoutWindowView(memberWin, nextView);
  } catch (e) {
    console.warn('[MAIN] Failed to switch browser tab:', e.message);
  }

  if (nextTab === 'learning') {
    if (learningWin && !learningWin.isDestroyed()) {
      createPanelWindow();
      createPanelTabWindow();
      syncPanelToLearningWindow();
    }
  } else {
    if (panelWin && !panelWin.isDestroyed()) panelWin.hide();
    if (panelTabWin && !panelTabWin.isDestroyed()) panelTabWin.hide();
  }
  sendAllWindowStates();
}

function handleHtmlFullscreen(view, entering) {
  const host = getHostWindowForView(view);
  if (!host || host.isDestroyed()) return;

  if (entering) {
    htmlFullscreenView = view;
    try {
      htmlFullscreenOwnsWindow = !host.isFullScreen();
      if (htmlFullscreenOwnsWindow) host.setFullScreen(true);
    } catch (e) {}
    if (panelWin && !panelWin.isDestroyed()) panelWin.hide();
    if (panelTabWin && !panelTabWin.isDestroyed()) panelTabWin.hide();
    layoutWindowView(host, view);
    return;
  }

  if (htmlFullscreenView !== view) return;
  htmlFullscreenView = null;
  const shouldLeaveWindowFullscreen = htmlFullscreenOwnsWindow;
  htmlFullscreenOwnsWindow = false;
  if (shouldLeaveWindowFullscreen) {
    try {
      if (!host.isDestroyed() && host.isFullScreen()) host.setFullScreen(false);
    } catch (e) {}
  }
  // setFullScreen is asynchronous on Windows. Layout again after the host
  // window has returned to its normal content bounds.
  setTimeout(() => {
    layoutAllWindowViews();
    syncPanelToLearningWindow();
  }, 0);
}

function bindHtmlFullscreen(view) {
  if (!view || !view.webContents) return;
  view.webContents.on('enter-html-full-screen', () => handleHtmlFullscreen(view, true));
  view.webContents.on('leave-html-full-screen', () => handleHtmlFullscreen(view, false));
}

function createMemberView(initialUrl) {
  memberView = new BrowserView({
    webPreferences: {
      preload: path.join(__dirname, 'window1-preload.js'),
      session: appSession,
      contextIsolation: false,
      nodeIntegration: false,
      sandbox: false,
      javascript: true,
      webSecurity: false,
      allowRunningInsecureContent: true
    }
  });

  const contents = memberView.webContents;
  bindHtmlFullscreen(memberView);
  // Keep every site link inside this embedded browser tab. Returning `allow`
  // here would make Electron create a separate native popup window.
  contents.setWindowOpenHandler(({ url }) => {
    if (/zhiyouxue100\.com/i.test(url)) {
      openOrFocusLearningWindow(url);
    } else if (/^zhiyouxue:/i.test(url)) {
      handleProtocolUrl(url);
    } else if (/^https?:\/\//i.test(String(url || ''))) {
      contents.loadURL(url);
    }
    return { action: 'deny' };
  });

  contents.on('will-navigate', (event, url) => {
    if (/zhiyouxue100\.com/i.test(url)) {
      event.preventDefault();
      openOrFocusLearningWindow(url);
    } else if (/^zhiyouxue:/i.test(url)) {
      event.preventDefault();
      handleProtocolUrl(url);
    }
  });

  contents.on('will-redirect', (event, url) => {
    if (/zhiyouxue100\.com/i.test(url)) {
      event.preventDefault();
      openOrFocusLearningWindow(url);
    }
  });

  contents.on('did-finish-load', () => {
    sendWindowState(memberWin, memberView, '答疑系统');
    // Fallback for pages whose login button is rendered after DOMContentLoaded.
    contents.executeJavaScript(`(() => {
      if (window.__zyxLearningClickFallback) return true;
      window.__zyxLearningClickFallback = true;
      document.addEventListener('click', (event) => {
        const el = event.target && event.target.closest && event.target.closest('button,a,[role="button"],input[type="button"],input[type="submit"]');
        if (!el) return;
        const text = String(el.innerText || el.value || el.getAttribute('aria-label') || '').replace(/\\s+/g, '');
        const href = String(el.getAttribute('href') || '');
        if (/登录学习系统|进入学习系统|打开学习系统|去学习|login.*learning|learning.*system/i.test(text) || /zhiyouxue100\\.com/i.test(href)) {
          if (/zhiyouxue100\\.com/i.test(href)) event.preventDefault();
          window.zhiyouxueDesktop && window.zhiyouxueDesktop.openLearningSystem(href || undefined);
        }
      }, true);
      return true;
    })()`).catch(() => {});
  });

  contents.loadURL(initialUrl);
  return memberView;
}

function createMemberWindow(initialUrl = MEMBER_URL) {
  if (memberWin && !memberWin.isDestroyed()) {
    const contents = getMemberContents();
    if (initialUrl && contents && contents.getURL() !== initialUrl) contents.loadURL(initialUrl);
    activateBrowserTab('member');
    if (memberWin.isMinimized()) memberWin.restore();
    memberWin.show();
    memberWin.focus();
    return memberWin;
  }

  let winWidth = 1280;
  let winHeight = 860;
  try {
    const workArea = screen.getPrimaryDisplay().workAreaSize;
    winWidth = Math.min(1360, workArea.width);
    winHeight = Math.min(880, workArea.height);
  } catch (e) {}

  memberWin = new BrowserWindow({
    width: winWidth,
    height: winHeight,
    minWidth: 960,
    minHeight: 640,
    icon: APP_ICON,
    title: '智优学 · 答疑系统',
    autoHideMenuBar: true,
    show: true,
    backgroundColor: '#ffffff',
    webPreferences: {
      preload: path.join(__dirname, 'window-shell-preload.js'),
      session: appSession,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  });

  // Load the browser chrome first, then attach the remote AIBX page.
  let memberViewAttached = false;
  const attachMemberView = () => {
    if (memberViewAttached || !memberWin || memberWin.isDestroyed()) return;
    memberViewAttached = true;
    try {
      if (memberView && !memberView.webContents.isDestroyed()) {
        memberWin.addBrowserView(memberView);
        layoutWindowView(memberWin, memberView);
      }
    } catch (e) {
      console.error('[MAIN] Failed to attach Q&A BrowserView:', e.message);
    }
    sendWindowState(memberWin, memberView, '答疑系统');
  };

  memberWin.loadFile(path.join(__dirname, 'window-shell.html'));
  memberWin.webContents.once('did-finish-load', attachMemberView);
  memberWin.webContents.once('did-fail-load', attachMemberView);
  createMemberView(initialUrl);

  memberWin.on('closed', () => {
    closeSidePanelWindows();
    memberWin = null;
    learningWin = null;
    memberView = null;
    learningView = null;
    activeBrowserTab = 'member';
    htmlFullscreenView = null;
    htmlFullscreenOwnsWindow = false;
  });

  ['move', 'resize', 'show', 'restore', 'focus', 'enter-full-screen', 'leave-full-screen'].forEach(evt => {
    memberWin.on(evt, () => {
      layoutAllWindowViews();
      if (activeBrowserTab === 'learning') syncPanelToLearningWindow();
    });
  });

  return memberWin;
}

// ── Docked Side Panel Sync ──────────────────────────────────────────────────
function panelViewIsAttached(view) {
  if (!view || !memberWin || memberWin.isDestroyed()) return false;
  try { return memberWin.getBrowserViews().includes(view); } catch (e) { return false; }
}

function showPanelView(view) {
  if (!view || !memberWin || memberWin.isDestroyed() || view.webContents.isDestroyed()) return;
  try {
    const views = memberWin.getBrowserViews();
    // BrowserViews are painted in attach order. The learning page can be
    // attached again when switching tabs, which would otherwise cover the
    // right-side question keypad even though it is still attached.
    if (!views.includes(view)) {
      memberWin.addBrowserView(view);
    } else if (views[views.length - 1] !== view) {
      memberWin.removeBrowserView(view);
      memberWin.addBrowserView(view);
    }
    view.__zyxVisible = true;
  } catch (e) {}
}

function hidePanelView(view) {
  if (!view) return;
  try {
    if (panelViewIsAttached(view)) memberWin.removeBrowserView(view);
  } catch (e) {}
  view.__zyxVisible = false;
}

function destroyPanelView(view) {
  if (!view) return;
  hidePanelView(view);
  try {
    if (view.webContents && !view.webContents.isDestroyed()) view.webContents.destroy();
  } catch (e) {}
}

// Keep the existing panel code readable while giving BrowserView the small
// visibility API that the old child-window implementation used.
function preparePanelView(view) {
  view.isDestroyed = () => !view.webContents || view.webContents.isDestroyed();
  view.isVisible = () => panelViewIsAttached(view);
  view.showInactive = () => showPanelView(view);
  view.hide = () => hidePanelView(view);
  view.destroy = () => destroyPanelView(view);
  return view;
}

// ── Embedded Side Panel Sync ───────────────────────────────────────────────
function closeSidePanelWindows() {
  if (panelCollapseTimer) {
    clearTimeout(panelCollapseTimer);
    panelCollapseTimer = null;
  }
  for (const view of [panelWin, panelTabWin]) {
    if (view && !view.isDestroyed()) view.destroy();
  }
  panelWin = null;
  panelTabWin = null;
  panelCollapsed = false;
}

function syncPanelToLearningWindow() {
  if (!learningWin || learningWin.isDestroyed()) {
    if (panelWin && !panelWin.isDestroyed()) panelWin.hide();
    if (panelTabWin && !panelTabWin.isDestroyed()) panelTabWin.hide();
    return;
  }
  if (htmlFullscreenView) {
    if (panelWin && !panelWin.isDestroyed()) panelWin.hide();
    if (panelTabWin && !panelTabWin.isDestroyed()) panelTabWin.hide();
    return;
  }
  if (learningWin.isMinimized() || !learningWin.isVisible()) {
    if (panelWin && !panelWin.isDestroyed() && panelWin.isVisible()) panelWin.hide();
    if (panelTabWin && !panelTabWin.isDestroyed() && panelTabWin.isVisible()) panelTabWin.hide();
    return;
  }
  try {
    // BrowserView bounds are relative to the host content area, so the
    // consultation UI stays inside the same native window as the active tab.
    const b = learningWin.getContentBounds();
    const panelX = Math.max(0, b.width - PANEL_WIDTH - 10);
    const contentTop = WINDOW_TOOLBAR_HEIGHT + 36;
    const panelY = Math.round(contentTop + Math.max(0, (b.height - contentTop - PANEL_HEIGHT) * 0.4));
    const tabWidth = 34;
    const tabX = Math.max(0, b.width - tabWidth);
    if (panelWin && !panelWin.isDestroyed()) {
      panelWin.setBounds({
        x: Math.round(panelX),
        y: panelY,
        width: PANEL_WIDTH,
        height: PANEL_HEIGHT
      });
    }
    if (panelTabWin && !panelTabWin.isDestroyed()) {
      panelTabWin.setBounds({
        x: Math.round(tabX),
        y: Math.max(WINDOW_TOOLBAR_HEIGHT + 38, Math.round(b.height * 0.42)),
        width: tabWidth,
        height: 150
      });
    }
    if (!panelCollapsed) {
      if (panelTabWin && !panelTabWin.isDestroyed() && panelTabWin.isVisible()) panelTabWin.hide();
      // Always re-check the active panel here so it stays above the learning
      // BrowserView after tab changes or a navigation refresh.
      if (panelWin && !panelWin.isDestroyed()) showPanelView(panelWin);
    } else {
      if (panelWin && !panelWin.isDestroyed() && panelWin.isVisible()) panelWin.hide();
      if (panelTabWin && !panelTabWin.isDestroyed()) showPanelView(panelTabWin);
    }
  } catch (e) {}
}

let panelCollapseTimer = null;
function expandPanel() {
  if (panelCollapseTimer) clearTimeout(panelCollapseTimer);
  panelCollapsed = false;
  if (htmlFullscreenView || !learningWin || learningWin.isDestroyed()) return;
  syncPanelToLearningWindow();
}

function collapsePanelNow() {
  if (panelCollapseTimer) clearTimeout(panelCollapseTimer);
  panelCollapsed = true;
  if (panelWin && !panelWin.isDestroyed()) panelWin.hide();
  if (panelTabWin && !panelTabWin.isDestroyed() && learningWin && !learningWin.isDestroyed()) {
    syncPanelToLearningWindow();
  }
}

function createPanelWindow() {
  if (!learningWin || learningWin.isDestroyed()) return null;
  if (panelWin && !panelWin.isDestroyed()) {
    syncPanelToLearningWindow();
    return panelWin;
  }
  const pFile = path.join(__dirname, 'panel', 'panel.html');
  if (!fs.existsSync(pFile)) return null;

  panelWin = preparePanelView(new BrowserView({
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      session: appSession,
      contextIsolation: false,
      nodeIntegration: false,
      sandbox: false
    }
  }));
  panelWin.webContents.setBackgroundColor('#ffffff');
  panelWin.webContents.loadFile(pFile);
  panelWin.webContents.on('did-finish-load', () => {
    if (panelWin && !panelWin.isDestroyed()) {
      panelWin.webContents.send('panel-visibility-mode', { hoverOnly: false });
      syncPanelToLearningWindow();
    }
  });
  syncPanelToLearningWindow();
  return panelWin;
}

function createPanelTabWindow() {
  if (!learningWin || learningWin.isDestroyed()) return null;
  if (panelTabWin && !panelTabWin.isDestroyed()) {
    syncPanelToLearningWindow();
    return panelTabWin;
  }
  const tabFile = path.join(__dirname, 'panel', 'tab.html');
  if (!fs.existsSync(tabFile)) return null;
  panelTabWin = preparePanelView(new BrowserView({
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      session: appSession,
      contextIsolation: false,
      nodeIntegration: false,
      sandbox: false
    }
  }));
  panelTabWin.webContents.setBackgroundColor('#00000000');
  panelTabWin.webContents.loadFile(tabFile);
  syncPanelToLearningWindow();
  return panelTabWin;
}
// ── Tab 2: Learning system (zhiyouxue100) ───────────────────────────────────
function openOrFocusLearningWindow(targetUrl = LEARNING_URL) {
  if (!memberWin || memberWin.isDestroyed()) createMemberWindow(MEMBER_URL);
  if (!memberWin || memberWin.isDestroyed()) return null;

  if (learningWin && !learningWin.isDestroyed() && learningView && !learningView.webContents.isDestroyed()) {
    const contents = getLearningContents();
    if (targetUrl && contents && targetUrl !== LEARNING_URL && contents.getURL() !== targetUrl) {
      contents.loadURL(targetUrl);
    }
    activateBrowserTab('learning');
    if (memberWin.isMinimized()) memberWin.restore();
    memberWin.show();
    memberWin.focus();
    return memberWin;
  }

  // Both remote sites are BrowserViews inside the same browser host window.
  // Keep learningWin as a compatibility alias for the side-panel code.
  learningWin = memberWin;
  learningView = null;

  let isLoadingStudentPage = true;
  let pageLoadTimer = null;

  function clearPageLoadTimer() {
    if (pageLoadTimer) {
      clearTimeout(pageLoadTimer);
      pageLoadTimer = null;
    }
  }

  function statusPage(title, message, showRetry = false) {
    const retry = showRetry ? `<a class="button" href="${targetUrl}">重试连接</a>` : '';
    const html = `<!doctype html><html lang="zh"><head><meta charset="utf-8"><title>${title}</title>
      <style>
        body { margin:0; min-height:100vh; display:grid; place-items:center; background:#f8fafc; color:#0f172a; font:16px/1.5 system-ui, sans-serif; }
        main { width:min(560px,calc(100% - 48px)); padding:40px; text-align:center; background:#fff; border:1px solid #e2e8f0; border-radius:16px; }
        .button { display:inline-block; margin-top:24px; padding:10px 20px; border-radius:8px; background:#2563eb; color:#fff; text-decoration:none; font-weight:600; }
      </style></head><body><main><h1>${title}</h1><p>${message}</p>${retry}</main></body></html>`;
    return `data:text/html;base64,${Buffer.from(html).toString('base64')}`;
  }

  function showConnectionError(reason) {
    const contents = getLearningContents();
    if (!contents) return;
    isLoadingStudentPage = false;
    clearPageLoadTimer();
    const detail = reason ? ` (${reason})` : '';
    contents.loadURL(statusPage(
      '无法连接知优学100',
      `请检查网络连接后重试${detail}。`,
      true
    ));
  }

  learningView = new BrowserView({
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      session: appSession,
      contextIsolation: false,
      nodeIntegration: false,
      sandbox: false,
      javascript: true,
      webSecurity: false,
      allowRunningInsecureContent: true,
      // Keep HTML fullscreen from resizing the host window behind the
      // BrowserView; the handlers below manage the host fullscreen state.
      disableHtmlFullscreenWindowResize: true,
      experimentalFeatures: true
    }
  });
  const learningHost = memberWin;
  const contents = learningView.webContents;
  bindHtmlFullscreen(learningView);

  let learningViewAttached = false;
  const attachLearningView = () => {
    if (learningViewAttached || !learningHost || learningHost.isDestroyed()) return;
    learningViewAttached = true;
    try {
      if (learningView && !learningView.webContents.isDestroyed()) {
        learningHost.addBrowserView(learningView);
        layoutWindowView(learningHost, learningView);
      }
    } catch (e) {
      console.error('[MAIN] Failed to attach learning BrowserView:', e.message);
    }
    sendWindowState(learningHost, learningView, '学习系统');
  };

  // Keep links opened with target="_blank" inside the learning tab. The
  // learning site uses this pattern for pages such as queryVideos and grade;
  // allowing the request would create a separate Electron window.
  contents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(String(url || ''))) {
      contents.loadURL(url);
      return { action: 'deny' };
    }
    if (/^zhiyouxue:/i.test(String(url || ''))) {
      handleProtocolUrl(url);
      return { action: 'deny' };
    }
    return { action: 'deny' };
  });

  contents.on('did-fail-load', (_e, errorCode, errorDescription) => {
    if (errorCode !== -3 && isLoadingStudentPage) showConnectionError(errorDescription);
  });

  contents.on('did-finish-load', () => {
    try {
      const currentUrl = contents.getURL();
      if (/zhiyouxue100\.com/i.test(currentUrl)) {
        isLoadingStudentPage = false;
        clearPageLoadTimer();
      }
    } catch (e) {}
    sendWindowState(learningHost, learningView, '学习系统');
    injectBundle();
  });

  function getTrackerBundle() {
    if (getTrackerBundle.cached) return getTrackerBundle.cached;
    try {
      const qPath = path.join(__dirname, 'src', 'queue.js');
      const ePath = path.join(__dirname, 'src', 'extractors.js');
      const tPath = path.join(__dirname, 'src', 'tracker.js');
      const fPath = path.join(__dirname, 'src', 'browser-fullscreen.js');
      if (fs.existsSync(qPath) && fs.existsSync(ePath) && fs.existsSync(tPath)) {
        getTrackerBundle.cached = fs.readFileSync(qPath, 'utf8') + '\n' +
          fs.readFileSync(ePath, 'utf8') + '\n' +
          fs.readFileSync(tPath, 'utf8') + '\n' +
          (fs.existsSync(fPath) ? fs.readFileSync(fPath, 'utf8') : '');
        return getTrackerBundle.cached;
      }
    } catch (e) {}
    return null;
  }

  function injectBundle() {
    const learningContents = getLearningContents();
    if (!learningContents) return;
    const bundle = getTrackerBundle();
    if (!bundle) return;
    learningContents.executeJavaScript('Boolean(window.__zyxTrackerLoaded)')
      .then((alreadyLoaded) => alreadyLoaded ? null : learningContents.executeJavaScript(bundle))
      .catch(() => {});
  }

  contents.on('dom-ready', () => injectBundle());
  contents.on('did-navigate-in-page', (_e, url) => {
    sendWindowState(learningHost, learningView, '学习系统');
    injectTrackerContext(url);
    injectBundle();
  });
  contents.on('did-navigate', (_e, url) => {
    sendWindowState(learningHost, learningView, '学习系统');
    injectTrackerContext(url);
    injectBundle();
  });

  contents.loadURL(targetUrl);
  pageLoadTimer = setTimeout(() => {
    if (isLoadingStudentPage) showConnectionError('connection timed out');
  }, 15000);

  attachLearningView();
  activateBrowserTab('learning');
  if (memberWin.isMinimized()) memberWin.restore();
  memberWin.show();
  memberWin.focus();
  createPanelWindow();
  createPanelTabWindow();
  syncPanelToLearningWindow();
  return learningHost;
}

function injectTrackerContext(url) {
  if (!learningWin || learningWin.isDestroyed()) return;
  try {
    const safeUrl = JSON.stringify(url);
    const contextScript = [
      '(function(url) {',
      '  window.__zyxContext = {};',
      '  var lower = String(url || "").toLowerCase();',
      '  if (/(?:sqtraining|summer[_-]?training|summer|暑期)/i.test(lower)) window.__zyxContext.module = "summer_training";',
      '  else if (/(?:qjtraining|strong[_-]?foundation|intensive|qiangji|强基|专项)/i.test(lower)) window.__zyxContext.module = "training";',
      '  else if (/(?:sync[_-]?training|tongbu|同步)/i.test(lower)) window.__zyxContext.module = "sync_training";',
      '  else if (/(?:zntraining|intelligent[_-]?training|智能训练)/i.test(lower)) window.__zyxContext.module = "intelligent_training";',
      '  if (url.includes("/wrongbook/")) window.__zyxContext.module = "wrong_book";',
      '  if (url.includes("/mission/") || url.includes("/task/")) window.__zyxContext.mode = "task";',
      '  var sub = url.match(/\\/(0[1-9][0-9])(?:\\/|$)/) || url.match(/(?:subject(?:Id|_id)?|sub(?:ject)?[_-]?id)[=\\/_-](0[1-9][0-9])(?:[^0-9]|$)/i);',
      '  if (sub) {',
      '    window.__zyxContext.subject_id = sub[1] || sub[2];',
      '    var subjectNames = {"010":"Chinese","020":"Mathematics","030":"English","040":"Science","050":"Physics","060":"Chemistry","070":"Biology","080":"Geography","090":"Politics","100":"History"};',
      '    window.__zyxContext.subject_name = subjectNames[window.__zyxContext.subject_id] || null;',
      '  }',
      '  var cid = url.match(/challenge[\\/?=_-]([a-f0-9]{16,})/i);',
      '  if (cid) window.__zyxContext.challenge_id = cid[1];',
      '})(' + safeUrl + ');'
    ].join('\n');
    const contents = getLearningContents();
    if (contents) contents.executeJavaScript(contextScript).catch(() => {});
  } catch (e) {}
}

// ── Return from Consult tab -> Learning tab ─────────────────────────────────
async function returnToLearningWindow(payload = {}) {
  const feedback = payload.feedback || '学会了';
  const durationMs = payload.durationMs != null
    ? Number(payload.durationMs)
    : (activeConsultSession ? Math.max(0, Date.now() - activeConsultSession.startedAt) : null);
  const eventId = payload.event_id || (activeConsultSession && activeConsultSession.event_id) || null;
  const userId = payload.user_id || (activeConsultSession && activeConsultSession.user_id) || activeStudent.user_id || null;
  const questionId = payload.question_id || (activeConsultSession && activeConsultSession.question_id) || null;

  await localApiRequest('POST', '/api/explain-feedback', {
    event_id: eventId,
    user_id: userId,
    question_id: questionId,
    feedback,
    consult_duration_ms: durationMs
  });

  activeConsultSession = null;

  // Keep both embedded browser tabs alive and focus the already-loaded learning tab.
  openOrFocusLearningWindow();
  if (panelWin && !panelWin.isDestroyed()) {
    panelWin.webContents.send('consult-feedback-done', { feedback, consult_duration_ms: durationMs });
  }
  return { ok: true, feedback, consult_duration_ms: durationMs };
}

// ── Full-screen Notification Overlay (霸屏通知) ─────────────────────────────
function resolveNotificationAssetUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return rawUrl;
  const trimmed = rawUrl.trim();
  if (trimmed.startsWith('/')) {
    return `http://127.0.0.1:${SERVER_PORT}${trimmed}`;
  }
  return trimmed;
}

function showFullscreenNotification(notif) {
  if (!notif || !notif.notification_id) return;
  if (notifyWin && !notifyWin.isDestroyed()) {
    if (activeNotificationId === notif.notification_id) return;
    notifyWin.close();
  }
  activeNotificationId = notif.notification_id;

  const resolvedNotif = {
    ...notif,
    image_url: resolveNotificationAssetUrl(notif.image_url),
    audio_url: resolveNotificationAssetUrl(notif.audio_url)
  };
  activeNotificationData = resolvedNotif;

  const display = screen.getPrimaryDisplay();
  const bounds = display.bounds;

  notifyWin = new BrowserWindow({
    x: bounds.x,
    y: bounds.y,
    width: bounds.width,
    height: bounds.height,
    frame: false,
    transparent: false,
    alwaysOnTop: true,
    skipTaskbar: false,
    resizable: false,
    movable: false,
    backgroundColor: '#020617',
    webPreferences: {
      nodeIntegration: true,
      contextIsolation: false
    }
  });

  notifyWin.setAlwaysOnTop(true, 'screen-saver');
  notifyWin.loadFile(path.join(__dirname, 'notify-overlay.html'));
  notifyWin.webContents.once('did-finish-load', () => {
    if (notifyWin && !notifyWin.isDestroyed()) {
      notifyWin.webContents.send('notification-data', resolvedNotif);
    }
  });
  notifyWin.on('closed', () => {
    notifyWin = null;
    activeNotificationId = null;
    activeNotificationData = null;
  });
}

async function pollPendingNotifications() {
  if (notifyWin && !notifyWin.isDestroyed()) return;
  const qs = activeStudent.user_id ? `?user_id=${encodeURIComponent(activeStudent.user_id)}` : '';
  const res = await localApiRequest('GET', `/api/notifications/pending${qs}`);
  if (res.ok && res.data && Array.isArray(res.data.notifications) && res.data.notifications.length) {
    showFullscreenNotification(res.data.notifications[0]);
  }
}

function startNotificationPolling() {
  if (notificationPollTimer) clearInterval(notificationPollTimer);
  notificationPollTimer = setInterval(pollPendingNotifications, 5000);
}

// ── App Ready & IPC ─────────────────────────────────────────────────────────
app.whenReady().then(async () => {
  appSession = session.fromPartition('persist:zhiyouxue', { cache: true });

  appSession.setPermissionRequestHandler((_webContents, permission, callback) => {
    callback(permission === 'media');
  });

  appSession.webRequest.onHeadersReceived((details, callback) => {
    const headers = details.responseHeaders || {};
    delete headers['content-security-policy'];
    delete headers['content-security-policy-report-only'];
    delete headers['x-frame-options'];
    delete headers['Content-Security-Policy'];
    delete headers['Content-Security-Policy-Report-Only'];
    callback({ responseHeaders: headers });
  });

  // Step 1 of startup order: open the member tab at member.html
  if (process.env.ZYX_DIRECT_LEARNING === '1') {
    openOrFocusLearningWindow(LEARNING_URL);
  } else {
    createMemberWindow(MEMBER_URL);
  }

  startNotificationPolling();
  startSharedConfigWatcher();

  ipcMain.handle('get-config', () => readConfig());

  ipcMain.handle('save-config', (_e, cfg) => {
    const p = getConfigPath();
    fs.writeFileSync(p, JSON.stringify(cfg, null, 2));
    cachedConfig = cfg;
    broadcastConfig(cfg);
    return true;
  });

  function getServerEndpoints() {
    let api = `http://127.0.0.1:${SERVER_PORT}/api/ingest`;
    let explain = `http://127.0.0.1:${SERVER_PORT}/api/explain-request`;
    const cfg = readConfig();
    if (cfg) {
      if (cfg.api_url) api = cfg.api_url;
      if (cfg.explain_url) explain = cfg.explain_url;
    }
    return { api, explain };
  }

  ipcMain.on('ingest-event', (_event, payload) => {
    try {
      if (payload && payload.user_id) {
        activeStudent = {
          user_id: payload.user_id,
          user_name: payload.user_name || activeStudent.user_name
        };
      }
      const { api } = getServerEndpoints();
      const body = JSON.stringify({ events: [payload] });
      const req = net.request({ method: 'POST', url: api });
      req.setHeader('Content-Type', 'application/json');
      req.write(body);
      req.end();
    } catch (e) {}
  });

  ipcMain.on('ingest-explain', (_event, payload) => {
    try {
      const { explain } = getServerEndpoints();
      const body = JSON.stringify(payload);
      const req = net.request({ method: 'POST', url: explain });
      req.setHeader('Content-Type', 'application/json');
      req.write(body);
      req.end();
    } catch (e) {}
  });

  ipcMain.on('active-user-changed', (_event, user) => {
    if (user && user.user_id) {
      activeStudent = {
        user_id: user.user_id,
        user_name: user.user_name || activeStudent.user_name
      };
    }
  });

  ipcMain.handle('probe-site', async () => {
    return new Promise((resolve) => {
      const req = net.request({ method: 'HEAD', url: 'https://zhiyouxue100.com', session: appSession });
      const timer = setTimeout(() => { try { req.abort(); } catch {} resolve({ ok: false, reason: 'timeout' }); }, 6000);
      req.on('response', (res) => { clearTimeout(timer); resolve({ ok: res.statusCode < 500, status: res.statusCode }); });
      req.on('error', (err) => { clearTimeout(timer); resolve({ ok: false, reason: err.message }); });
      req.end();
    });
  });

  // Relay question & grading status to right-edge docked side panel
  ipcMain.on('panel-questions-updated', (_event, payload) => {
    if (panelWin && !panelWin.isDestroyed()) panelWin.webContents.send('panel-questions-updated', payload);
  });

  ipcMain.on('assessment-result', (_event, payload) => {
    if (panelWin && !panelWin.isDestroyed()) panelWin.webContents.send('assessment-result', payload);
  });

  ipcMain.on('explain-request', (_event, payload) => {
    const learningContents = getLearningContents();
    if (learningContents) learningContents.send('incoming-explain-request', payload);
  });

  // Member tab -> Learning tab trigger ("登录学习系统")
  ipcMain.on('open-learning-window', (_event, payload) => {
    openOrFocusLearningWindow((payload && payload.url) || LEARNING_URL);
  });

  ipcMain.on('browser-tab-switch', (event, tab) => {
    if (event.sender === memberWin?.webContents) activateBrowserTab(tab);
  });

  ipcMain.on('browser-window-navigate', (event, url) => {
    const target = String(url || '').trim();
    if (!/^https?:\/\//i.test(target)) return;
    const contents = event.sender === memberWin?.webContents ? getActiveBrowserView() : null;
    if (contents) contents.loadURL(target);
  });

  ipcMain.on('browser-window-navigation', (event, action) => {
    const contents = event.sender === memberWin?.webContents ? getActiveBrowserView() : null;
    if (!contents) return;
    if (action === 'back' && contents.canGoBack()) contents.goBack();
    else if (action === 'forward' && contents.canGoForward()) contents.goForward();
    else if (action === 'reload') contents.reload();
  });

  // Panel "讲解页" button
  ipcMain.on('focus-consult-window', () => {
    createMemberWindow(CONSULT_URL);
  });

  ipcMain.on('panel-tab-enter', expandPanel);
  ipcMain.on('panel-tab-click', expandPanel);
  ipcMain.on('panel-tab-leave', () => {});
  ipcMain.on('panel-enter', () => { if (panelCollapseTimer) clearTimeout(panelCollapseTimer); });
  ipcMain.on('panel-leave', () => {});
  ipcMain.on('panel-collapse', collapsePanelNow);

  // Step 3: Side panel clicked 【获得帮助】 -> capture screenshot, upload, record & jump to the member tab consult.html
  ipcMain.handle('panel-get-help', async (event, reqData = {}) => {
    if (event.sender !== panelWin?.webContents || !learningWin || learningWin.isDestroyed()) {
      return { ok: false, error: 'Question help is available only from the learning system.' };
    }
    if (panelCollapseTimer) clearTimeout(panelCollapseTimer);
    const qNum = Number(reqData.questionNumber) || 1;
    let capturedMeta = {
      question_number: qNum,
      question_id: reqData.question_id || `q-${qNum}`,
      question_content: null,
      answers: [],
      user_id: activeStudent.user_id,
      user_name: activeStudent.user_name,
      module: null,
      mode: 'autonomous',
      subject_id: null,
      subject_name: null,
      book_id: null,
      book_name: null,
      unit_id: null,
      unit_name: null,
      challenge_id: reqData.challenge_id || null,
      rect: null
    };
    let pngBuffer = null;
    let screenshotDataUrl = null;

    const learningContents = getLearningContents();
    if (!learningContents) {
      return { ok: false, error: 'The learning system is not open.' };
    }
    try {
      const meta = await learningContents.executeJavaScript(
        `(typeof window.__zyxGetQuestionForCapture === 'function') ? window.__zyxGetQuestionForCapture(${qNum}) : null`
      );
      if (meta) capturedMeta = { ...capturedMeta, ...meta };
      await new Promise(r => setTimeout(r, 150));
      const captureRect = capturedMeta.rect && capturedMeta.rect.width > 10 && capturedMeta.rect.height > 10
        ? capturedMeta.rect
        : undefined;
      if (!captureRect) throw new Error(`Question ${qNum} element was not found; refusing full-page capture`);
      const img = await learningContents.capturePage(captureRect);
      pngBuffer = img.toPNG();
      screenshotDataUrl = `data:image/png;base64,${pngBuffer.toString('base64')}`;
    } catch (err) {
      console.warn('[MAIN] Question screenshot capture error:', err.message);
    }

    if (!pngBuffer || pngBuffer.length === 0) {
      return { ok: false, error: `Question ${qNum} screenshot could not be isolated.` };
    }

    let imgkey = null;
    if (pngBuffer && pngBuffer.length > 0) {
      const uploadRes = await uploadScreenshotBuffer(pngBuffer, `question-${qNum}.png`);
      imgkey = uploadRes.imgkey || null;
    }

    const eventId = crypto.randomUUID();
    const userId = capturedMeta.user_id || activeStudent.user_id;
    const explainBody = {
      event_id: eventId,
      event_type: 'explain_requested',
      user_id: userId,
      user_name: capturedMeta.user_name || activeStudent.user_name,
      challenge_id: capturedMeta.challenge_id,
      question_id: capturedMeta.question_id,
      question_number: qNum,
      source: 'side_panel',
      question_content: capturedMeta.question_content,
      screenshot_data: screenshotDataUrl,
      imgkey,
      answers: capturedMeta.answers || [],
      user_answer: reqData.user_answer || [],
      correct_answer: reqData.correct_answer || [],
      is_correct: reqData.is_correct ?? null,
      time_on_question_ms: reqData.time_on_question_ms ?? null,
      module: capturedMeta.module,
      mode: capturedMeta.mode || 'autonomous',
      subject_id: capturedMeta.subject_id,
      subject_name: capturedMeta.subject_name,
      book_id: capturedMeta.book_id,
      book_name: capturedMeta.book_name,
      unit_id: capturedMeta.unit_id,
      unit_name: capturedMeta.unit_name,
      occurred_at: new Date().toISOString()
    };

    if (userId) {
      await localApiRequest('POST', '/api/explain-request', explainBody);
    }

    activeConsultSession = {
      event_id: eventId,
      user_id: userId,
      question_number: qNum,
      question_id: capturedMeta.question_id,
      startedAt: Date.now()
    };

    const params = new URLSearchParams();
    if (imgkey) params.set('imgkey', imgkey);
    params.set('questionNum', String(qNum));
    if (capturedMeta.question_id) params.set('questionId', String(capturedMeta.question_id));
    if (capturedMeta.subject_name) params.set('subject', String(capturedMeta.subject_name));
    if (capturedMeta.book_name) params.set('bookName', String(capturedMeta.book_name));
    if (capturedMeta.unit_name) params.set('chapter', String(capturedMeta.unit_name));
    if (userId) params.set('account', String(userId));
    if (capturedMeta.user_name) params.set('userName', String(capturedMeta.user_name));
    params.set('eventId', eventId);

    const consultTarget = `${CONSULT_URL}?${params.toString()}`;
    const win1 = createMemberWindow(consultTarget);
    if (panelWin && !panelWin.isDestroyed()) panelWin.hide();
    if (panelTabWin && !panelTabWin.isDestroyed()) panelTabWin.hide();
    const consultPayload = {
      event_id: eventId,
      imgkey,
      screenshot_data: screenshotDataUrl,
      question_number: qNum,
      question_id: capturedMeta.question_id,
      question_content: capturedMeta.question_content,
      subject_name: capturedMeta.subject_name,
      book_name: capturedMeta.book_name,
      unit_name: capturedMeta.unit_name,
      user_id: userId,
      user_name: capturedMeta.user_name
    };
    const memberContents = getMemberContents();
    if (memberContents) {
      memberContents.once('did-finish-load', () => {
        if (!memberContents.isDestroyed()) {
          memberContents.send('consult-payload', consultPayload);
          memberContents.executeJavaScript(
            `window.__zyxConsultPayload = ${JSON.stringify(consultPayload)}; window.dispatchEvent(new CustomEvent('zyx:consultPayload', { detail: window.__zyxConsultPayload }));`
          ).catch(() => {});
        }
      });
    }

    return { ok: true, event_id: eventId, imgkey, questionNumber: qNum };
  });

  // Step 4: Feedback received on consult.html ("学会了" / "没学会") -> return to the learning tab
  ipcMain.on('consult-feedback-return', async (_event, payload) => {
    await returnToLearningWindow(payload || {});
  });

  // Sheet 11: Full-screen notification pull + acknowledgement
  ipcMain.handle('get-active-notification', () => activeNotificationData);

  ipcMain.on('notification-ack', async (_event, ackData) => {
    if (!ackData || !ackData.notification_id) return;
    const isPreview = Boolean(ackData.is_preview) || String(ackData.notification_id).startsWith('preview_');
    if (!isPreview) {
      await localApiRequest('POST', `/api/notifications/${encodeURIComponent(ackData.notification_id)}/ack`, {
        user_id: activeStudent.user_id || 'unknown',
        user_name: activeStudent.user_name || null,
        action_taken: ackData.action_taken,
        reply_text: ackData.reply_text,
        displayed_at: ackData.displayed_at,
        duration_ms: ackData.duration_ms
      });
    }
    if (notifyWin && !notifyWin.isDestroyed()) {
      notifyWin.close();
    }
  });
});

app.on('window-all-closed', () => {
  if (notificationPollTimer) clearInterval(notificationPollTimer);
  if (configWatchTimer) clearInterval(configWatchTimer);
  closeSidePanelWindows();
  app.quit();
});

app.on('before-quit', () => {
  // The 咨询 window is auxiliary UI and must never outlive the desktop app.
  closeSidePanelWindows();
  if (notifyWin && !notifyWin.isDestroyed()) {
    try { notifyWin.destroy(); } catch (e) {}
  }
});

app.on('activate', () => {
  if (!memberWin && !learningWin) createMemberWindow(MEMBER_URL);
});
