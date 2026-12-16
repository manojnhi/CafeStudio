// Preload for tool pages and their pop-ups: routes window.print() to Cafe Studio so each tool can print directly with its own printer settings.
const { contextBridge, ipcRenderer, webFrame } = require('electron');
try {
  const ok = location.protocol === 'about:' || /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(location.origin);
  if (ok) {
    contextBridge.exposeInMainWorld('__cafe', { print: which => ipcRenderer.send('cafe-print', which === 'popup' ? 'popup' : 'self') });
    webFrame.executeJavaScript('(function(){if(window.__cafePatched)return;window.__cafePatched=1;' +
      'window.print=function(){window.__cafe&&window.__cafe.print("self")};' +
      'var op=window.open;window.open=function(){var w=op.apply(this,arguments);try{if(w){w.print=function(){window.__cafe&&window.__cafe.print("popup")}}}catch(e){}return w}})()');
  }
} catch (e) {}
