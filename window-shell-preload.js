const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('zyxWindow', {
  navigate(url) {
    ipcRenderer.send('browser-window-navigate', String(url || ''));
  },
  navigation(action) {
    ipcRenderer.send('browser-window-navigation', action);
  },
  switchTab(tab) {
    ipcRenderer.send('browser-tab-switch', tab === 'learning' ? 'learning' : 'member');
  },
  onState(callback) {
    ipcRenderer.on('browser-window-state', (_event, state) => callback(state));
  }
});