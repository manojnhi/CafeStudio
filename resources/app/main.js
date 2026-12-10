'use strict';
// Cafe Studio — desktop control app for all Shop-PC tools.
// Replaces scan-bridge.ps1's web server (port 8765) with a fast Node server, starts/stops the
// BG remover server (bg_server.py, ports 5005/5006) and shows every tool inside one window.
const { app, BrowserWindow, WebContentsView, ipcMain, Menu, shell, dialog, session, clipboard, nativeTheme } = require('electron');
const path = require('path');
const fs = require('fs');
const fsp = fs.promises;
const http = require('http');
const os = require('os');
const { spawn, execFile } = require('child_process');

const IS_WIN = process.platform === 'win32';
const BRIDGE_PORT = 8765, BG_PORT = 5005, LAN_PORT = 5006;
const SIDEBAR = 64, SIDE_OPEN = 248, TOPBAR = 44;   // left rail: icons only, opens over the tool on hover
const ORIGIN = 'http://127.0.0.1:' + BRIDGE_PORT;

app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-background-timer-throttling');
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
// Plain Chrome user agent so WhatsApp Web and other sites treat the app like Chrome.
app.userAgentFallback = app.userAgentFallback.replace(/\s*(Electron|ShopPC|shop-pc|cafe-studio|CafeStudio|Cafe Studio)\/\S+/gi, '');

if (!app.requestSingleInstanceLock()) { app.quit(); }

// ---------------------------------------------------------------- tools
const TOOLS = [
  { id: 'passport', name: 'Passport Photo', desc: 'Photo kheencho, background hatao, sheet print karo', route: '/', find: { exact: 'passport-photo-tool.html', re: /passport/i }, color: '#0E9BD0', preload: true },
  { id: 'print', name: 'WhatsApp Print', desc: 'Aadhaar, ID card aur document scan karke print', route: '/print', find: { exact: 'whatsapp-print.html', re: /whatsapp.*print/i }, color: '#D3246F', preload: true },
  { id: 'resize', name: 'Photo & Document', desc: 'Photo/document ka size aur KB set karo', route: '/photo-document-resize', find: { exact: 'photo-document-resize.html' }, color: '#E0A40B' },
  { id: 'pdf', name: 'PDF & Image Editor', desc: 'PDF jodo, todo, image edit aur scan', route: '/pdf-image-editor', find: { exact: 'pdf-image-editor.html' }, color: '#3B4A6B' },
  { id: 'letter', name: 'Application Letter', desc: 'Arzi, application aur patra turant banao', route: '/application-letter-generator', find: { exact: 'application-letter-generator.html' }, color: '#1F8A5B' },
  { id: 'sender', name: 'Phone Sender', desc: 'Grahak ke phone wala bhejne ka page', route: '/index', find: { exact: 'index.html' }, color: '#7A5AE0' },
];

// ---------------------------------------------------------------- config
const CFG_FILE = path.join(app.getPath('userData'), 'config.json');
let cfg = { toolsDir: '', zoom: {}, autoBg: true, theme: 'system' };
try { cfg = Object.assign(cfg, JSON.parse(fs.readFileSync(CFG_FILE, 'utf8'))); } catch (e) {}
if (process.env.CAFE_THEME) cfg.theme = process.env.CAFE_THEME;
let saveT = null;
function saveCfg() { clearTimeout(saveT); saveT = setTimeout(() => { fsp.writeFile(CFG_FILE, JSON.stringify(cfg, null, 2)).catch(() => {}); }, 300); }

function looksLikeTools(d) {
  try { return !!d && fs.existsSync(path.join(d, 'bg_server.py')) || TOOLS.some(t => fs.existsSync(path.join(d, t.find.exact))); } catch (e) { return false; }
}
function resolveToolsDir() {
  const exeDir = path.dirname(process.execPath);
  const cands = [cfg.toolsDir, process.env.SHOP_PC_TOOLS, path.join(exeDir, 'tools'), exeDir, path.join(exeDir, 'Shop-PC'),
    path.join(exeDir, '..', 'Shop-PC'), path.join(__dirname, '..', 'tools'), path.join(__dirname, '..', '..', 'Shop-PC')];
  for (const c of cands) if (c && looksLikeTools(c)) return path.resolve(c);
  return '';
}
let toolsDir = resolveToolsDir();

