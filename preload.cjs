const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('betterSplice', {
  chooseDownloadFolder: () => ipcRenderer.invoke('choose-download-folder'),
  openDownloadFolder: () => ipcRenderer.invoke('open-download-folder'),
  openSpliceSignIn: () => ipcRenderer.invoke('open-splice-sign-in'),
  cancelSpliceSignIn: () => ipcRenderer.invoke('cancel-splice-sign-in'),
  onSpliceSignInReady: callback => {
    if (typeof callback === 'function') ipcRenderer.on('splice-sign-in-ready',() => callback());
  },
  refreshSpliceAccess: () => ipcRenderer.invoke('refresh-splice-access'),
  shouldShowWelcome: () => ipcRenderer.invoke('should-show-welcome'),
  dismissWelcome: () => ipcRenderer.invoke('dismiss-welcome'),
  revealDownload: id => ipcRenderer.invoke('reveal-download',id),
  preparePreviewDrag: id => ipcRenderer.invoke('prepare-preview-drag',id),
  startPreviewDrag: id => ipcRenderer.invoke('start-preview-drag',id),
  updateState: () => ipcRenderer.invoke('update-state'),
  startUpdate: () => ipcRenderer.invoke('start-update'),
  windowCommand: command => ipcRenderer.invoke('window-command',command),
  onWindowAudioPause: callback => {
    if (typeof callback === 'function') ipcRenderer.on('pause-window-audio',() => callback());
  },
  onWindowMaximized: callback => {
    if (typeof callback === 'function') ipcRenderer.on('window-maximized',(_,maximized) => callback(maximized));
  },
  onUpdateStatus: callback => {
    if (typeof callback !== 'function') return;
    const listener = (_,state) => callback(state);
    ipcRenderer.on('update-status',listener);
    return () => ipcRenderer.removeListener('update-status',listener);
  }
});
