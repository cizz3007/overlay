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
  window: {
    setContentSize: (size) => ipcRenderer.invoke('window:set-content-size', size),
  },
  screenColor: {
    isReady: () => ipcRenderer.invoke('dxgi-color:is-ready'),
    listDisplays: () => ipcRenderer.invoke('dxgi-color:list-displays'),
    sampleClientPoint: (point) => ipcRenderer.invoke('dxgi-color:sample-client-point', point),
    samplePoint: (point) => ipcRenderer.invoke('dxgi-color:sample-point', point),
    sampleClientAverageColor: (region) => ipcRenderer.invoke('dxgi-color:sample-client-average-color', region),
    sampleAverageColor: (region) => ipcRenderer.invoke('dxgi-color:sample-average-color', region),
    captureClientRegionRaw: (region) => ipcRenderer.invoke('dxgi-color:capture-client-region-raw', region),
    captureRegionRaw: (region) => ipcRenderer.invoke('dxgi-color:capture-region-raw', region),
  },
  debugLog: (payload) => ipcRenderer.send('overlay:debug-log', payload),
});