// newest matching file (same rule as scan_bridge.bat: an updated copy is never ignored)
function toolFile(t) {
  if (!toolsDir) return null;
  const exact = path.join(toolsDir, t.find.exact);
  if (t.find.re) {
    try {
      let best = null;
      for (const n of fs.readdirSync(toolsDir)) {
        if (!/\.html$/i.test(n) || !t.find.re.test(n) || /sender/i.test(n)) continue;
        const st = fs.statSync(path.join(toolsDir, n));
        if (!best || st.mtimeMs > best.m) best = { p: path.join(toolsDir, n), m: st.mtimeMs };
      }
      if (best) return best.p;
    } catch (e) {}
  }
  return fs.existsSync(exact) ? exact : null;
}

// ---------------------------------------------------------------- logs
const LOGS = { bridge: [], bg: [], app: [] };
function log(ch, msg) {
  if (process.env.SHOP_PC_TEST_OPEN) console.log('[' + ch + '] ' + msg);
  const line = new Date().toLocaleTimeString('en-IN', { hour12: false }) + '  ' + String(msg).replace(/\s+$/, '');
  const a = LOGS[ch]; a.push(line); if (a.length > 400) a.splice(0, a.length - 400);
  sendShell('log', { ch, line });
}

// ---------------------------------------------------------------- server status
const status = {
  bridge: { state: 'off', msg: 'Shuru ho raha hai…' },
  bg: { state: 'off', msg: 'Band hai' },
  lan: { state: 'off', msg: 'Band hai', ip: '' },
};
function setStatus(k, patch) {
  const cur = status[k], next = Object.assign({}, cur, patch);
  if (JSON.stringify(cur) === JSON.stringify(next)) return;
  status[k] = next; pushState();
}

