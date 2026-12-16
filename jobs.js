'use strict';
// Job register (work + udhaar), rate card, receipt / token printing and WhatsApp messages.
const { app, ipcMain, BrowserWindow, shell, dialog } = require('electron');
const path = require('path');
const fs = require('fs');
const fsp = fs.promises;
const crypto = require('crypto');

module.exports = function init(ctx) {
  const { cfg, saveCfg, log, ui } = ctx;
  const J = {};
  const H = {};
  const handle = (ch, fn) => { H[ch] = fn; ctx.handlers[ch] = fn; ipcMain.handle(ch, fn); };
  J.invoke = (ch, arg) => Promise.resolve(H[ch] ? H[ch]({}, arg) : null);
  const wrap = fn => async (e, arg) => { try { return await fn(arg); } catch (err) { log('app', err.message); return { ok: false, msg: err.message }; } };
  const adminOnly = () => { if (ctx.F().locked()) throw new Error('Staff mode is on. Unlock with the admin PIN to do this.'); };
  const rupee = n => '₹' + Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 });
  const day = (t = Date.now()) => { const d = new Date(t); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };
  const esc = s => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  // ------------------------------------------------------------ store
  const FILE = path.join(app.getPath('userData'), 'jobs.json');
  let db = { next: 1, jobs: [] };
  try { db = Object.assign(db, JSON.parse(fs.readFileSync(FILE, 'utf8'))); } catch (e) {}
  let saveT = null;
  const save = () => { clearTimeout(saveT); saveT = setTimeout(() => { const tmp = FILE + '.tmp'; fsp.writeFile(tmp, JSON.stringify(db)).then(() => fsp.rename(tmp, FILE)).catch(() => {}); }, 400); };
  J.flush = () => { try { fs.writeFileSync(FILE, JSON.stringify(db)); } catch (e) {} };
  J.exportData = () => db;
  J.importData = d => { if (d && Array.isArray(d.jobs)) { db = { next: Number(d.next) || d.jobs.length + 1, jobs: d.jobs }; save(); } };

  const paidOf = j => (j.payments || []).reduce((a, p) => a + (Number(p.amount) || 0), 0);
  const view = j => ({ ...j, paid: paidOf(j), balance: Math.max(0, (Number(j.amount) || 0) - paidOf(j)) });
  J.collectedOn = dk => { let m = 0; for (const j of db.jobs) for (const p of j.payments || []) if (day(p.ts) === dk) m += Number(p.amount) || 0; return m; };

  const STATUS = ['pending', 'ready', 'delivered'];
  function stats() {
    const today = day(); let open = 0, ready = 0, dueTotal = 0, created = 0, delivered = 0; const dueBy = new Map();
    for (const j of db.jobs) {
      const v = view(j);
      if (j.status !== 'delivered') { open++; if (j.status === 'ready') ready++; }
      if (v.balance > 0) { dueTotal += v.balance; const k = (j.phone || j.customer || '?').trim() || '?'; const c = dueBy.get(k) || { name: j.customer || j.phone || 'Customer', phone: j.phone || '', due: 0, jobs: 0 }; c.due += v.balance; c.jobs++; dueBy.set(k, c); }
      if (day(j.created) === today) created++;
      if (j.deliveredAt && day(j.deliveredAt) === today) delivered++;
    }
    return { open, ready, dueTotal, created, delivered, dueCustomers: [...dueBy.values()].sort((a, b) => b.due - a.due), collectedToday: J.collectedOn(today) };
  }
  J.stats = stats;

  handle('jobs-list', wrap(async ({ q, filter } = {}) => {
    q = String(q || '').trim().toLowerCase(); filter = filter || 'open';
    let list = db.jobs.map(view);
    if (filter === 'open') list = list.filter(j => j.status !== 'delivered');
    else if (filter === 'due') list = list.filter(j => j.balance > 0);
    else if (filter === 'delivered') list = list.filter(j => j.status === 'delivered');
    if (q) list = list.filter(j => ((j.customer || '') + ' ' + (j.phone || '') + ' ' + (j.note || '') + ' #' + j.no + ' ' + (j.items || []).map(i => i.name).join(' ')).toLowerCase().includes(q));
    list.sort((a, b) => filter === 'open' ? ((a.due || '9999') < (b.due || '9999') ? -1 : (a.due || '9999') > (b.due || '9999') ? 1 : b.created - a.created) : b.created - a.created);
    return { jobs: list.slice(0, 300), total: list.length, stats: stats(), rates: cfg.rates || [], today: day() };
  }));

  handle('job-save', wrap(async j => {
    const items = (j.items || []).map(i => ({ name: String(i.name || '').trim().slice(0, 60), qty: Math.max(0, Number(i.qty) || 1), price: Math.max(0, Number(i.price) || 0) })).filter(i => i.name || i.price);
    const amount = items.reduce((a, i) => a + i.qty * i.price, 0);
    if (!String(j.customer || '').trim() && !String(j.phone || '').trim() && !items.length) throw new Error('Enter the customer name or the work.');
    const phone = String(j.phone || '').replace(/[^\d+]/g, '').slice(0, 16);
    let rec;
    if (j.id) {
      rec = db.jobs.find(x => x.id === j.id); if (!rec) throw new Error('Job not found.');
      Object.assign(rec, { customer: String(j.customer || '').trim().slice(0, 60), phone, note: String(j.note || '').slice(0, 200), items, amount, due: j.due || '' });
    } else {
      rec = { id: crypto.randomBytes(5).toString('hex'), no: db.next++, created: Date.now(), customer: String(j.customer || '').trim().slice(0, 60), phone, note: String(j.note || '').slice(0, 200),
        items, amount, due: j.due || '', status: 'pending', payments: [] };
      const adv = Number(j.paid) || 0; if (adv > 0) rec.payments.push({ ts: Date.now(), amount: Math.min(adv, amount || adv), note: 'Advance' });
      db.jobs.push(rec);
    }
    save(); ui({ stats: true });
    return { ok: true, msg: j.id ? 'Job updated' : 'Job #' + rec.no + ' added', job: view(rec) };
  }));
  handle('job-pay', wrap(async ({ id, amount, note }) => {
    const j = db.jobs.find(x => x.id === id); if (!j) throw new Error('Job not found.');
    const v = view(j); amount = Number(amount);
    if (!(amount > 0)) throw new Error('Enter the amount received.');
    j.payments.push({ ts: Date.now(), amount: Math.min(amount, Math.max(v.balance, 0) || amount), note: String(note || 'Payment').slice(0, 40) });
    save(); ui({ stats: true }); return { ok: true, msg: rupee(Math.min(amount, v.balance || amount)) + ' received' };
  }));
  handle('job-status', wrap(async ({ id, status }) => {
    const j = db.jobs.find(x => x.id === id); if (!j || !STATUS.includes(status)) throw new Error('Job not found.');
    j.status = status; if (status === 'ready') j.readyAt = Date.now(); if (status === 'delivered') j.deliveredAt = Date.now(); else delete j.deliveredAt;
    save(); ui({ stats: true }); return { ok: true, msg: 'Job #' + j.no + ' is ' + status };
  }));
  handle('job-delete', wrap(async ({ id }) => {
    adminOnly(); const i = db.jobs.findIndex(x => x.id === id); if (i < 0) throw new Error('Job not found.');
    db.jobs.splice(i, 1); save(); ui({ stats: true }); return { ok: true, msg: 'Job deleted' };
  }));

  // ------------------------------------------------------------ rate card
  cfg.rates = cfg.rates || [];
  handle('rates-get', () => ({ rates: cfg.rates, shop: cfg.receipt ? cfg.receipt.shopName : '' }));
  handle('rates-set', wrap(async ({ rates }) => {
    adminOnly();
    cfg.rates = (rates || []).map(r => ({ id: r.id || crypto.randomBytes(3).toString('hex'), name: String(r.name || '').trim().slice(0, 50), price: Math.max(0, Number(r.price) || 0) })).filter(r => r.name).slice(0, 200);
    saveCfg(); return { ok: true, msg: 'Rate card saved' };
  }));

  // ------------------------------------------------------------ printing helper (hidden window -> print)
  const MICRONS_PER_PX = 264.583;
  async function printHtml(html, o = {}) {
    const bw = new BrowserWindow({ show: !!o.show, width: o.width || 420, height: o.height || 700, title: o.title || 'Cafe Studio', autoHideMenuBar: true,
      webPreferences: { sandbox: true, contextIsolation: true, javascript: true } });
    try {
      await bw.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
      if (o.show) return { ok: true, window: bw };
      const wc = bw.webContents;
      const hpx = await wc.executeJavaScript('Math.ceil(document.documentElement.scrollHeight)');
      const opts = { silent: !!o.silent, printBackground: true, margins: { marginType: 'none' } };
      if (o.deviceName) opts.deviceName = o.deviceName;
      if (o.widthMm) opts.pageSize = { width: Math.round(o.widthMm * 1000), height: Math.max(40000, Math.round((hpx + 6) * MICRONS_PER_PX)) };
      else if (o.paper) opts.pageSize = o.paper;
      const res = await new Promise(r => wc.print(opts, (ok, reason) => r({ ok, reason })));
      return res;
    } finally { if (!o.show) setTimeout(() => { try { bw.destroy(); } catch (e) {} }, 400); }
  }
  J.printHtml = printHtml;

  // ------------------------------------------------------------ receipt
  cfg.receipt = Object.assign({ shopName: 'My Shop', phone: '', address: '', footer: 'Thank you! Visit again.', width: 58, printer: '', direct: true, qrText: '', showQr: true }, cfg.receipt || {});
  async function receiptHtml(j) {
    const r = cfg.receipt, w = r.width === 80 ? 72 : 48, v = view(j);
    let qr = '';
    if (r.showQr && r.qrText) { try { qr = await require('qrcode').toDataURL(r.qrText, { margin: 0, width: 150 }); } catch (e) {} }
    const d = new Date(j.created), ds = d.toLocaleDateString('en-IN') + ' ' + d.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' });
    const rows = (j.items || []).map(i => `<tr><td class="n">${esc(i.name || 'Work')}${i.qty !== 1 ? ' x' + i.qty : ''}</td><td class="p">${(i.qty * i.price).toFixed(2)}</td></tr>`).join('');
    return `<!doctype html><html><head><meta charset="utf-8"><style>
      @page{margin:0}*{box-sizing:border-box}body{margin:0;padding:2mm 0 4mm;width:${w}mm;font:12px/1.3 "Segoe UI",Arial,sans-serif;color:#000}
      .c{text-align:center}.shop{font-weight:700;font-size:15px}.tok{font-size:30px;font-weight:800;margin:4px 0}.hr{border-top:1px dashed #000;margin:5px 0}
      table{width:100%;border-collapse:collapse}td{padding:1px 0;vertical-align:top}td.p{text-align:right;white-space:nowrap;padding-left:6px}td.n{word-break:break-word}
      .tot td{font-weight:700;font-size:13px}.sm{font-size:10.5px}img{width:24mm;height:24mm;display:block;margin:5px auto 0}</style></head><body>
      <div class="c shop">${esc(r.shopName)}</div>${r.address ? `<div class="c sm">${esc(r.address)}</div>` : ''}${r.phone ? `<div class="c sm">Ph: ${esc(r.phone)}</div>` : ''}
      <div class="hr"></div><div class="c sm">TOKEN</div><div class="c tok">#${j.no}</div><div class="c sm">${esc(ds)}</div>
      ${j.customer || j.phone ? `<div>${esc(j.customer || '')}${j.phone ? ' · ' + esc(j.phone) : ''}</div>` : ''}${j.note ? `<div class="sm">${esc(j.note)}</div>` : ''}
      <div class="hr"></div><table>${rows}</table><div class="hr"></div>
      <table class="tot"><tr><td>Total</td><td class="p">${rupee(v.amount)}</td></tr>${v.paid ? `<tr><td>Paid</td><td class="p">${rupee(v.paid)}</td></tr>` : ''}<tr><td>${v.balance > 0 ? 'Balance due' : 'Fully paid'}</td><td class="p">${v.balance > 0 ? rupee(v.balance) : '✓'}</td></tr></table>
      ${j.due ? `<div class="c sm" style="margin-top:4px">Ready by: ${esc(j.due)}</div>` : ''}${qr ? `<img src="${qr}" alt="">` : ''}
      ${r.footer ? `<div class="hr"></div><div class="c sm">${esc(r.footer)}</div>` : ''}</body></html>`;
  }
  J.receiptHtml = receiptHtml;
  handle('receipt-get', () => cfg.receipt);
  handle('receipt-set', wrap(async p => {
    adminOnly();
    const r = cfg.receipt;
    for (const k of ['shopName', 'phone', 'address', 'footer', 'printer', 'qrText']) if (k in p) r[k] = String(p[k] || '').slice(0, 200);
    if ('width' in p) r.width = Number(p.width) === 80 ? 80 : 58;
    for (const k of ['direct', 'showQr']) if (k in p) r[k] = !!p[k];
    saveCfg(); return { ok: true, msg: '' };
  }));
  handle('job-receipt', wrap(async ({ id, preview }) => {
    const j = db.jobs.find(x => x.id === id); if (!j) throw new Error('Job not found.');
    const html = await receiptHtml(j), r = cfg.receipt;
    if (preview) { await printHtml(html, { show: true, title: 'Receipt #' + j.no, width: 360, height: 640 }); return { ok: true, msg: '' }; }
    const res = await printHtml(html, { silent: !!r.direct, deviceName: r.printer || undefined, widthMm: r.width });
    if (res.ok) { ctx.F().count(ctx.lastTool(), 'prints', 1); return { ok: true, msg: 'Receipt #' + j.no + ' printed' }; }
    return { ok: false, msg: res.reason && res.reason !== 'cancelled' ? 'Print failed: ' + res.reason : '' };
  }));
  handle('rates-print', wrap(async () => {
    const rates = cfg.rates || []; if (!rates.length) throw new Error('Add items to the rate card first.');
    const r = cfg.receipt;
    const html = `<!doctype html><html><head><meta charset="utf-8"><style>@page{size:A4;margin:16mm}body{font:15px/1.5 "Segoe UI",Arial,sans-serif;color:#111}
      h1{text-align:center;margin:0;font-size:30px}.s{text-align:center;color:#555;margin:2px 0 14px}table{width:100%;border-collapse:collapse;margin-top:10px}
      td{padding:9px 6px;border-bottom:1px solid #ddd;font-size:17px}td.p{text-align:right;font-weight:700;white-space:nowrap}h2{text-align:center;margin:18px 0 0;font-size:20px;letter-spacing:.12em}</style></head><body>
      <h1>${esc(r.shopName)}</h1><div class="s">${esc(r.address || '')}${r.phone ? ' · Ph: ' + esc(r.phone) : ''}</div><h2>RATE LIST</h2>
      <table>${rates.map(x => `<tr><td>${esc(x.name)}</td><td class="p">${rupee(x.price)}</td></tr>`).join('')}</table></body></html>`;
    const res = await printHtml(html, { paper: 'A4' });
    return res.ok ? { ok: true, msg: 'Rate list sent to printer' } : { ok: false, msg: res.reason && res.reason !== 'cancelled' ? 'Print failed: ' + res.reason : '' };
  }));

  // ------------------------------------------------------------ WhatsApp messages
  cfg.waTemplates = Object.assign({
    ready: 'Hello {name}, your work (token #{token}) is ready. Amount ₹{amount}, balance ₹{balance}. - {shop}',
    due: 'Hello {name}, a gentle reminder: ₹{balance} is pending for token #{token}. Please pay when you visit. - {shop}',
    thanks: 'Thank you {name} for visiting {shop}! Token #{token}, paid ₹{paid}.',
  }, cfg.waTemplates || {});
  cfg.waMode = cfg.waMode || 'app';
  cfg.countryCode = cfg.countryCode || '91';
  const fill = (t, j) => { const v = view(j); const map = { name: j.customer || 'Customer', amount: v.amount, paid: v.paid, balance: v.balance, token: j.no, due: j.due || '', shop: cfg.receipt.shopName }; return String(t).replace(/\{(\w+)\}/g, (m, k) => (k in map ? map[k] : m)); };
  const normPhone = p => { let d = String(p || '').replace(/\D/g, ''); if (!d) return ''; if (d.length === 10) d = cfg.countryCode + d; else if (d.length === 11 && d[0] === '0') d = cfg.countryCode + d.slice(1); return d; };
  J.waUrl = (j, tpl, mode) => {
    const ph = normPhone(j.phone); if (!ph) throw new Error('This job has no phone number.');
    const text = encodeURIComponent(fill(cfg.waTemplates[tpl] || tpl, j));
    mode = mode || cfg.waMode;
    return mode === 'browser' ? 'https://wa.me/' + ph + '?text=' + text : mode === 'desktop' ? 'whatsapp://send?phone=' + ph + '&text=' + text : 'https://web.whatsapp.com/send?phone=' + ph + '&text=' + text;
  };
  handle('wa-get', () => ({ templates: cfg.waTemplates, mode: cfg.waMode, countryCode: cfg.countryCode }));
  handle('wa-set', wrap(async p => {
    adminOnly();
    for (const k of ['ready', 'due', 'thanks']) if (p.templates && typeof p.templates[k] === 'string') cfg.waTemplates[k] = p.templates[k].slice(0, 500);
    if (['app', 'browser', 'desktop'].includes(p.mode)) cfg.waMode = p.mode;
    if (/^\d{1,3}$/.test(p.countryCode || '')) cfg.countryCode = p.countryCode;
    saveCfg(); return { ok: true, msg: '' };
  }));
  handle('job-whatsapp', wrap(async ({ id, tpl }) => {
    const j = db.jobs.find(x => x.id === id); if (!j) throw new Error('Job not found.');
    const url = J.waUrl(j, tpl || 'ready');
    if (url.startsWith('https://web.whatsapp.com/')) {
      const w = new BrowserWindow({ width: 1100, height: 760, autoHideMenuBar: true, title: 'WhatsApp', webPreferences: { backgroundThrottling: false } });
      w.loadURL(url);
    } else shell.openExternal(url);
    return { ok: true, msg: 'Opening WhatsApp for ' + (j.customer || j.phone) };
  }));

  J.summaryData = () => stats();
  return J;
};
