const { contextBridge, ipcRenderer, webUtils } = require('electron');
const CALLS = ['staff-set-pin', 'staff-lock', 'staff-unlock', 'staff-clear', 'stats-get', 'price-set', 'sale-add', 'sale-del', 'stats-csv', 'printers', 'print-get', 'print-set',
  'inbox-list', 'inbox-open-folder', 'inbox-delete', 'inbox-add', 'inbox-set', 'inbox-send', 'backup-now', 'backup-folder', 'backup-auto-set', 'backup-restore',
  'update-check', 'update-install', 'prefs-set', 'nav-set', 'nav-reset', 'auto-setup', 'open-firewall',
  'jobs-list', 'job-save', 'job-pay', 'job-status', 'job-delete', 'job-receipt', 'job-whatsapp', 'rates-get', 'rates-set', 'rates-print', 'receipt-get', 'receipt-set', 'wa-get', 'wa-set',
  'summary-get', 'summary-set', 'summary-test', 'summary-preview', 'sync-get', 'sync-set', 'sync-add', 'sync-remove', 'sync-test', 'sync-reports', 'sync-files', 'sync-send', 'sync-pull',
  'quick-list', 'quick-run', 'quick-save', 'quick-delete', 'quick-reset', 'scandoc-page', 'scandoc-cancel', 'scandoc-finish', 'inbox-make-pdf', 'inbox-rename', 'diag-save'];
contextBridge.exposeInMainWorld('shop', {
  state: () => ipcRenderer.invoke('state'),
  logs: () => ipcRenderer.invoke('logs'),
  open: id => ipcRenderer.send('open', id),
  overlay: on => ipcRenderer.send('overlay', on),
  side: open => ipcRenderer.send('side', open),
  addTools: files => ipcRenderer.invoke('tool-add', files ? Array.from(files).map(f => webUtils.getPathForFile(f)).filter(Boolean) : null),
  updateTool: id => ipcRenderer.invoke('tool-update', id),
  removeTool: id => ipcRenderer.invoke('tool-remove', id),
  cmd: (c, arg) => ipcRenderer.send('cmd', c, arg),
  call: (name, arg) => CALLS.includes(name) ? ipcRenderer.invoke(name, arg) : Promise.resolve({ ok: false, msg: 'Unknown call' }),
  paths: files => Array.from(files || []).map(f => webUtils.getPathForFile(f)).filter(Boolean),
  palette: { onOpen: fn => ipcRenderer.on('palette-open', (e, d) => fn(d)), run: id => ipcRenderer.send('palette-run', id), close: () => ipcRenderer.send('palette-close') },
  menu: (name, x, y) => ipcRenderer.send('menu', name, x, y),
  on: (ch, fn) => { if (ch === 'state' || ch === 'log' || ch === 'ui') ipcRenderer.on(ch, (e, d) => fn(d)); },
});
