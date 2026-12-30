const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('zyxTabs', {
  select(tab) {
    ipcRenderer.send('select-app-tab', tab);
  },
  navigate(url) {
    ipcRenderer.send('navigate-tab', url);
  },
  navigation(action) {
    ipcRenderer.send('tab-navigation', action);
  },
  onState(callback) {
    ipcRenderer.on('app-tab-selected', (_event, state) => callback(state));
  }
});
