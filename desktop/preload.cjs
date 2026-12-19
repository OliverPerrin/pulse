const { contextBridge, ipcRenderer } = require('electron');

const listen = channel => callback => { ipcRenderer.on(channel, (_event, value) => callback(value)); };

contextBridge.exposeInMainWorld('pulseDesktop', {
  openMainWindow: target => ipcRenderer.send('pulse:open-main', target),
  reportTrayStatus: status => ipcRenderer.send('pulse:tray-status', status),
  onNavigate: listen('pulse:navigate'),
  onSyncRequested: listen('pulse:sync'),
  onSurfaceVisibility: listen('pulse:surface-visibility'),
  onFullscreenChanged: listen('pulse:fullscreen-changed')
});