// ---------------------------------------------------------------- the local bridge server (8765)
const pageCache = new Map(); // path -> {m, buf}
async function readPage(p) {
  const st = await fsp.stat(p);
  const c = pageCache.get(p);
  if (c && c.m === st.mtimeMs) return c.buf;
  const buf = await fsp.readFile(p);
  pageCache.set(p, { m: st.mtimeMs, buf });
  return buf;
}
function baseHeaders(type, len) {
  return { 'Content-Type': type, 'Content-Length': len, 'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Private-Network': 'true', 'Access-Control-Allow-Headers': '*', 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS' };
}
function send(res, code, type, body) { const b = Buffer.isBuffer(body) ? body : Buffer.from(String(body), 'utf8'); res.writeHead(code, baseHeaders(type, b.length)); res.end(b); }
function text(res, code, msg) { send(res, code, 'text/plain; charset=utf-8', msg); }
function localOrigin(req) { const o = req.headers.origin; return !o || o === 'null' || /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(o); }

let scanBusy = null;
function runScan() {
  if (!IS_WIN) return Promise.resolve({ code: 500, msg: 'Scanner sirf Windows par chalta hai.' });
  const out = path.join(os.tmpdir(), 'shoppc-scan-' + Date.now() + '-' + Math.random().toString(36).slice(2) + '.png');
  const ps1 = path.join(__dirname, 'scan-once.ps1');
  return new Promise(resolve => {
    log('bridge', 'Scan shuru…');
    const p = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', ps1, '-Out', out, '-Root', toolsDir || __dirname], { windowsHide: true });
    let err = '';
    p.stdout.on('data', d => String(d).split(/\r?\n/).filter(Boolean).forEach(l => log('bridge', l)));
    p.stderr.on('data', d => { err += d; });
    const killer = setTimeout(() => { try { process.kill(p.pid); } catch (e) {} }, 4 * 60 * 1000);
    p.on('close', async code => {
      clearTimeout(killer);
      try {
        if (code === 0) {
          const buf = await fsp.readFile(out);
          fsp.unlink(out).catch(() => {});
          log('bridge', 'Scan mil gaya (' + Math.round(buf.length / 1024) + ' KB)');
          return resolve({ code: 200, buf, type: buf[0] === 0x89 && buf[1] === 0x50 ? 'image/png' : 'image/jpeg' });
        }
      } catch (e) { err = err || e.message; }
      fsp.unlink(out).catch(() => {});
      if (code === 3) { log('bridge', 'Scan cancel hua'); return resolve({ code: 204 }); }
      const m = (err.trim() || 'Scanner failed (code ' + code + ')');
      log('bridge', 'Scan error: ' + m);
      resolve({ code: 500, msg: m });
    });
    p.on('error', e => { clearTimeout(killer); resolve({ code: 500, msg: 'PowerShell nahi chala: ' + e.message }); });
  });
}

const PAGE_ROUTES = {
  '/': 'passport', '/passport-photo-tool.html': 'passport', '/print': 'print', '/whatsapp-print.html': 'print',
  '/photo-document-resize': 'resize', '/photo-document-resize.html': 'resize', '/pdf-image-editor': 'pdf', '/pdf-image-editor.html': 'pdf',
  '/application-letter-generator': 'letter', '/application-letter-generator.html': 'letter', '/index': 'sender', '/index.html': 'sender', '/home': 'sender', '/home.html': 'sender',
};

async function handle(req, res) {
  const u = new URL(req.url, ORIGIN);
  const p = u.pathname;
  if (req.method === 'OPTIONS') return send(res, 204, 'text/plain', '');
  if (p === '/api/bg-restart' && (req.method === 'POST' || req.method === 'GET')) {
    if (!localOrigin(req)) return text(res, 403, 'Not allowed.');
    text(res, 200, 'restarting');
    setTimeout(() => bg.restart(), 300);
    return;
  }
  if (req.method !== 'GET') return text(res, 405, 'Only GET requests are supported.');
  if (p.toLowerCase() === '/api/qrkeys' || p.toLowerCase() === '/api/qrkeys/set') {
    if (!localOrigin(req)) return text(res, 403, 'Not allowed.');
    const f = toolsDir ? path.join(toolsDir, 'shop-qr-keys.json') : null;
    if (!f) return send(res, 204, 'text/plain', '');
    if (p.toLowerCase() === '/api/qrkeys') {
      try { return send(res, 200, 'application/json; charset=utf-8', await fsp.readFile(f)); } catch (e) { return send(res, 204, 'text/plain', ''); }
    }
    const d = u.searchParams.get('d') || '';
    try { const o = JSON.parse(d); if (o.priv && o.pub && o.topic) { await fsp.writeFile(f, d, 'utf8'); return text(res, 200, 'saved'); } } catch (e) {}
    return text(res, 400, 'Invalid key data.');
  }
  if (p === '/api/scan') {
    if (scanBusy) { await scanBusy.catch(() => {}); }
    scanBusy = runScan();
    const r = await scanBusy; scanBusy = null;
    if (r.code === 200) return send(res, 200, r.type, r.buf);
    if (r.code === 204) return send(res, 204, 'text/plain', '');
    return text(res, 500, r.msg);
  }
  if (p === '/api/ping') return text(res, 200, 'ok');
  const id = PAGE_ROUTES[p.toLowerCase()];
  if (id) {
    const t = TOOLS.find(x => x.id === id), f = toolFile(t);
    if (!f) return text(res, 404, t.find.exact + ' tools folder mein nahi mili.');
    try { return send(res, 200, 'text/html; charset=utf-8', await readPage(f)); } catch (e) { return text(res, 500, e.message); }
  }
  return text(res, 404, 'Not found.');
}

let server = null;
function killPortOwner(ports) {
  if (!IS_WIN) return Promise.resolve();
  const cmd = '@(' + ports.join(',') + ') | ForEach-Object { Get-NetTCPConnection -LocalPort $_ -State Listen -ErrorAction SilentlyContinue | ForEach-Object { if ($_.OwningProcess -ne ' + process.pid + ') { Stop-Process -Id $_.OwningProcess -Force -ErrorAction SilentlyContinue } } }';
  return new Promise(r => execFile('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', cmd], { windowsHide: true, timeout: 15000 }, () => r()));
}
function startBridge(attempt = 0) {
  if (server) { try { server.close(); } catch (e) {} server = null; }
  setStatus('bridge', { state: 'starting', msg: 'Shuru ho raha hai…' });
  const s = http.createServer((req, res) => { handle(req, res).catch(e => { try { text(res, 500, e.message); } catch (x) {} }); });
  s.keepAliveTimeout = 5000;
  s.on('error', async e => {
    if (e.code === 'EADDRINUSE' && attempt < 3) {
      log('bridge', 'Port ' + BRIDGE_PORT + ' pehle se busy (purana Scan Bridge?) — band karke dobara…');
      await killPortOwner([BRIDGE_PORT]);
      setTimeout(() => startBridge(attempt + 1), 900);
    } else {
      log('bridge', 'Bridge error: ' + e.message);
      setStatus('bridge', { state: 'error', msg: 'Port ' + BRIDGE_PORT + ' nahi mila' });
    }
  });
  s.listen(BRIDGE_PORT, '127.0.0.1', () => {
    server = s;
    log('bridge', 'Tools server chalu: ' + ORIGIN);
    setStatus('bridge', { state: 'on', msg: 'Chalu · port ' + BRIDGE_PORT });
    // views that failed to load while the server was down get reloaded
    for (const [id, v] of views) if (v.failed) { v.failed = false; v.view.webContents.reload(); }
  });
}

