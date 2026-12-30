const { ipcRenderer } = require('electron');

// Expose safe IPC to the page context
window.__trackerIPC = {
  send: (channel, data) => {
    try { ipcRenderer.send(channel, data); } catch (e) {}
  },
  invoke: (channel, data) => {
    try { return ipcRenderer.invoke(channel, data); } catch (e) { return Promise.reject(e); }
  },
  on: (channel, fn) => {
    try { ipcRenderer.on(channel, (e, ...args) => fn(...args)); } catch (e) {}
  }
};

// Inject at document-start so the XHR/fetch hooks see the RequireJS calls that
// populate the otherwise-empty dashboard shell. Keep a DOMContentLoaded
// fallback for navigations where Chromium has not created <html> yet.
let trackerInjected = false;
function injectTrackerScripts() {
  if (trackerInjected || !document.documentElement) return;
  if (!/^https?:/i.test(String(window.location && window.location.protocol || ''))) return;
  try {
    let fs = null;
    let path = null;
    try {
      fs = require('fs');
      path = require('path');
    } catch (e) {}

    if (fs && path) {
      try {
        const queueCode = fs.readFileSync(path.join(__dirname, 'src', 'queue.js'), 'utf8');
        injectScript(queueCode);
      } catch (e) {}
      try {
        const extractorCode = fs.readFileSync(path.join(__dirname, 'src', 'extractors.js'), 'utf8');
        injectScript(extractorCode);
      } catch (e) {}
      try {
        const trackerCode = fs.readFileSync(path.join(__dirname, 'src', 'tracker.js'), 'utf8');
        injectScript(trackerCode);
      } catch (e) {}
      try {
        const fullscreenCode = fs.readFileSync(path.join(__dirname, 'src', 'browser-fullscreen.js'), 'utf8');
        injectScript(fullscreenCode);
      } catch (e) {}
    }
  } catch (e) {}
  trackerInjected = true;
}

injectTrackerScripts();
window.addEventListener('DOMContentLoaded', injectTrackerScripts, { once: true });

function injectScript(code) {
  if (!code) return;
  try {
    const s = document.createElement('script');
    s.textContent = code;
    document.documentElement.appendChild(s);
  } catch (e) {}
}
