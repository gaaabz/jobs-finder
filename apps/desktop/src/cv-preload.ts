import { contextBridge, ipcRenderer, webUtils } from 'electron';

if (process.isMainFrame) {
  contextBridge.exposeInMainWorld('exportCv', (command: unknown) =>
    ipcRenderer.invoke('cv:export', command),
  );
  contextBridge.exposeInMainWorld(
    'pathOfFile',
    (file: Parameters<typeof webUtils.getPathForFile>[0]) => webUtils.getPathForFile(file),
  );
  contextBridge.exposeInMainWorld('deleteMyData', (selection: unknown) =>
    ipcRenderer.invoke('data:delete', selection),
  );
  contextBridge.exposeInMainWorld('placeApplyBrowser', (place: unknown) =>
    ipcRenderer.send('apply:place', place),
  );
  contextBridge.exposeInMainWorld('applyBrowserFrame', (attemptId: unknown) =>
    ipcRenderer.invoke('apply:frame', attemptId),
  );
  contextBridge.exposeInMainWorld('navigateApplyBrowser', (action: unknown) =>
    ipcRenderer.send('apply:navigate', action),
  );
  contextBridge.exposeInMainWorld('onApplyAttention', (listener: (value: unknown) => void) => {
    const handle = (_event: unknown, value: unknown): void => listener(value);
    ipcRenderer.on('apply:attention', handle);
    return () => ipcRenderer.off('apply:attention', handle);
  });
  contextBridge.exposeInMainWorld('onAppUpdate', (listener: (value: unknown) => void) => {
    const handle = (_event: unknown, value: unknown): void => listener(value);
    ipcRenderer.on('update:state', handle);
    ipcRenderer.send('update:read');
    return () => ipcRenderer.off('update:state', handle);
  });
  contextBridge.exposeInMainWorld('readBackground', () => ipcRenderer.invoke('background:read'));
  contextBridge.exposeInMainWorld('setBackground', (change: unknown) =>
    ipcRenderer.invoke('background:set', change),
  );
  contextBridge.exposeInMainWorld('runAppUpdate', () => ipcRenderer.send('update:run'));
  contextBridge.exposeInMainWorld('readAppVersion', () => ipcRenderer.invoke('update:version'));
  contextBridge.exposeInMainWorld('checkAppUpdate', () => ipcRenderer.invoke('update:check'));
}