// ---------------------------------------------------------------- BG remover server (5005 + 5006)
function ping(port, p = '/ping', ms = 900) {
  return new Promise(resolve => {
    const r = http.get({ host: '127.0.0.1', port, path: p, timeout: ms }, res => {
      let d = ''; res.setEncoding('utf8'); res.on('data', c => { if (d.length < 4000) d += c; }); res.on('end', () => resolve({ ok: res.statusCode === 200, body: d }));
    });
    r.on('timeout', () => { r.destroy(); resolve({ ok: false }); });
    r.on('error', () => resolve({ ok: false }));
  });
}
function run(cmd, args, ms = 20000) {
  return new Promise(r => execFile(cmd, args, { windowsHide: true, timeout: ms }, (e, so, se) => r({ ok: !e, out: String(so || '') + String(se || '') })));
}

const bg = {
  child: null, py: null, wanted: false, restarts: [], setup: null,
  async findPython() {
    if (this.py) return this.py;
    if (IS_WIN) {
      for (const v of ['3.13', '3.12', '3.11', '3.10']) {
        const r = await run('py', ['-' + v, '--version'], 8000);
        if (r.ok) { this.py = { cmd: 'py', pre: ['-' + v], label: 'Python ' + v }; return this.py; }
      }
      const r = await run('python', ['--version'], 8000);
      if (r.ok && /3\.1[0-3]\./.test(r.out)) { this.py = { cmd: 'python', pre: [], label: r.out.trim() }; return this.py; }
      return null;
    }
    const r = await run('python3', ['--version'], 8000);
    if (r.ok) { this.py = { cmd: 'python3', pre: [], label: r.out.trim() }; return this.py; }
    return null;
  },
  async start() {
    this.wanted = true;
    if (this.child) return;
    if (!toolsDir || !fs.existsSync(path.join(toolsDir, 'bg_server.py'))) { setStatus('bg', { state: 'error', msg: 'bg_server.py nahi mili' }); return; }
    const already = await ping(BG_PORT);
    if (already.ok) { log('bg', 'BG server pehle se chal raha hai (bahar se).'); return poll(); }
    setStatus('bg', { state: 'starting', msg: 'Python dhoondh raha hai…' });
    const py = await this.findPython();
    if (!py) { this.setup = 'python'; setStatus('bg', { state: 'setup', msg: 'Python 3.10–3.13 install nahi hai' }); log('bg', 'Python 3.13/3.12/3.11/3.10 nahi mila. python.org se Python 3.13 install kariye.'); return; }
    if (this.setup !== 'ok') {
      const chk = await run(py.cmd, py.pre.concat(['-c', 'import rembg, flask, flask_cors, PIL']), 60000);
      if (!chk.ok) { this.setup = 'packages'; setStatus('bg', { state: 'setup', msg: 'Packages install karne hain' }); log('bg', 'rembg / flask packages nahi mile — "BG Setup" chalaiye (internet chahiye, ek baar).'); return; }
      this.setup = 'ok';
    }
    setStatus('bg', { state: 'starting', msg: 'Model load ho raha hai…' });
    log('bg', 'Start: ' + py.label + ' bg_server.py');
    const env = Object.assign({}, process.env, { PYTHONUNBUFFERED: '1', PYTHONIOENCODING: 'utf-8', SHOP_PC_APP: '1' });
    const c = spawn(py.cmd, py.pre.concat(['-u', 'bg_server.py']), { cwd: toolsDir, env, windowsHide: true });
    this.child = c;
    const onData = d => String(d).split(/\r?\n/).filter(l => l.trim()).forEach(l => log('bg', l));
    c.stdout.on('data', onData); c.stderr.on('data', onData);
    c.on('error', e => { log('bg', 'Start error: ' + e.message); });
    c.on('exit', code => {
      if (this.child === c) this.child = null;
      log('bg', 'BG server band hua (code ' + code + ')');
      if (this.wanted && !quitting) {
        const now = Date.now(); this.restarts = this.restarts.filter(t => now - t < 60000);
        if (this.restarts.length < 3) { this.restarts.push(now); setTimeout(() => this.start(), 1200); }
        else setStatus('bg', { state: 'error', msg: 'Baar baar band ho raha hai — Log dekhiye' });
      }
      poll();
    });
  },
  async stop() {
    this.wanted = false;
    const c = this.child; this.child = null;
    if (c) await killTree(c.pid);
    else await killPortOwner([BG_PORT, LAN_PORT]);
    setStatus('bg', { state: 'off', msg: 'Band hai' });
    setStatus('lan', { state: 'off', msg: 'Band hai' });
  },
  async restart() { log('bg', 'Restart…'); this.restarts = []; await this.stop(); setTimeout(() => this.start(), 600); },
};
function killTree(pid) {
  if (!pid) return Promise.resolve();
  if (IS_WIN) return run('taskkill', ['/pid', String(pid), '/t', '/f'], 10000);
  try { process.kill(pid); } catch (e) {}
  return Promise.resolve();
}

