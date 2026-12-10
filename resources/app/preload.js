const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('shop', {
  state: () => ipcRenderer.invoke('state'),
  logs: () => ipcRenderer.invoke('logs'),
  open: id => ipcRenderer.send('open', id),
  overlay: on => ipcRenderer.send('overlay', on),
  side: open => ipcRenderer.send('side', open),
  cmd: (c, arg) => ipcRenderer.send('cmd', c, arg),
  on: (ch, fn) => { if (ch === 'state' || ch === 'log') ipcRenderer.on(ch, (e, d) => fn(d)); },
});
