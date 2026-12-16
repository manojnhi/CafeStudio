'use strict';
// Daily summary sent to the owner's phone by Telegram and/or email.
const { app, ipcMain, safeStorage } = require('electron');
const http = require('http');
const https = require('https');

module.exports = function init(ctx) {
  const { cfg, saveCfg, log } = ctx;
  const S = {};
  const handle = (ch, fn) => { ctx.handlers[ch] = fn; ipcMain.handle(ch, fn); };
  const wrap = fn => async (e, arg) => { try { return await fn(arg); } catch (err) { log('app', 'Summary: ' + err.message); return { ok: false, msg: err.message }; } };
  const rupee = n => '₹' + Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 });

  cfg.summary = Object.assign({ enabled: false, time: '21:30', telegram: { chatId: '', token: '' }, email: { host: '', port: 587, secure: false, user: '', pass: '', to: '', from: '' } }, cfg.summary || {});
  cfg.summary.telegram = Object.assign({ chatId: '', token: '' }, cfg.summary.telegram);
  cfg.summary.email = Object.assign({ host: '', port: 587, secure: false, user: '', pass: '', to: '', from: '' }, cfg.summary.email);

  // secrets are encrypted with Windows (DPAPI) when available
  const seal = v => { if (!v) return ''; try { if (safeStorage.isEncryptionAvailable()) return 'enc:' + safeStorage.encryptString(v).toString('base64'); } catch (e) {} return 'raw:' + Buffer.from(v).toString('base64'); };
  const open = v => { if (!v) return ''; try { if (v.startsWith('enc:')) return safeStorage.decryptString(Buffer.from(v.slice(4), 'base64')); if (v.startsWith('raw:')) return Buffer.from(v.slice(4), 'base64').toString(); } catch (e) {} return ''; };

  S.build = () => {
    const hi = cfg.lang === 'hi', r = ctx.F().report(), js = ctx.jobs.stats(), d = new Date();
    const L = hi
      ? { t: 'आज का हिसाब', e: 'कमाई', p: 'प्रिंट', s: 'स्कैन', bg: 'बैकग्राउंड हटाए', f: 'आईं फाइलें', j: 'काम', n: 'नए', dl: 'दिए गए', o: 'बाकी', rd: 'तैयार', u: 'उधार बाकी', c: 'ग्राहक', top: 'सबसे ज़्यादा बाकी', m: 'इस महीने' }
      : { t: 'Daily summary', e: 'Earnings', p: 'Prints', s: 'Scans', bg: 'Background removals', f: 'Files received', j: 'Jobs', n: 'new', dl: 'delivered', o: 'open', rd: 'ready', u: 'Outstanding (udhaar)', c: 'customers', top: 'Highest dues', m: 'This month' };
    const sum = k => r.rows.reduce((a, x) => a + (x[k] || 0), 0);
    const lines = [
      '☕ Cafe Studio — ' + L.t + ' (' + d.toLocaleDateString(hi ? 'hi-IN' : 'en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) + ')',
      '',
      L.e + ': ' + rupee(r.todayAmount),
      L.p + ': ' + sum('prints') + ' · ' + L.s + ': ' + sum('scans') + ' · ' + L.bg + ': ' + sum('bg') + ' · ' + L.f + ': ' + sum('received'),
      L.j + ': ' + js.created + ' ' + L.n + ' · ' + js.delivered + ' ' + L.dl + ' · ' + js.open + ' ' + L.o + ' (' + js.ready + ' ' + L.rd + ')',
      L.u + ': ' + rupee(js.dueTotal) + ' — ' + js.dueCustomers.length + ' ' + L.c,
    ];
    if (js.dueCustomers.length) lines.push('', L.top + ':', ...js.dueCustomers.slice(0, 5).map(c => '• ' + c.name + (c.phone ? ' (' + c.phone + ')' : '') + ' — ' + rupee(c.due)));
    lines.push('', L.m + ': ' + rupee(r.monthAmount));
    return lines.join('\n');
  };

  function post(url, body) {
    return new Promise((resolve, reject) => {
      const u = new URL(url), lib = u.protocol === 'http:' ? http : https, data = JSON.stringify(body);
      const req = lib.request({ method: 'POST', hostname: u.hostname, port: u.port || (u.protocol === 'http:' ? 80 : 443), path: u.pathname + u.search, timeout: 15000, headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } }, res => {
        let d = ''; res.setEncoding('utf8'); res.on('data', c => { d += c; }); res.on('end', () => (res.statusCode === 200 ? resolve(d) : reject(new Error('Telegram said: ' + (JSON.parse(d || '{}').description || 'HTTP ' + res.statusCode)))));
      });
      req.on('timeout', () => req.destroy(new Error('The request timed out. Check the internet connection.'))); req.on('error', reject); req.end(data);
    });
  }
  S.sendTelegram = async text => {
    const t = cfg.summary.telegram, token = open(t.token);
    if (!token || !t.chatId) throw new Error('Telegram is not set up (bot token and chat ID).');
    const base = process.env.CAFE_TG_BASE || 'https://api.telegram.org';
    await post(base + '/bot' + token + '/sendMessage', { chat_id: t.chatId, text });
  };
  S.sendEmail = async text => {
    const m = cfg.summary.email;
    if (!m.host || !m.to) throw new Error('Email is not set up (server and recipient).');
    const nm = require('nodemailer');
    const tr = nm.createTransport({ host: m.host, port: Number(m.port) || 587, secure: !!m.secure, auth: m.user ? { user: m.user, pass: open(m.pass) } : undefined, connectionTimeout: 15000, greetingTimeout: 15000 });
    await tr.sendMail({ from: m.from || m.user || 'cafe-studio@localhost', to: m.to, subject: 'Cafe Studio — ' + (cfg.lang === 'hi' ? 'आज का हिसाब' : 'daily summary'), text });
  };
  S.sendAll = async (channels) => {
    const text = S.build(), done = [], errs = [];
    for (const ch of channels || ['telegram', 'email']) {
      const on = ch === 'telegram' ? (cfg.summary.telegram.chatId && cfg.summary.telegram.token) : (cfg.summary.email.host && cfg.summary.email.to);
      if (!on) continue;
      try { await (ch === 'telegram' ? S.sendTelegram(text) : S.sendEmail(text)); done.push(ch); } catch (e) { errs.push(ch + ': ' + e.message); }
    }
    return { done, errs, text };
  };

  handle('summary-get', () => { const s = cfg.summary; return { enabled: s.enabled, time: s.time, telegram: { chatId: s.telegram.chatId, hasToken: !!s.telegram.token }, email: { host: s.email.host, port: s.email.port, secure: s.email.secure, user: s.email.user, to: s.email.to, from: s.email.from, hasPass: !!s.email.pass }, last: cfg.summaryLast || '' }; });
  handle('summary-set', wrap(async p => {
    if (ctx.F().locked()) throw new Error('Staff mode is on. Unlock with the admin PIN to do this.');
    const s = cfg.summary;
    if ('enabled' in p) s.enabled = !!p.enabled;
    if (/^\d{2}:\d{2}$/.test(p.time || '')) s.time = p.time;
    if (p.telegram) { if ('chatId' in p.telegram) s.telegram.chatId = String(p.telegram.chatId).trim().slice(0, 40); if (p.telegram.token) s.telegram.token = seal(String(p.telegram.token).trim()); if (p.telegram.clear) s.telegram.token = ''; }
    if (p.email) { for (const k of ['host', 'user', 'to', 'from']) if (k in p.email) s.email[k] = String(p.email[k]).trim().slice(0, 120); if ('port' in p.email) s.email.port = Number(p.email.port) || 587; if ('secure' in p.email) s.email.secure = !!p.email.secure; if (p.email.pass) s.email.pass = seal(String(p.email.pass)); if (p.email.clear) s.email.pass = ''; }
    saveCfg(); return { ok: true, msg: 'Saved' };
  }));
  handle('summary-test', wrap(async ({ channel }) => {
    const r = await S.sendAll(channel ? [channel] : undefined);
    if (r.errs.length) return { ok: false, msg: r.errs.join(' · ') };
    if (!r.done.length) return { ok: false, msg: 'Set up Telegram or email first.' };
    return { ok: true, msg: 'Summary sent by ' + r.done.join(' and ') };
  }));
  handle('summary-preview', () => ({ text: S.build() }));

  S.tick = async () => {
    const s = cfg.summary; if (!s.enabled) return;
    const now = new Date(), today = now.getFullYear() + '-' + (now.getMonth() + 1) + '-' + now.getDate();
    const [h, m] = s.time.split(':').map(Number);
    if (cfg.summaryLast === today || now.getHours() * 60 + now.getMinutes() < h * 60 + m) return;
    cfg.summaryLast = today; saveCfg();
    const r = await S.sendAll(); log('app', 'Daily summary: ' + (r.done.length ? 'sent by ' + r.done.join(', ') : 'nothing sent') + (r.errs.length ? ' (' + r.errs.join('; ') + ')' : ''));
    if (r.errs.length && !r.done.length) { cfg.summaryLast = ''; saveCfg(); }   // retry on the next tick
  };
  S.start = () => { setInterval(() => S.tick().catch(() => {}), 45000); setTimeout(() => S.tick().catch(() => {}), 25000); };
  S.secrets = () => ({ telegramToken: '', emailPass: '' });
  return S;
};