let polling = false;
async function poll() {
  if (polling) return; polling = true;
  try {
    const [a, b] = await Promise.all([ping(BG_PORT), ping(LAN_PORT, '/lan-info')]);
    if (a.ok) setStatus('bg', { state: 'on', msg: 'Chalu · BG hatane ko taiyaar' });
    else if (bg.child) setStatus('bg', { state: 'starting', msg: 'Model load ho raha hai…' });
    else if (status.bg.state === 'on' || status.bg.state === 'starting') setStatus('bg', { state: 'off', msg: 'Band hai' });
    if (b.ok) {
      let ip = ''; try { ip = JSON.parse(b.body).ip || ''; } catch (e) {}
      setStatus('lan', { state: 'on', msg: ip ? ip + ':' + LAN_PORT : 'Chalu', ip });
    } else if (status.lan.state === 'on') setStatus('lan', { state: 'off', msg: 'Band hai', ip: '' });
  } finally { polling = false; }
}

// ---------------------------------------------------------------- window + tool views
let win = null, shellCreating = false, quitting = false, active = 'home', overlay = false;
const views = new Map(); // id -> { view, failed }

function sendShell(ch, data) {
  if (win && !win.isDestroyed()) win.webContents.send(ch, data);
  if (ch === 'state' && sideView && !sideView.webContents.isDestroyed()) sideView.webContents.send(ch, data);
}
let pushT = null;
function pushState() { clearTimeout(pushT); pushT = setTimeout(() => sendShell('state', snapshot()), 16); }
function snapshot() {
  return {
    active, toolsDir, version: app.getVersion(), autoBg: !!cfg.autoBg, theme: cfg.theme, dark: nativeTheme.shouldUseDarkColors,
    status,
    tools: TOOLS.map(t => ({ id: t.id, name: t.name, desc: t.desc, color: t.color, available: !!toolFile(t), loaded: views.has(t.id),
      zoom: Math.round((cfg.zoom[t.id] || 1) * 100), title: views.has(t.id) ? views.get(t.id).view.webContents.getTitle() : '' })),
  };
}

function layout() {
  if (!win) return;
  const [w, h] = win.getContentSize();
  const b = { x: SIDEBAR, y: TOPBAR, width: Math.max(0, w - SIDEBAR), height: Math.max(0, h - TOPBAR) };
  for (const [id, v] of views) {
    const show = id === active && !overlay;
    v.view.setVisible(show);
    if (show) v.view.setBounds(b);
  }
  layoutSide();
}
let sideView = null, sideOpen = false;
function layoutSide() {
  if (!win || !sideView) return;
  const [, h] = win.getContentSize();
  sideView.setBounds({ x: 0, y: TOPBAR, width: sideOpen ? SIDE_OPEN : SIDEBAR, height: Math.max(0, h - TOPBAR) });
}

