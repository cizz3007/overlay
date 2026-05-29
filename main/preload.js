const { contextBridge, ipcRenderer } = require('electron');

function onStratumEvent(cb) {
  const listener = (_e, payload) => cb(payload);
  ipcRenderer.on('stratum:event', listener);
  return () => {
    ipcRenderer.off('stratum:event', listener);
  };
}

async function toggleOverlayVisibility() {
  const state = await ipcRenderer.invoke('overlay:visibility:toggle-user-intent');
  return !!state.userIntent;
}

contextBridge.exposeInMainWorld('overlayAPI', {
  onEvent: onStratumEvent,
  setIgnore: (ignore) => ipcRenderer.invoke('overlay:set-ignore', ignore),
  setInputMode: (enabled) => ipcRenderer.invoke('overlay:set-input-mode', enabled),
  focusLastTarget: () => ipcRenderer.invoke('overlay:focus-last-target'),
  notifyGameState: (active) => ipcRenderer.send('overlay:visibility:notify-target-active', active),
  getOverlayState: () => ipcRenderer.invoke('overlay:visibility:get-compat-state'),
  toggleOverlayVisibility,
  forceFocusOverlay: () => ipcRenderer.invoke('overlay:visibility:force-focus-overlay'),
  visibility: {
    getState: () => ipcRenderer.invoke('overlay:visibility:get-state'),
    setUserIntent: (visible) => ipcRenderer.invoke('overlay:visibility:set-user-intent', visible),
    toggleUserIntent: () => ipcRenderer.invoke('overlay:visibility:toggle-user-intent'),
    forceFocusOverlay: () => ipcRenderer.invoke('overlay:visibility:force-focus-overlay'),
    onChange: (cb) => {
      return onStratumEvent((payload) => {
        if (payload?.type === 'overlay:visibility-state') {
          cb(payload.state, payload);
        }
      });
    },
  },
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
