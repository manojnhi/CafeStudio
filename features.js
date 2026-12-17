'use strict';
// Cafe Studio features: direct print, reports, customer files + phone alerts, staff lock, backup, auto-update, tray, automatic setup.
const { app, Notification, Tray, Menu, dialog, shell, nativeImage, ipcMain } = require('electron');
const path = require('path');
const fs = require('fs');
const fsp = fs.promises;
const http = require('http');
const https = require('https');
const crypto = require('crypto');
const { spawn, execFile } = require('child_process');

module.exports = function init(ctx) {
  const { cfg, saveCfg, log, ui, ORIGIN, IS_WIN } = ctx;
  const F = {};
  const H = {};
  const handle = (ch, fn) => { H[ch] = fn; ctx.handlers[ch] = fn; ipcMain.handle(ch, fn); };
  F.invoke = (ch, arg) => Promise.resolve(H[ch] ? H[ch]({}, arg) : null);
  const day = (d = new Date()) => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  const stamp = () => { const d = new Date(), z = n => String(n).padStart(2, '0'); return d.getFullYear() + z(d.getMonth() + 1) + z(d.getDate()) + '-' + z(d.getHours()) + z(d.getMinutes()) + z(d.getSeconds()); };
  const docs = () => path.join(app.getPath('documents'), 'Cafe Studio');
  const wrap = fn => async (e, arg) => { try { return await fn(arg); } catch (err) { log('app', err.message); return { ok: false, msg: err.message }; } };
  const LOCKED = { ok: false, msg: 'Staff mode is on. Unlock with the admin PIN to do this.' };

  // ------------------------------------------------------------ staff lock
  cfg.staff = cfg.staff || {};
  F.locked = () => !!(cfg.staff.pinHash && cfg.staff.locked);
  const hashPin = (pin, salt) => crypto.scryptSync(String(pin), salt, 32).toString('hex');
  handle('staff-set-pin', wrap(async ({ pin }) => {
    if (F.locked()) return LOCKED;
    pin = String(pin || '').trim();
    if (!/^\d{4,12}$/.test(pin)) return { ok: false, msg: 'The PIN must be 4 to 12 digits.' };
    const salt = crypto.randomBytes(16).toString('hex');
    cfg.staff = { salt, pinHash: hashPin(pin, salt), locked: false }; saveCfg(); ctx.pushState();
    return { ok: true, msg: 'Admin PIN saved' };
  }));
  handle('staff-lock', wrap(async () => {
    if (!cfg.staff.pinHash) return { ok: false, msg: 'Set an admin PIN first.' };
    cfg.staff.locked = true; saveCfg(); ctx.openTool('home'); ctx.pushState(); return { ok: true, msg: 'Staff mode is on' };
  }));
  handle('staff-unlock', wrap(async ({ pin }) => {
    const s = cfg.staff;
    if (!s.pinHash) return { ok: true, msg: '' };
    const a = Buffer.from(hashPin(pin || '', s.salt), 'hex'), b = Buffer.from(s.pinHash, 'hex');
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return { ok: false, msg: 'Wrong PIN.' };
    s.locked = false; saveCfg(); ctx.pushState(); return { ok: true, msg: 'Admin mode' };
  }));
  handle('staff-clear', wrap(async ({ pin }) => {
    const s = cfg.staff;
    if (s.pinHash) {
      const a = Buffer.from(hashPin(pin || '', s.salt), 'hex'), b = Buffer.from(s.pinHash, 'hex');
      if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return { ok: false, msg: 'Wrong PIN.' };
    }
    cfg.staff = {}; saveCfg(); ctx.pushState(); return { ok: true, msg: 'Admin PIN removed' };
  }));

  // ------------------------------------------------------------ statistics and earnings
  const STATS_FILE = path.join(app.getPath('userData'), 'stats.json');
  let stats = { days: {}, sales: {} };
  try { stats = Object.assign(stats, JSON.parse(fs.readFileSync(STATS_FILE, 'utf8'))); } catch (e) {}
  let statsT = null;
  const saveStats = () => { clearTimeout(statsT); statsT = setTimeout(() => fsp.writeFile(STATS_FILE, JSON.stringify(stats)).catch(() => {}), 500); };
  cfg.prices = cfg.prices || {};
  F.count = (toolId, field, n = 1) => {
    if (!toolId) return;
    const d = (stats.days[day()] = stats.days[day()] || {}), t = (d[toolId] = d[toolId] || {});
    t[field] = (t[field] || 0) + n; saveStats(); ui({ stats: true });
  };
  F.report = () => {
    const tools = ctx.TOOLS().map(t => ({ id: t.id, name: t.name, color: t.color, price: cfg.prices[t.id] || 0 }));
    const nameOf = id => (tools.find(t => t.id === id) || {}).name || id;
    const priceOf = id => cfg.prices[id] || 0;
    const money = (dk) => {
      let m = 0; const dd = stats.days[dk] || {};
      for (const id in dd) m += (dd[id].copies || 0) * priceOf(id);
      for (const s of (stats.sales[dk] || [])) m += Number(s.amount) || 0;
      if (ctx.jobs) m += ctx.jobs.collectedOn(dk);
      return m;
    };
    const today = day(), dd = stats.days[today] || {};
    const rows = Object.keys(dd).map(id => ({ id, name: nameOf(id), prints: dd[id].copies || 0, jobs: dd[id].prints || 0, scans: dd[id].scans || 0, bg: dd[id].bg || 0, received: dd[id].received || 0,
      earned: (dd[id].copies || 0) * priceOf(id) }));
    const series = [];
    for (let i = 29; i >= 0; i--) {
      const d = new Date(); d.setDate(d.getDate() - i); const dk = day(d), x = stats.days[dk] || {};
      let pr = 0, sc = 0; for (const id in x) { pr += x[id].copies || 0; sc += x[id].scans || 0; }
      series.push({ date: dk, prints: pr, scans: sc, amount: money(dk) });
    }
    const month = today.slice(0, 7);
    let mAmount = 0, mPrints = 0, mScans = 0;
    const jobDays = new Set(); if (ctx.jobs) for (const j of ctx.jobs.exportData().jobs) for (const p of j.payments || []) jobDays.add(day(new Date(p.ts)));
    for (const dk of Object.keys(Object.assign({}, stats.days, stats.sales, Object.fromEntries([...jobDays].map(d => [d, 1]))))) if (dk.startsWith(month)) {
      mAmount += money(dk); const x = stats.days[dk] || {}; for (const id in x) { mPrints += x[id].copies || 0; mScans += x[id].scans || 0; }
    }
    return { today, rows, sales: stats.sales[today] || [], jobsCollected: ctx.jobs ? ctx.jobs.collectedOn(today) : 0, todayAmount: money(today), monthAmount: mAmount, monthPrints: mPrints, monthScans: mScans, series, tools };
  };
  handle('stats-get', () => F.report());
  handle('price-set', wrap(async ({ id, price }) => { if (F.locked()) return LOCKED; cfg.prices[id] = Math.max(0, Number(price) || 0); saveCfg(); return { ok: true, msg: '' }; }));
  handle('sale-add', wrap(async ({ note, amount }) => {
    amount = Number(amount); if (!(amount > 0)) return { ok: false, msg: 'Enter an amount.' };
    (stats.sales[day()] = stats.sales[day()] || []).push({ id: crypto.randomBytes(4).toString('hex'), ts: Date.now(), note: String(note || 'Sale').slice(0, 80), amount }); saveStats();
    return { ok: true, msg: 'Sale added' };
  }));
  handle('sale-del', wrap(async ({ id }) => { if (F.locked()) return LOCKED; const a = stats.sales[day()] || []; stats.sales[day()] = a.filter(s => s.id !== id); saveStats(); return { ok: true, msg: '' }; }));
  handle('stats-csv', wrap(async () => {
    const r = await dialog.showSaveDialog(ctx.win(), { title: 'Export report', defaultPath: path.join(app.getPath('documents'), 'Cafe Studio report ' + day() + '.csv'), filters: [{ name: 'CSV', extensions: ['csv'] }] });
    if (r.canceled) return { ok: false, msg: '' };
    const names = {}; ctx.TOOLS().forEach(t => { names[t.id] = t.name; });
    const lines = ['Date,Tool,Print copies,Print jobs,Scans,Background removals,Files received,Earned'];
    for (const dk of Object.keys(stats.days).sort()) for (const id in stats.days[dk]) {
      const x = stats.days[dk][id]; lines.push([dk, '"' + (names[id] || id) + '"', x.copies || 0, x.prints || 0, x.scans || 0, x.bg || 0, x.received || 0, (x.copies || 0) * (cfg.prices[id] || 0)].join(','));
    }
    for (const dk of Object.keys(stats.sales).sort()) for (const s of stats.sales[dk]) lines.push([dk, '"Manual: ' + String(s.note).replace(/"/g, '""') + '"', '', '', '', '', '', s.amount].join(','));
    await fsp.writeFile(r.filePath, '\ufeff' + lines.join('\r\n')); return { ok: true, msg: 'Report exported' };
  }));

  // ------------------------------------------------------------ direct print
  cfg.print = cfg.print || {};
  const PAPERS = { A4: 'A4', A5: 'A5', Letter: 'Letter', Legal: 'Legal', '4x6': { width: 101600, height: 152400 }, '5x7': { width: 127000, height: 177800 }, '6x8': { width: 152400, height: 203200 } };
  const childOwner = new Map(), lastChild = new Map();   // popup webContents id -> tool id ; tool webContents id -> latest popup
  F.trackChild = (parentWc, childWc, toolId) => {
    childOwner.set(childWc.id, toolId); lastChild.set(parentWc.id, childWc);
    childWc.once('destroyed', () => childOwner.delete(childWc.id));
  };
  const toolIdOf = wc => { for (const [id, v] of ctx.views) if (v.view.webContents === wc) return id; return childOwner.get(wc.id) || null; };
  handle('printers', async () => { try { return (await ctx.win().webContents.getPrintersAsync()).map(p => ({ name: p.name, label: p.displayName || p.name, isDefault: !!p.isDefault })); } catch (e) { return []; } });
  handle('print-get', () => cfg.print);
  handle('print-set', wrap(async ({ id, conf }) => {
    if (F.locked()) return LOCKED;
    cfg.print[id] = Object.assign({}, cfg.print[id], conf); saveCfg(); return { ok: true, msg: '' };
  }));
  ipcMain.on('cafe-print', (e, which) => {
    const src = e.sender; let target = src, toolId = toolIdOf(src);
    if (which === 'popup') { const c = lastChild.get(src.id); if (c && !c.isDestroyed()) target = c; }
    const pc = cfg.print[toolId] || {};
    const direct = pc.mode === 'direct';
    const copies = Math.max(1, Math.min(99, Number(pc.copies) || 1));
    const opts = { silent: direct, printBackground: true, copies, margins: { marginType: pc.margins === 'default' ? 'default' : 'none' } };
    if (direct && pc.printer) opts.deviceName = pc.printer;
    if (pc.paper && pc.paper !== 'auto' && PAPERS[pc.paper]) opts.pageSize = PAPERS[pc.paper];
    if (pc.landscape) opts.landscape = true;
    log('app', 'Print requested' + (toolId ? ' by ' + toolId : '') + (direct ? ' → ' + (pc.printer || 'default printer') : ' (print dialog)'));
    target.print(opts, (ok, reason) => {
      if (ok) { F.count(toolId, 'prints', 1); F.count(toolId, 'copies', copies); ui({ toast: { ok: true, msg: direct ? 'Printed ' + copies + (copies > 1 ? ' copies' : ' copy') + (pc.printer ? ' on ' + pc.printer : '') : 'Sent to printer' } }); }
      else if (reason && reason !== 'cancelled' && reason !== 'Print job canceled') { log('app', 'Print failed: ' + reason); ui({ toast: { ok: false, msg: 'Print failed: ' + reason } }); }
      if (!target.isDestroyed()) target.executeJavaScript('try{window.dispatchEvent(new Event("afterprint"))}catch(e){}').catch(() => {});
      if (direct && which === 'popup' && ok && pc.keepPopup !== true) setTimeout(() => { try { const bw = require('electron').BrowserWindow.fromWebContents(target); if (bw && !bw.isDestroyed()) bw.close(); } catch (x) {} }, 700);
    });
  });

  // ------------------------------------------------------------ notifications
  F.notify = (title, body, onClick) => {
    if (cfg.notify === false) return;
    try {
      if (Notification.isSupported()) {
        const n = new Notification({ title, body, icon: path.join(__dirname, 'icon.png'), silent: true });
        n.on('click', () => { const w = ctx.win(); if (w) { w.show(); if (w.isMinimized()) w.restore(); w.focus(); } if (onClick) onClick(); });
        n.show();
      }
    } catch (e) {}
    if (cfg.sound !== false) ui({ beep: true });
  };

  // ------------------------------------------------------------ customer files (inbox) + phone alerts
  F.inboxDir = () => cfg.inboxDir || path.join(docs(), 'Customer Files');
  const ensureInbox = () => { try { fs.mkdirSync(F.inboxDir(), { recursive: true }); } catch (e) {} };
  const FILE_RE = /\.(jpe?g|png|webp|gif|bmp|pdf|tiff?)$/i;
  const uniqueName = (dir, name) => { const ext = path.extname(name), base = path.basename(name, ext); let n = name, i = 2; while (fs.existsSync(path.join(dir, n))) n = base + ' (' + (i++) + ')' + ext; return n; };
  F.saveToInbox = async (name, buf) => { ensureInbox(); const n = uniqueName(F.inboxDir(), name); await fsp.writeFile(path.join(F.inboxDir(), n), buf); return n; };
  F.inboxList = async () => {
    ensureInbox(); const dir = F.inboxDir(), out = [];
    try { for (const n of await fsp.readdir(dir)) if (FILE_RE.test(n)) { const st = await fsp.stat(path.join(dir, n)); out.push({ name: n, size: st.size, mtime: st.mtimeMs, pdf: /\.pdf$/i.test(n) }); } } catch (e) {}
    return out.sort((a, b) => b.mtime - a.mtime).slice(0, 300);
  };
  F.inboxPath = n => { const f = path.join(F.inboxDir(), path.basename(String(n || ''))); return f.startsWith(F.inboxDir() + path.sep) ? f : null; };
  F.handleDownload = (item, wc) => {         // downloads from outside pages (WhatsApp Web, UIDAI …) go straight to Customer Files
    const url = wc && !wc.isDestroyed() ? wc.getURL() : '';
    if (!url || url.startsWith(ORIGIN) || url.startsWith('about:') || url.startsWith('file:') || cfg.inboxAuto === false) return false;
    ensureInbox();
    const name = uniqueName(F.inboxDir(), item.getFilename() || 'download');
    item.setSavePath(path.join(F.inboxDir(), name));
    item.once('done', (ev, state) => { if (state === 'completed') { F.count(ctx.lastTool(), 'received'); F.notify('File saved', name + ' is in Customer Files', () => ctx.openTool('inbox')); ui({ inbox: true }); } });
    return true;
  };
  let inboxWatch = null, seen = new Set(), inboxT = null;
  F.watchInbox = () => {
    try { if (inboxWatch) inboxWatch.close(); } catch (e) {}
    ensureInbox();
    F.inboxList().then(l => { seen = new Set(l.map(x => x.name)); });
    try { inboxWatch = fs.watch(F.inboxDir(), () => { clearTimeout(inboxT); inboxT = setTimeout(async () => {
      const l = await F.inboxList(), fresh = l.filter(x => !seen.has(x.name)); seen = new Set(l.map(x => x.name));
      ui({ inbox: true }); ctx.pushState();
      if (fresh.length && !F.justSaved) F.notify('New customer file', fresh.length === 1 ? fresh[0].name : fresh.length + ' new files in Customer Files', () => ctx.openTool('inbox'));
    }, 600); }); } catch (e) {}
  };
  F.cleanup = async () => {
    const days = cfg.inboxKeepDays === undefined ? 7 : Number(cfg.inboxKeepDays);
    if (!(days > 0)) return;
    const limit = Date.now() - days * 86400000; let n = 0;
    for (const f of await F.inboxList()) if (f.mtime < limit) { try { await fsp.unlink(path.join(F.inboxDir(), f.name)); n++; } catch (e) {} }
    if (n) { log('app', 'Customer Files: removed ' + n + ' file(s) older than ' + days + ' days'); ui({ inbox: true }); }
  };
  handle('inbox-list', async () => ({ files: await F.inboxList(), dir: F.inboxDir(), keepDays: cfg.inboxKeepDays === undefined ? 7 : cfg.inboxKeepDays, auto: cfg.inboxAuto !== false }));
  handle('inbox-open-folder', () => { ensureInbox(); shell.openPath(F.inboxDir()); });
  handle('inbox-delete', wrap(async ({ name }) => { if (F.locked()) return LOCKED; const f = F.inboxPath(name); if (!f) return { ok: false, msg: 'File not found.' }; await shell.trashItem(f).catch(() => fsp.unlink(f)); return { ok: true, msg: 'Deleted' }; }));
  handle('inbox-add', wrap(async ({ paths }) => {
    let n = 0; F.justSaved = true;
    for (const p of paths || []) if (FILE_RE.test(p)) { await F.saveToInbox(path.basename(p), await fsp.readFile(p)); n++; }
    setTimeout(() => { F.justSaved = false; }, 1500);
    return { ok: n > 0, msg: n ? 'Added ' + n + ' file' + (n > 1 ? 's' : '') : 'Only images and PDFs can be added.' };
  }));
  handle('inbox-set', wrap(async ({ keepDays, auto }) => {
    if (F.locked()) return LOCKED;
    if (keepDays !== undefined) cfg.inboxKeepDays = Math.max(0, Math.min(365, Number(keepDays) || 0));
    if (auto !== undefined) cfg.inboxAuto = !!auto;
    saveCfg(); F.cleanup(); return { ok: true, msg: '' };
  }));
  handle('inbox-send', wrap(async ({ name, tool, sel, direct }) => {
    const f = F.inboxPath(name); if (!f || !fs.existsSync(f)) return { ok: false, msg: 'File not found.' };
    ctx.openTool(tool);
    const rec = ctx.views.get(tool); if (!rec) return { ok: false, msg: 'Tool not available.' };
    const wc = rec.view.webContents;
    if (wc.isLoading()) await new Promise(r => wc.once('did-finish-load', r));
    await new Promise(r => setTimeout(r, 350));
    const url = ORIGIN + '/api/inbox/file?n=' + encodeURIComponent(path.basename(f));
    const code = '(async()=>{try{const r=await fetch(' + JSON.stringify(url) + ');if(!r.ok)return"fetch failed";const b=await r.blob();const f=new File([b],' + JSON.stringify(path.basename(f)) + ',{type:b.type});' +
      'const dt=new DataTransfer();dt.items.add(f);const pdf=/pdf/i.test(f.type);' + (direct ? 'window.__rxDirect=true;' : '') +
      'const inputs=[...document.querySelectorAll("input[type=file]")];' +
      'let inp=' + (sel ? 'document.querySelector(' + JSON.stringify(String(sel)) + ')||null' : 'null') + ';if(!inp)inp=inputs.find(i=>{const a=(i.accept||"").toLowerCase();return !a||(pdf?a.includes("pdf")||a.includes("application"):a.includes("image")||a.includes("."))})||inputs[0];' +
      'if(inp){try{inp.files=dt.files;inp.dispatchEvent(new Event("input",{bubbles:true}));inp.dispatchEvent(new Event("change",{bubbles:true}));return"ok"}catch(e){}}' +
      'const t=document.querySelector("[class*=drop],[id*=drop],[class*=upload]")||document.body;' +
      'for(const n of["dragenter","dragover","drop"])t.dispatchEvent(new DragEvent(n,{bubbles:true,cancelable:true,dataTransfer:dt}));return"ok"}catch(e){return"error: "+e.message}})()';
    const res = await wc.executeJavaScript(code);
    return res === 'ok' ? { ok: true, msg: 'Sent to ' + (ctx.TOOLS().find(t => t.id === tool) || {}).name } : { ok: false, msg: 'Could not send the file (' + res + ')' };
  }));

  // phone uploads on the shop Wi-Fi (end-to-end encrypted, so the app only watches for new arrivals)
  let lanSeq = null, lanEpoch = '';
  const getJson = (port, p) => new Promise(res => {
    const r = http.get({ host: '127.0.0.1', port, path: p, timeout: 1500 }, x => { let d = ''; x.setEncoding('utf8'); x.on('data', c => { d += c; }); x.on('end', () => { try { res(JSON.parse(d)); } catch (e) { res(null); } }); });
    r.on('timeout', () => { r.destroy(); res(null); }); r.on('error', () => res(null));
  });
  F.pollPhone = async () => {
    if (ctx.status.lan.state !== 'on') { lanSeq = null; return; }
    const j = await getJson(5006, '/inbox?after=' + (lanSeq || 0)); if (!j) return;
    const max = (j.items || []).reduce((m, i) => Math.max(m, i.seq), 0);
    if (lanSeq === null || j.epoch !== lanEpoch) { lanEpoch = j.epoch; lanSeq = max; return; }   // first look = baseline, no alert for old items
    if (j.items && j.items.length) {
      lanSeq = Math.max(lanSeq, max);
      const tool = ctx.lastTool(); F.count(tool, 'received', j.items.length);
      F.notify('Photo received from phone', j.items.length === 1 ? 'A customer sent a file on the shop Wi-Fi.' : j.items.length + ' files arrived on the shop Wi-Fi.', () => { if (tool) ctx.openTool(tool); });
      ui({ inbox: true });
    }
  };
  F.onScan = async buf => {
    F.count(ctx.lastTool(), 'scans');
    if (cfg.saveScans === false) return;
    F.justSaved = true; try { await F.saveToInbox('scan-' + stamp() + (buf[0] === 0x89 ? '.png' : '.jpg'), buf); } catch (e) {}
    setTimeout(() => { F.justSaved = false; }, 1500);
  };

  // ------------------------------------------------------------ backup / restore
  let AdmZip = null; try { AdmZip = require('adm-zip'); } catch (e) { log('app', 'Backup needs adm-zip: ' + e.message); }
  async function makeBackup(dest) {
    if (!AdmZip) throw new Error('Backup component is missing.');
    const z = new AdmZip(), td = ctx.toolsDir();
    if (!td) throw new Error('There is no tools folder to back up.');
    const walk = (dir, rel) => { for (const n of fs.readdirSync(dir)) { if (n === '_backup') continue; const p = path.join(dir, n), r = rel ? rel + '/' + n : n; const st = fs.statSync(p); if (st.isDirectory()) walk(p, r); else z.addLocalFile(p, rel ? path.dirname('tools/' + r).replace(/\\/g, '/') : 'tools'); } };
    walk(td, '');
    const keep = JSON.parse(JSON.stringify(cfg)); delete keep.toolsDir; delete keep.staff; delete keep.sync;
    if (keep.summary) { if (keep.summary.telegram) keep.summary.telegram.token = ''; if (keep.summary.email) keep.summary.email.pass = ''; }   // secrets stay on this PC only
    z.addFile('settings.json', Buffer.from(JSON.stringify(keep, null, 2)));
    if (ctx.jobs) z.addFile('jobs.json', Buffer.from(JSON.stringify(ctx.jobs.exportData())));
    try { z.addFile('stats.json', Buffer.from(JSON.stringify(stats))); } catch (e) {}
    z.addFile('about.txt', Buffer.from('Cafe Studio backup ' + new Date().toISOString() + '\r\nVersion ' + app.getVersion() + '\r\n'));
    await new Promise((res, rej) => z.writeZip(dest, e => e ? rej(e) : res()));
    cfg.lastBackup = Date.now(); saveCfg(); ctx.pushState();
    return dest;
  }
  handle('backup-now', wrap(async () => {
    if (F.locked()) return LOCKED;
    const r = await dialog.showSaveDialog(ctx.win(), { title: 'Save backup (choose a USB drive or a Google Drive folder)', defaultPath: path.join(app.getPath('documents'), 'Cafe Studio Backup ' + day() + '.zip'), filters: [{ name: 'Cafe Studio backup', extensions: ['zip'] }] });
    if (r.canceled) return { ok: false, msg: '' };
    await makeBackup(r.filePath); return { ok: true, msg: 'Backup saved' };
  }));
  handle('backup-folder', wrap(async () => {
    if (F.locked()) return LOCKED;
    const r = await dialog.showOpenDialog(ctx.win(), { title: 'Choose the automatic backup folder (USB drive or Google Drive folder)', properties: ['openDirectory', 'createDirectory'] });
    if (r.canceled) return { ok: false, msg: '' };
    cfg.autoBackup = Object.assign({ everyDays: 7 }, cfg.autoBackup, { folder: r.filePaths[0] }); saveCfg(); ctx.pushState(); return { ok: true, msg: 'Automatic backup folder set' };
  }));
  handle('backup-auto-set', wrap(async ({ off, everyDays }) => {
    if (F.locked()) return LOCKED;
    cfg.autoBackup = Object.assign({ everyDays: 7 }, cfg.autoBackup); if (off) delete cfg.autoBackup.folder; if (everyDays) cfg.autoBackup.everyDays = Math.max(1, Math.min(60, Number(everyDays) || 7)); saveCfg(); ctx.pushState(); return { ok: true, msg: '' };
  }));
  F.autoBackup = async () => {
    const a = cfg.autoBackup; if (!a || !a.folder) return;
    if (cfg.lastBackup && Date.now() - cfg.lastBackup < (a.everyDays || 7) * 86400000) return;
    try {
      await fsp.mkdir(a.folder, { recursive: true });
      const f = path.join(a.folder, 'Cafe Studio Backup ' + day() + '.zip'); await makeBackup(f);
      const old = (await fsp.readdir(a.folder)).filter(n => /^Cafe Studio Backup .*\.zip$/.test(n)).sort().reverse().slice(5);
      for (const n of old) await fsp.unlink(path.join(a.folder, n)).catch(() => {});
      log('app', 'Automatic backup saved: ' + f);
    } catch (e) { log('app', 'Automatic backup failed: ' + e.message); }
  };
  handle('backup-restore', wrap(async () => {
    if (F.locked()) return LOCKED;
    if (!AdmZip) throw new Error('Backup component is missing.');
    const r = await dialog.showOpenDialog(ctx.win(), { title: 'Choose a Cafe Studio backup', properties: ['openFile'], filters: [{ name: 'Cafe Studio backup', extensions: ['zip'] }] });
    if (r.canceled) return { ok: false, msg: '' };
    const z = new AdmZip(r.filePaths[0]);
    if (!z.getEntry('settings.json') && !z.getEntries().some(e => e.entryName.startsWith('tools/'))) throw new Error('This is not a Cafe Studio backup.');
    const a = await dialog.showMessageBox(ctx.win(), { type: 'warning', buttons: ['Restore', 'Cancel'], defaultId: 1, cancelId: 1, title: 'Restore backup', message: 'Restore this backup?', detail: 'Tools and settings from the backup replace the current ones. Replaced files are kept in the _backup folder.' });
    if (a.response !== 0) return { ok: false, msg: '' };
    const td = ctx.toolsDir(); if (!td) throw new Error('Choose a tools folder first.');
    const bk = path.join(td, '_backup'); await fsp.mkdir(bk, { recursive: true });
    let n = 0;
    for (const e of z.getEntries()) {
      if (e.isDirectory || !e.entryName.startsWith('tools/')) continue;
      const rel = e.entryName.slice(6); if (!rel || rel.includes('..') || rel.startsWith('_backup')) continue;
      const dest = path.join(td, rel); if (!dest.startsWith(td + path.sep)) continue;
      await fsp.mkdir(path.dirname(dest), { recursive: true });
      if (fs.existsSync(dest)) await fsp.copyFile(dest, path.join(bk, path.basename(dest) + '.' + stamp() + '.old')).catch(() => {});
      await fsp.writeFile(dest, e.getData()); n++;
    }
    const se = z.getEntry('settings.json');
    if (se) { try { const s = JSON.parse(se.getData().toString('utf8')); const keepStaff = cfg.staff, keepDir = cfg.toolsDir, keepSync = cfg.sync, tgT = cfg.summary && cfg.summary.telegram && cfg.summary.telegram.token, emP = cfg.summary && cfg.summary.email && cfg.summary.email.pass; delete s.sync; for (const k of Object.keys(s)) cfg[k] = s[k]; cfg.staff = keepStaff; cfg.sync = keepSync; if (keepDir) cfg.toolsDir = keepDir; if (cfg.summary) { cfg.summary.telegram.token = tgT || ''; cfg.summary.email.pass = emP || ''; } saveCfg(); } catch (e) {} }
    const je = z.getEntry('jobs.json'); if (je && ctx.jobs) { try { ctx.jobs.importData(JSON.parse(je.getData().toString('utf8'))); } catch (e) {} }
    const ste = z.getEntry('stats.json');
    if (ste) { try { stats = JSON.parse(ste.getData().toString('utf8')); saveStats(); } catch (e) {} }
    ctx.scanTools(); ctx.pushState();
    return { ok: true, msg: 'Restored ' + n + ' files' };
  }));

  // ------------------------------------------------------------ auto update (installed version only)
  F.update = { state: 'idle', msg: '', percent: 0, version: '' };
  let autoUpdater = null;
  const setUpd = p => { Object.assign(F.update, p); ctx.pushState(); };
  F.initUpdater = () => {
    if (!app.isPackaged || !IS_WIN || process.env.PORTABLE_EXECUTABLE_DIR) { F.update.state = 'unavailable'; F.update.msg = process.env.PORTABLE_EXECUTABLE_DIR ? 'The portable exe cannot update itself. Use the installer version.' : 'Updates work in the installed app.'; return; }
    try {
      ({ autoUpdater } = require('electron-updater'));
      autoUpdater.autoDownload = true; autoUpdater.autoInstallOnAppQuit = true;
      autoUpdater.logger = { info: m => log('app', 'Updater: ' + m), warn: m => log('app', 'Updater: ' + m), error: m => log('app', 'Updater: ' + m), debug() {} };
      autoUpdater.on('checking-for-update', () => setUpd({ state: 'checking', msg: 'Checking for updates…' }));
      autoUpdater.on('update-available', i => setUpd({ state: 'downloading', msg: 'Downloading version ' + i.version + '…', version: i.version, percent: 0 }));
      autoUpdater.on('update-not-available', () => setUpd({ state: 'current', msg: 'You have the latest version.' }));
      autoUpdater.on('download-progress', p => setUpd({ state: 'downloading', percent: Math.round(p.percent), msg: 'Downloading version ' + F.update.version + '… ' + Math.round(p.percent) + '%' }));
      autoUpdater.on('update-downloaded', i => { setUpd({ state: 'ready', version: i.version, msg: 'Version ' + i.version + ' is ready to install.' }); F.notify('Update ready', 'Cafe Studio ' + i.version + ' will install when you restart.', () => ctx.openTool('home')); });
      autoUpdater.on('error', e => setUpd({ state: 'error', msg: 'Could not check for updates (' + String(e && e.message || e).split('\n')[0].slice(0, 120) + ')' }));
      setTimeout(F.checkUpdates, 12000); setInterval(F.checkUpdates, 6 * 3600 * 1000);
    } catch (e) { setUpd({ state: 'unavailable', msg: 'Updater not available: ' + e.message }); }
  };
  F.checkUpdates = () => { if (autoUpdater) autoUpdater.checkForUpdates().catch(() => {}); else ui({ toast: { ok: false, msg: F.update.msg || 'Updates are not available here.' } }); };
  handle('update-check', () => { F.checkUpdates(); return { ok: true, msg: '' }; });
  handle('update-install', () => { if (autoUpdater && F.update.state === 'ready') { ctx.setQuitting(); autoUpdater.quitAndInstall(false, true); } return { ok: true, msg: '' }; });

  // ------------------------------------------------------------ tray + start with Windows
  let tray = null;
  F.refreshTray = () => {
    if (cfg.tray === false) { if (tray) { tray.destroy(); tray = null; } return; }
    if (!tray) {
      const img = nativeImage.createFromPath(path.join(__dirname, 'icon.png')).resize({ width: 20, height: 20 });
      tray = new Tray(img); tray.setToolTip('Cafe Studio');
      tray.on('click', () => { const w = ctx.win(); if (w) { w.show(); w.focus(); } });
    }
    const tools = ctx.TOOLS();
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: 'Open Cafe Studio', click: () => { const w = ctx.win(); if (w) { w.show(); w.focus(); } } },
      { type: 'separator' },
      ...tools.slice(0, 10).map(t => ({ label: t.name.replace(/&/g, '&&'), click: () => { const w = ctx.win(); if (w) { w.show(); w.focus(); } ctx.openTool(t.id); } })),
      { type: 'separator' },
      { label: 'Restart BG Server', click: () => ctx.runCmd('bg-restart') },
      { type: 'separator' },
      { label: 'Quit', click: () => { ctx.setQuitting(); app.quit(); } },
    ]));
  };
  F.applyStartup = () => { try { app.setLoginItemSettings({ openAtLogin: !!cfg.startWithWindows, args: ['--hidden'] }); } catch (e) {} };
  F.trayOnClose = () => {
    if (cfg.tray === false) return false;
    if (!cfg.trayHinted) { cfg.trayHinted = true; saveCfg(); F.notify('Cafe Studio is still running', 'It stays in the tray so your servers keep working. Right-click the tray icon to quit.'); }
    return true;
  };
  handle('prefs-set', wrap(async p => {
    if (F.locked()) return LOCKED;
    for (const k of ['tray', 'startWithWindows', 'notify', 'sound', 'saveScans', 'autoFit']) if (k in p) cfg[k] = !!p[k];
    saveCfg(); F.refreshTray(); F.applyStartup(); ctx.applyZoom(); ctx.pushState(); return { ok: true, msg: '' };
  }));

  // ------------------------------------------------------------ navigation: order, names, colours, icons
  cfg.toolMeta = cfg.toolMeta || {}; cfg.toolOrder = cfg.toolOrder || [];
  handle('nav-set', wrap(async ({ order, meta }) => {
    if (F.locked()) return LOCKED;
    if (Array.isArray(order)) cfg.toolOrder = order.filter(x => typeof x === 'string').slice(0, 100);
    if (meta && typeof meta === 'object') {
      for (const id of Object.keys(meta)) {
        const m = meta[id] || {}, o = {};
        if (m.name && String(m.name).trim()) o.name = String(m.name).trim().slice(0, 40);
        if (/^#[0-9a-f]{6}$/i.test(m.color || '')) o.color = m.color;
        if (/^[a-z0-9-]{1,20}$/i.test(m.icon || '')) o.icon = m.icon;
        if (m.hidden) o.hidden = true;
        if (Object.keys(o).length) cfg.toolMeta[id] = o; else delete cfg.toolMeta[id];
      }
    }
    saveCfg(); ctx.scanTools(); return { ok: true, msg: '' };
  }));
  handle('nav-reset', wrap(async () => { if (F.locked()) return LOCKED; cfg.toolMeta = {}; cfg.toolOrder = []; saveCfg(); ctx.scanTools(); return { ok: true, msg: 'Navigation reset' }; }));


  // ------------------------------------------------------------ multi-page scanning, PDF, rename, search helpers
  const pdfmaker = require('./pdfmaker');
  let docPages = [];
  handle('scandoc-page', wrap(async () => {
    const r = await ctx.runScan(true);
    if (r.code === 204) return { ok: false, msg: 'Scan cancelled' };
    if (r.code !== 200) throw new Error(r.msg || 'The scanner did not respond.');
    docPages.push(r.buf); F.count(ctx.lastTool(), 'scans');
    return { ok: true, count: docPages.length, msg: 'Page ' + docPages.length + ' scanned' };
  }));
  handle('scandoc-cancel', () => { docPages = []; return { ok: true, msg: '' }; });
  handle('scandoc-finish', wrap(async ({ name }) => {
    if (!docPages.length) throw new Error('Scan at least one page first.');
    const pdf = pdfmaker.imagesToPdf(docPages, nativeImage, {}); const pages = docPages.length; docPages = [];
    F.justSaved = true; let nm = String(name || '').replace(/[\\/:*?"<>|]/g, '').trim().slice(0, 80) || 'scan-' + stamp(); if (!/\.pdf$/i.test(nm)) nm += '.pdf'; const n = await F.saveToInbox(nm, pdf); setTimeout(() => { F.justSaved = false; }, 1500);
    return { ok: true, msg: 'Saved ' + n + ' (' + pages + (pages > 1 ? ' pages' : ' page') + ')', name: n };
  }));
  handle('inbox-make-pdf', wrap(async ({ names, out }) => {
    if (!names || !names.length) throw new Error('Select at least one image.');
    const bufs = []; for (const n of names) { const f = F.inboxPath(n); if (!f || /\.pdf$/i.test(f)) continue; bufs.push(await fsp.readFile(f)); }
    if (!bufs.length) throw new Error('Select image files (PDF files cannot be merged here).');
    const pdf = pdfmaker.imagesToPdf(bufs, nativeImage, {});
    let nm = String(out || '').replace(/[\\/:*?"<>|]/g, '').trim() || 'documents-' + stamp(); if (!/\.pdf$/i.test(nm)) nm += '.pdf';
    const saved = await F.saveToInbox(nm, pdf); return { ok: true, msg: 'Created ' + saved + ' (' + bufs.length + (bufs.length > 1 ? ' pages' : ' page') + ')', name: saved };
  }));
  handle('inbox-rename', wrap(async ({ name, to }) => {
    if (F.locked()) return LOCKED;
    const f = F.inboxPath(name); if (!f) throw new Error('File not found.');
    let nn = String(to || '').replace(/[\\/:*?"<>|]/g, '').trim().slice(0, 100); if (!nn) throw new Error('Enter a name.');
    const ext = path.extname(f); if (!path.extname(nn)) nn += ext;
    if (!FILE_RE.test(nn)) throw new Error('Keep the file type (.jpg, .png or .pdf).');
    const dest = path.join(F.inboxDir(), nn); if (fs.existsSync(dest)) throw new Error('A file with that name already exists.');
    await fsp.rename(f, dest); return { ok: true, msg: 'Renamed' };
  }));

  // ------------------------------------------------------------ diagnostics (logs for support, secrets removed)
  F.safeConfig = () => {
    const c = JSON.parse(JSON.stringify(cfg)); delete c.staff;
    if (c.summary) { if (c.summary.telegram) c.summary.telegram.token = c.summary.telegram.token ? '(set)' : ''; if (c.summary.email) c.summary.email.pass = c.summary.email.pass ? '(set)' : ''; }
    if (c.sync) { c.sync.key = '(hidden)'; (c.sync.peers || []).forEach(p => { p.key = '(hidden)'; }); }
    return c;
  };
  handle('diag-save', wrap(async () => {
    if (!AdmZip) throw new Error('Backup component is missing.');
    const r = await dialog.showSaveDialog(ctx.win(), { title: 'Save diagnostics file', defaultPath: path.join(app.getPath('desktop'), 'Cafe Studio diagnostics ' + day() + '.zip'), filters: [{ name: 'Diagnostics', extensions: ['zip'] }] });
    if (r.canceled) return { ok: false, msg: '' };
    const z = new AdmZip();
    const dir = ctx.logDir();
    try { for (const n of fs.readdirSync(dir)) if (/\.log$/.test(n)) z.addLocalFile(path.join(dir, n), 'logs'); } catch (e) {}
    const os = require('os');
    z.addFile('info.txt', Buffer.from(['Cafe Studio ' + app.getVersion(), 'Electron ' + process.versions.electron + ' / Chromium ' + process.versions.chrome, 'Windows: ' + os.release() + ' ' + os.arch(), 'Memory: ' + Math.round(os.totalmem() / 1048576) + ' MB',
      'Packaged: ' + app.isPackaged, 'Tools folder: ' + ctx.toolsDir(), 'Tools: ' + ctx.TOOLS().map(t => t.fileName).join(', '), 'Servers: ' + JSON.stringify(ctx.status), 'Update: ' + JSON.stringify(F.update), 'Setup: ' + JSON.stringify(F.setup)].join('\r\n')));
    z.addFile('settings-without-secrets.json', Buffer.from(JSON.stringify(F.safeConfig(), null, 2)));
    await new Promise((res, rej) => z.writeZip(r.filePath, e => e ? rej(e) : res()));
    shell.showItemInFolder(r.filePath); return { ok: true, msg: 'Diagnostics saved — send this file for help' };
  }));

  // ------------------------------------------------------------ automatic setup (Python, packages, firewall)
  F.setup = { running: false, step: '', msg: '' };
  const setSetup = p => { Object.assign(F.setup, p); ctx.pushState(); };
  const PY_URL = 'https://www.python.org/ftp/python/3.13.1/python-3.13.1-amd64.exe';
  function download(url, dest, onPct, redirects = 0) {
    return new Promise((resolve, reject) => {
      const req = https.get(url, { headers: { 'User-Agent': 'CafeStudio' } }, res => {
        if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location && redirects < 5) { res.resume(); return resolve(download(new URL(res.headers.location, url).href, dest, onPct, redirects + 1)); }
        if (res.statusCode !== 200) { res.resume(); return reject(new Error('Download failed (HTTP ' + res.statusCode + ')')); }
        const total = Number(res.headers['content-length']) || 0; let got = 0; const out = fs.createWriteStream(dest);
        res.on('data', c => { got += c.length; if (total) onPct(Math.round(got / total * 100)); });
        res.pipe(out); out.on('finish', () => out.close(resolve)); out.on('error', reject);
      });
      req.on('error', reject); req.setTimeout(30000, () => req.destroy(new Error('Download timed out')));
    });
  }
  function runLogged(cmd, args, label, opts = {}) {
    return new Promise(resolve => {
      const p = spawn(cmd, args, Object.assign({ windowsHide: true }, opts));
      const on = d => String(d).split(/\r?\n/).filter(l => l.trim()).forEach(l => log('bg', l));
      p.stdout && p.stdout.on('data', on); p.stderr && p.stderr.on('data', on);
      p.on('error', e => { log('bg', label + ' failed: ' + e.message); resolve(-1); });
      p.on('close', c => resolve(c));
    });
  }
  F.autoSetup = async () => {
    if (F.setup.running) return { ok: false, msg: 'Setup is already running.' };
    if (!IS_WIN) return { ok: false, msg: 'Automatic setup works on Windows only.' };
    if (F.locked()) return LOCKED;
    setSetup({ running: true, step: 'python', msg: 'Checking Python…' });
    try {
      ctx.bg.py = null; let py = await ctx.bg.findPython();
      if (!py) {
        const exe = path.join(app.getPath('temp'), 'python-3.13.1-amd64.exe');
        log('bg', 'Python not found — downloading Python 3.13 (about 27 MB)…');
        await download(PY_URL, exe, p => setSetup({ msg: 'Downloading Python… ' + p + '%' }));
        setSetup({ msg: 'Installing Python…' }); log('bg', 'Installing Python 3.13 (for this Windows user, no admin needed)…');
        const code = await runLogged(exe, ['/quiet', 'InstallAllUsers=0', 'PrependPath=1', 'Include_launcher=1', 'Include_test=0', 'Include_doc=0', 'Shortcuts=0'], 'Python installer');
        fsp.unlink(exe).catch(() => {});
        if (code !== 0) throw new Error('The Python installer stopped with code ' + code + '.');
        ctx.bg.py = null; py = await ctx.bg.findPython();
        if (!py) throw new Error('Python was installed, but Windows has not registered it yet. Restart Cafe Studio and run setup again.');
      }
      setSetup({ step: 'packages', msg: 'Installing background-removal packages (this can take several minutes)…' });
      log('bg', 'Installing packages with ' + py.label + '…');
      let code = await runLogged(py.cmd, py.pre.concat(['-m', 'pip', 'install', '--upgrade', 'pip']), 'pip upgrade');
      code = await runLogged(py.cmd, py.pre.concat(['-m', 'pip', 'install', 'rembg[cpu]', 'flask', 'flask-cors', 'pillow', 'numpy']), 'pip install');
      if (code !== 0) throw new Error('Package installation failed — check the internet connection and the BG Server log.');
      ctx.bg.setup = 'ok';
      setSetup({ step: 'firewall', msg: 'Allowing phones on the shop Wi-Fi (Windows will ask for permission)…' });
      await F.openFirewall(true);
      setSetup({ step: 'start', msg: 'Starting BG Server…' });
      ctx.bg.restarts = []; await ctx.bg.start();
      setSetup({ running: false, step: 'done', msg: 'Setup finished.' });
      F.notify('Setup finished', 'The background remover is ready.'); return { ok: true, msg: 'Setup finished' };
    } catch (e) {
      log('bg', 'Setup problem: ' + e.message); setSetup({ running: false, step: 'error', msg: e.message });
      return { ok: false, msg: e.message };
    }
  };
  F.openFirewall = async (quiet) => {
    if (!IS_WIN) return { ok: false, msg: 'Windows only.' };
    const rule = 'Cafe Studio phone uploads';   // ports: 5006 (phones) and 8766 (other shop PCs)
    const have = await new Promise(r => execFile('netsh', ['advfirewall', 'firewall', 'show', 'rule', 'name=' + rule], { windowsHide: true }, e => r(!e)));
    if (have) { if (!quiet) ui({ toast: { ok: true, msg: 'Port 5006 is already open.' } }); return { ok: true, msg: 'already open' }; }
    const args = "advfirewall firewall add rule name='" + rule + "' dir=in action=allow protocol=TCP localport=5006,8766 profile=any";
    await new Promise(r => execFile('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', "Start-Process netsh -ArgumentList \"" + args.replace(/'/g, "''").replace(/"/g, '\\"') + "\" -Verb RunAs -WindowStyle Hidden -Wait"], { windowsHide: true, timeout: 60000 }, () => r()));
    const ok = await new Promise(r => execFile('netsh', ['advfirewall', 'firewall', 'show', 'rule', 'name=' + rule], { windowsHide: true }, e => r(!e)));
    log('bg', ok ? 'Firewall: port 5006 opened for phones.' : 'Firewall: the rule was not added (permission was not given).');
    if (!quiet) ui({ toast: { ok, msg: ok ? 'Port 5006 opened for phones.' : 'Windows permission was not given.' } });
    return { ok, msg: '' };
  };
  handle('auto-setup', () => F.autoSetup());
  handle('open-firewall', () => F.openFirewall(false));

  F.extraState = () => ({
    staff: { has: !!cfg.staff.pinHash, locked: F.locked() },
    update: F.update, setup: F.setup,
    prefs: { tray: cfg.tray !== false, startWithWindows: !!cfg.startWithWindows, notify: cfg.notify !== false, sound: cfg.sound !== false, saveScans: cfg.saveScans !== false, autoFit: cfg.autoFit !== false },
    backup: { last: cfg.lastBackup || 0, folder: (cfg.autoBackup || {}).folder || '', everyDays: (cfg.autoBackup || {}).everyDays || 7 },
    inboxDir: F.inboxDir(),
  });

  F.start = () => {
    ensureInbox(); F.watchInbox(); F.cleanup(); setInterval(F.cleanup, 6 * 3600 * 1000);
    F.refreshTray(); F.applyStartup(); F.initUpdater();
    setInterval(() => F.pollPhone().catch(() => {}), 3000);
    setTimeout(() => F.autoBackup(), 20000); setInterval(() => F.autoBackup(), 6 * 3600 * 1000);
  };
  return F;
};