function makeView(t) {
  const view = new WebContentsView({ webPreferences: { backgroundThrottling: false, spellcheck: false, contextIsolation: true, sandbox: true } });
  view.setBackgroundColor('#ffffff');
  const rec = { view, failed: false };
  views.set(t.id, rec);
  win.contentView.addChildView(view);
  if (sideView) win.contentView.addChildView(sideView);   // rail always stays on top of the tools
  const wc = view.webContents;
  wc.setZoomFactor(cfg.zoom[t.id] || 1);
  wc.on('did-fail-load', (e, code, desc, url, main) => { if (main && code !== -3) { rec.failed = true; log('app', t.name + ' load nahi hua: ' + desc); } });
  wc.on('page-title-updated', () => pushState());
  wc.on('did-finish-load', () => { wc.setZoomFactor(cfg.zoom[t.id] || 1); pushState(); });
  wc.on('render-process-gone', (e, d) => { log('app', t.name + ' crash hua (' + d.reason + ') — dobara khol raha hai'); setTimeout(() => { if (!wc.isDestroyed()) wc.reload(); }, 500); });
  wc.loadURL(ORIGIN + t.route);
  layout();
  return rec;
}

function openTool(id) {
  if (id === 'home') { active = 'home'; layout(); pushState(); return; }
  const t = TOOLS.find(x => x.id === id); if (!t) return;
  active = id;
  const rec = views.get(id) || makeView(t);
  layout();
  rec.view.webContents.focus();
  pushState();
}

function currentWC() { const v = views.get(active); return v ? v.view.webContents : null; }

function shortcut(input) {
  if (input.type !== 'keyDown') return false;
  const ctrl = input.control || input.meta;
  const k = input.key;
  if (ctrl && /^[1-7]$/.test(k)) { const i = Number(k) - 1; openTool(i === 0 ? 'home' : (TOOLS[i - 1] || {}).id || 'home'); return true; }
  if (ctrl && (k === 'h' || k === 'H') && !input.shift) { openTool('home'); return true; }
  if (k === 'F5' || (ctrl && (k === 'r' || k === 'R'))) { const wc = currentWC(); if (wc) { input.shift ? wc.reloadIgnoringCache() : wc.reload(); } return true; }
  if (ctrl && (k === '=' || k === '+')) { zoom(0.1); return true; }
  if (ctrl && k === '-') { zoom(-0.1); return true; }
  if (ctrl && k === '0') { zoom(0); return true; }
  if (k === 'F11') { win.setFullScreen(!win.isFullScreen()); return true; }
  if (k === 'F12') { const wc = currentWC(); if (wc) wc.toggleDevTools(); return true; }
  return false;
}
function zoom(d) {
  const wc = currentWC(); if (!wc) return;
  let z = d === 0 ? 1 : Math.round((wc.getZoomFactor() + d) * 10) / 10;
  z = Math.min(2, Math.max(0.5, z));
  wc.setZoomFactor(z); cfg.zoom[active] = z; saveCfg(); pushState();
}

function contextMenu(wc, p) {
  const tpl = [];
  if (p.mediaType === 'image' && p.srcURL) {
    tpl.push({ label: 'Photo copy karo', click: () => wc.copyImageAt(p.x, p.y) });
    tpl.push({ label: 'Photo save karo…', click: () => wc.downloadURL(p.srcURL) });
    tpl.push({ type: 'separator' });
  }
  if (p.isEditable) {
    tpl.push({ label: 'Cut', role: 'cut', enabled: p.editFlags.canCut }, { label: 'Copy', role: 'copy', enabled: p.editFlags.canCopy },
      { label: 'Paste', role: 'paste', enabled: p.editFlags.canPaste }, { type: 'separator' }, { label: 'Sab select', role: 'selectAll' });
  } else if (p.selectionText && p.selectionText.trim()) {
    tpl.push({ label: 'Copy', role: 'copy' });
  }
  if (p.linkURL && /^https?:/.test(p.linkURL)) tpl.push({ label: 'Link copy karo', click: () => clipboard.writeText(p.linkURL) });
  if (tpl.length && tpl[tpl.length - 1].type !== 'separator') tpl.push({ type: 'separator' });
  tpl.push({ label: 'Wapas', enabled: wc.navigationHistory.canGoBack(), click: () => wc.navigationHistory.goBack() },
    { label: 'Reload  (F5)', click: () => wc.reload() });
  Menu.buildFromTemplate(tpl).popup();
}

