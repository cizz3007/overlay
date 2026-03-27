const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('overlayAPI', {
  onEvent: (cb) => {
    const listener = (_e, payload) => cb(payload);
    ipcRenderer.on('stratum:event', listener);
    return () => {
      ipcRenderer.off('stratum:event', listener);
    };
  },
  setIgnore: (ignore) => ipcRenderer.invoke('overlay:set-ignore', ignore),
  setInputMode: (enabled) => ipcRenderer.invoke('overlay:set-input-mode', enabled),
  focusLastTarget: () => ipcRenderer.invoke('overlay:focus-last-target'),
  debugLog: (payload) => ipcRenderer.send('overlay:debug-log', payload),
});