// every web page (tools, popups, WhatsApp window): context menu, shortcuts, bgserver:// link, popups
app.on('web-contents-created', (e, wc) => {
  if (shellCreating || (win && wc === win.webContents) || (sideView && wc === sideView.webContents)) return;
  wc.on('context-menu', (ev, p) => contextMenu(wc, p));
  wc.on('before-input-event', (ev, input) => { if (views.size && [...views.values()].some(v => v.view.webContents === wc) && shortcut(input)) ev.preventDefault(); });
  wc.on('will-navigate', (ev, url) => { if (/^bgserver:/i.test(url)) { ev.preventDefault(); bg.start(); } });
  wc.setWindowOpenHandler(({ url }) => {
    if (/^bgserver:/i.test(url)) { bg.start(); return { action: 'deny' }; }
    if (/^(mailto|tel|whatsapp|upi|intent):/i.test(url)) { shell.openExternal(url); return { action: 'deny' }; }
    return { action: 'allow', overrideBrowserWindowOptions: { autoHideMenuBar: true, backgroundColor: '#ffffff', webPreferences: { backgroundThrottling: false } } };
  });
});

function chrome() { return nativeTheme.shouldUseDarkColors ? { color: '#17191E', symbolColor: '#E8EBF1' } : { color: '#F4F6F9', symbolColor: '#1B2436' }; }
function applyTheme() {
  nativeTheme.themeSource = ['light', 'dark'].includes(cfg.theme) ? cfg.theme : 'system';
}
nativeTheme.on('updated', () => {
  if (win && !win.isDestroyed()) { try { win.setTitleBarOverlay(chrome()); } catch (e) {} win.setBackgroundColor(chrome().color); }
  pushState();
});
function createWindow() {
  shellCreating = true;
  win = new BrowserWindow({
    width: 1360, height: 860, minWidth: 980, minHeight: 620, show: false, backgroundColor: chrome().color,
    title: 'Cafe Studio', icon: path.join(__dirname, 'icon.png'),
    titleBarStyle: 'hidden', titleBarOverlay: Object.assign({ height: TOPBAR }, chrome()),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true, spellcheck: false },
  });
  shellCreating = false;
  Menu.setApplicationMenu(null);
  win.loadFile(path.join(__dirname, 'shell', 'index.html'));
  shellCreating = true;
  sideView = new WebContentsView({ webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true, spellcheck: false, backgroundThrottling: false } });
  shellCreating = false;
  sideView.setBackgroundColor('#00000000');
  win.contentView.addChildView(sideView);
  sideView.webContents.loadFile(path.join(__dirname, 'shell', 'sidebar.html'));
  sideView.webContents.on('before-input-event', (ev, input) => { if (shortcut(input)) ev.preventDefault(); });
  layoutSide();
  win.once('ready-to-show', () => { win.maximize(); win.show(); });
  win.on('resize', layout);
  win.on('maximize', layout); win.on('unmaximize', layout);
  win.webContents.on('before-input-event', (ev, input) => { if (shortcut(input)) ev.preventDefault(); });
  win.on('close', () => { quitting = true; });
}

// ---------------------------------------------------------------- IPC from the shell
const BATS = {
  'bg-setup': 'Setup_BG_Server.bat', 'firewall': 'Allow_Offline_Port.bat', 'offline-files': 'Download_Offline_Files.bat', 'scanner-check': 'check_scanner.bat',
};
ipcMain.handle('state', () => snapshot());
ipcMain.handle('logs', () => LOGS);
ipcMain.on('open', (e, id) => openTool(id));
ipcMain.on('side', (e, open) => { sideOpen = !!open; layoutSide(); });
ipcMain.on('overlay', (e, on) => { overlay = !!on; layout(); });
ipcMain.on('cmd', async (e, c, arg) => {
  const wc = currentWC();
  switch (c) {
    case 'reload': if (wc) wc.reload(); break;
    case 'back': if (wc && wc.navigationHistory.canGoBack()) wc.navigationHistory.goBack(); break;
    case 'zoom': zoom(arg); break;
    case 'devtools': if (wc) wc.toggleDevTools(); break;
    case 'chrome': { const t = TOOLS.find(x => x.id === (arg || active)); if (t) shell.openExternal(ORIGIN + t.route); break; }
    case 'bg-start': bg.restarts = []; bg.start(); break;
    case 'bg-stop': bg.stop(); break;
    case 'bg-restart': bg.restart(); break;
    case 'bridge-restart': startBridge(); break;
    case 'folder': if (toolsDir) shell.openPath(toolsDir); break;
    case 'pick-folder': {
      const r = await dialog.showOpenDialog(win, { title: 'Shop-PC tools folder chuniye', properties: ['openDirectory'] });
      if (!r.canceled && r.filePaths[0]) {
        if (!looksLikeTools(r.filePaths[0])) { dialog.showMessageBox(win, { type: 'warning', message: 'Is folder mein tools ki HTML files nahi mili.', detail: 'Woh folder chuniye jisme passport-photo-tool.html, whatsapp-print.html aur bg_server.py rakhi hain.' }); break; }
        toolsDir = cfg.toolsDir = r.filePaths[0]; saveCfg(); pageCache.clear(); bg.py = null; bg.setup = null;
        for (const [, v] of views) v.view.webContents.reload();
        log('app', 'Tools folder: ' + toolsDir); pushState(); if (cfg.autoBg) bg.start();
      }
      break;
    }
    case 'bat': {
      const f = BATS[arg] && toolsDir ? path.join(toolsDir, BATS[arg]) : null;
      if (!f || !fs.existsSync(f)) { log('app', (BATS[arg] || arg) + ' nahi mili'); break; }
      if (IS_WIN) spawn('cmd.exe', ['/d', '/s', '/c', '"start "" /d "' + toolsDir + '" "' + f + '""'], { windowsVerbatimArguments: true, detached: true, windowsHide: true, stdio: 'ignore' }).unref();
      log('app', BATS[arg] + ' chalaya');
      if (arg === 'bg-setup') { bg.setup = null; }
      break;
    }
    case 'theme': cfg.theme = ['light', 'dark', 'system'].includes(arg) ? arg : 'system'; saveCfg(); applyTheme(); pushState(); break;
    case 'auto-bg': cfg.autoBg = !!arg; saveCfg(); break;
    case 'copy': clipboard.writeText(String(arg || '')); break;
  }
});

// ---------------------------------------------------------------- lifecycle
app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.show(); win.focus(); } });

app.whenReady().then(() => {
  // camera, microphone, clipboard, notifications, folders … the tools need these; only local pages + WhatsApp get them
  const okUrl = u => /^(http:\/\/(127\.0\.0\.1|localhost)(:\d+)?\/|https:\/\/web\.whatsapp\.com\/|file:|about:)/.test(u || '');
  session.defaultSession.setPermissionRequestHandler((wc, perm, cb, d) => cb(okUrl((d && d.requestingUrl) || wc.getURL())));
  session.defaultSession.setPermissionCheckHandler((wc, perm, origin) => okUrl(origin + '/') || okUrl(origin));
  session.defaultSession.setDevicePermissionHandler(() => true);
  // The tools' "Restart servers" button would run start_scan_bridge.vbs (old PowerShell bridge). Inside the app the app restarts BG itself.
  session.defaultSession.webRequest.onBeforeRequest({ urls: ['http://127.0.0.1:5005/restart', 'http://localhost:5005/restart'] }, (d, cb) => {
    if (d.method === 'POST') cb({ redirectURL: ORIGIN + '/api/bg-restart' }); else cb({});
  });

  applyTheme();
  createWindow();
  startBridge();
  log('app', 'Tools folder: ' + (toolsDir || '(nahi mila)'));
  if (toolsDir && cfg.autoBg) bg.start();
  setInterval(poll, 2500); poll();
  // warm up the two busiest tools in the background so the first click is instant
  if (process.env.SHOP_PC_TEST_SIDE) setTimeout(() => sideView.webContents.executeJavaScript('open()'), Number(process.env.SHOP_PC_TEST_SIDE));
  if (process.env.SHOP_PC_TEST_OPEN) setTimeout(() => {
    openTool(process.env.SHOP_PC_TEST_OPEN);
    if (process.env.SHOP_PC_TEST_JS) setTimeout(() => { const wc = currentWC(); wc && wc.executeJavaScript(process.env.SHOP_PC_TEST_JS).then(r => log('app', 'TEST: ' + r), e => log('app', 'TEST ERR: ' + e)); }, 2500);
  }, 4000);
  setTimeout(() => { for (const t of TOOLS) if (t.preload && toolFile(t) && !views.has(t.id)) { makeView(t); } layout(); pushState(); }, 2500);
});

app.on('before-quit', () => { quitting = true; });
app.on('window-all-closed', async () => {
  quitting = true;
  try { if (bg.child) await killTree(bg.child.pid); } catch (e) {}
  try { if (server) server.close(); } catch (e) {}
  app.quit();
});
