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
app.setAppUserModelId('com.cafestudio.app');

let F = null, ctx = null;                      // features (print, reports, inbox, backup …) - created below
const PAGES = ['home', 'jobs', 'inbox', 'reports', 'settings'];
const LOCK_MSG = 'Staff mode is on. Unlock with the admin PIN to do this.';
const IS_WIN = process.platform === 'win32';
const BRIDGE_PORT = 8765, BG_PORT = 5005, LAN_PORT = 5006;
const SIDEBAR = 64, SIDE_OPEN = 232, TOPBAR = 44;   // left rail: icons only; on hover it opens fully and the tool page moves right
const ORIGIN = 'http://127.0.0.1:' + BRIDGE_PORT;

app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-background-timer-throttling');
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
// Plain Chrome user agent so WhatsApp Web and other sites treat the app like Chrome.
app.userAgentFallback = app.userAgentFallback.replace(/\s*(Electron|ShopPC|shop-pc|cafe-studio|CafeStudio|Cafe Studio)\/\S+/gi, '');

if (!app.requestSingleInstanceLock()) { app.quit(); }

// ---------------------------------------------------------------- config
const CFG_FILE = path.join(app.getPath('userData'), 'config.json');
let cfg = { toolsDir: '', zoom: {}, autoBg: true, theme: 'system' };
try { cfg = Object.assign(cfg, JSON.parse(fs.readFileSync(CFG_FILE, 'utf8'))); } catch (e) {}
if (process.env.CAFE_THEME) cfg.theme = process.env.CAFE_THEME;
let saveT = null;
function saveCfg() { clearTimeout(saveT); saveT = setTimeout(() => { fsp.writeFile(CFG_FILE, JSON.stringify(cfg, null, 2)).catch(() => {}); }, 300); }

// ---------------------------------------------------------------- tools folder
const HIDDEN_HTML = /^(index|home|sender)\.html$|sender/i;          // the phone page is part of the app, not a tool
const isToolHtml = n => /\.html?$/i.test(n) && !HIDDEN_HTML.test(n) && !/^[._]/.test(n);
function looksLikeTools(d) {
  try { return !!d && fs.statSync(d).isDirectory() && (fs.existsSync(path.join(d, 'bg_server.py')) || fs.readdirSync(d).some(isToolHtml)); } catch (e) { return false; }
}
function bundledDefaults() {
  const c = [path.join(process.resourcesPath || '', 'default-tools'), path.join(__dirname, 'default-tools')];
  return c.find(d => { try { return fs.statSync(d).isDirectory(); } catch (e) { return false; } }) || '';
}
function resolveToolsDir() {
  const exeDir = path.dirname(process.execPath);
  const portable = process.env.PORTABLE_EXECUTABLE_DIR;   // set by the single-file portable .exe
  const cands = [cfg.toolsDir, process.env.SHOP_PC_TOOLS, portable && path.join(portable, 'tools'), path.join(exeDir, 'tools'), path.join(__dirname, '..', 'tools')];
  for (const c of cands) if (c && looksLikeTools(c)) return path.resolve(c);
  // installed copy: keep the tools in Documents\Cafe Studio\tools so they can be added and updated without admin rights
  const home = path.join(app.getPath('documents'), 'Cafe Studio', 'tools');
  try {
    if (!looksLikeTools(home)) {
      const def = bundledDefaults();
      if (def) { fs.mkdirSync(home, { recursive: true }); fs.cpSync(def, home, { recursive: true, force: false, errorOnExist: false }); }
    }
    if (looksLikeTools(home)) return home;
  } catch (e) {}
  return '';
}
let toolsDir = resolveToolsDir();
const SENDER_PAGE = path.join(__dirname, 'sender', 'index.html');

// ---------------------------------------------------------------- tool registry (built from the HTML files in the tools folder)
const KNOWN = [
  { id: 'passport', name: 'Passport Photo', desc: 'Capture photos, remove backgrounds, print sheets', route: '/', re: /passport/i, color: '#0E9BD0', icon: 'passport', preload: true },
  { id: 'print', name: 'WhatsApp Print', desc: 'Scan and print Aadhaar, ID cards and documents', route: '/print', re: /whatsapp.*print/i, color: '#D3246F', icon: 'print', preload: true },
  { id: 'resize', name: 'Photo & Document', desc: 'Resize photos and documents to any size or KB', route: '/photo-document-resize', re: /^photo[\s_-]*(&|and)?[\s_-]*document/i, color: '#E0A40B', icon: 'resize' },
  { id: 'pdf', name: 'PDF & Image Editor', desc: 'Merge, split and edit PDFs and images', route: '/pdf-image-editor', re: /^pdf[\s_-]*(&|and)?[\s_-]*image/i, color: '#3B4A6B', icon: 'pdf' },
];
const PALETTE = ['#1F8A5B', '#7A5AE0', '#E2583E', '#0F8B8D', '#B3407E', '#5468D4', '#C27C0E', '#2E7D32'];
let TOOLS = [], ALL_TOOLS = [];
const mtimes = new Map();
function slugify(n) { return n.replace(/\.html?$/i, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'tool'; }
function prettify(n) { return n.replace(/\.html?$/i, '').replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim().replace(/\b\w/g, c => c.toUpperCase()); }
function htmlTitle(file) {
  try {
    const fd = fs.openSync(file, 'r'), buf = Buffer.alloc(65536), n = fs.readSync(fd, buf, 0, buf.length, 0); fs.closeSync(fd);
    const m = /<title[^>]*>([^<]{1,80})<\/title>/i.exec(buf.toString('utf8', 0, n));
    if (m) return m[1].replace(/&amp;/g, '&').replace(/&#39;|&apos;/g, "'").replace(/&quot;/g, '"').replace(/\s+/g, ' ').trim();
  } catch (e) {}
  return '';
}
function hashColor(n) { let h = 0; for (const c of n) h = (h * 31 + c.charCodeAt(0)) >>> 0; return PALETTE[h % PALETTE.length]; }
function scanTools() {
  const list = [];
  let files = [];
  if (toolsDir) {
    try {
      files = fs.readdirSync(toolsDir).filter(isToolHtml).map(n => { const f = path.join(toolsDir, n); return { n, f, m: fs.statSync(f).mtimeMs }; });
    } catch (e) {}
  }
  for (const k of KNOWN) {
    const mine = files.filter(x => k.re.test(x.n)).sort((a, b) => b.m - a.m);   // newest copy wins, as before
    if (!mine.length) continue;
    files = files.filter(x => !mine.includes(x));
    list.push(Object.assign({}, k, { file: mine[0].f, fileName: mine[0].n, mtime: mine[0].m, custom: false }));
  }
  const used = new Set(list.map(t => t.id));
  for (const x of files.sort((a, b) => a.n.localeCompare(b.n))) {
    let id = 't-' + slugify(x.n); while (used.has(id)) id += '-2'; used.add(id);
    list.push({ id, name: htmlTitle(x.f) || prettify(x.n), desc: x.n, route: '/t/' + encodeURIComponent(x.n), color: hashColor(x.n), icon: 'custom',
      file: x.f, fileName: x.n, mtime: x.m, custom: true });
  }
  // names, colours, icons, order and hidden flags chosen in Settings > Navigation
  for (const t of list) { t.baseName = t.name; t.baseColor = t.color; t.baseIcon = t.icon; const m = cfg.toolMeta[t.id]; if (m) { if (m.name) t.name = m.name; if (m.color) t.color = m.color; if (m.icon) t.icon = m.icon; t.hidden = !!m.hidden; } }
  const ord = cfg.toolOrder || [];
  list.sort((a, b) => { const ia = ord.indexOf(a.id), ib = ord.indexOf(b.id); return (ia < 0 ? 999 : ia) - (ib < 0 ? 999 : ib); });
  ALL_TOOLS = list;
  TOOLS = list.filter(t => !t.hidden);
  // a tool file that changed on disk is reloaded; a tool file that disappeared closes its view
  for (const t of ALL_TOOLS) {
    const old = mtimes.get(t.id);
    if (old !== undefined && old !== t.mtime && views.has(t.id)) { log('app', t.name + ' was updated — reloading'); views.get(t.id).view.webContents.reload(); }
    mtimes.set(t.id, t.mtime);
  }
  for (const id of [...views.keys()]) if (!TOOLS.some(t => t.id === id)) closeView(id);
  for (const id of [...mtimes.keys()]) if (!ALL_TOOLS.some(t => t.id === id)) mtimes.delete(id);
  if (F) F.refreshTray();
  pushState();
}
function toolFile(t) { return t && t.file && fs.existsSync(t.file) ? t.file : null; }
let watcher = null, scanT = null;
function watchTools() {
  try { if (watcher) watcher.close(); } catch (e) {}
  watcher = null;
  if (!toolsDir) return;
  try { watcher = fs.watch(toolsDir, () => { clearTimeout(scanT); scanT = setTimeout(scanTools, 350); }); } catch (e) { log('app', 'Could not watch the tools folder: ' + e.message); }
}

// ---------------------------------------------------------------- logs
const L = s => s;                  // the interface is English only
delete cfg.lang;
const LOG_DIR = path.join(app.getPath('userData'), 'logs');
try { fs.mkdirSync(LOG_DIR, { recursive: true }); for (const n of fs.readdirSync(LOG_DIR)) { const f = path.join(LOG_DIR, n); if (Date.now() - fs.statSync(f).mtimeMs > 7 * 864e5) fs.unlinkSync(f); } } catch (e) {}
let logBuf = [], logT = null;
function logToFile(line) {
  logBuf.push(line); if (logT) return;
  logT = setTimeout(() => { logT = null; const d = new Date(), f = path.join(LOG_DIR, 'cafe-studio-' + d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0') + '.log'); const t = logBuf.join('\n') + '\n'; logBuf = []; fsp.appendFile(f, t).catch(() => {}); }, 1500);
}
const LOGS = { bridge: [], bg: [], app: [] };
function log(ch, msg) {
  const line = new Date().toLocaleTimeString('en-IN', { hour12: false }) + '  ' + String(msg).replace(/\s+$/, '');
  logToFile('[' + ch + '] ' + line);
  const a = LOGS[ch]; a.push(line); if (a.length > 400) a.splice(0, a.length - 400);
  sendShell('log', { ch, line });
}

// ---------------------------------------------------------------- server status
const status = {
  bridge: { state: 'off', msg: 'Starting…' },
  bg: { state: 'off', msg: 'Stopped' },
  lan: { state: 'off', msg: 'Stopped', ip: '' },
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
function runScan(full) {
  if (!IS_WIN) return Promise.resolve({ code: 500, msg: 'Scanning works on Windows only.' });
  const out = path.join(os.tmpdir(), 'shoppc-scan-' + Date.now() + '-' + Math.random().toString(36).slice(2) + '.png');
  const ps1 = path.join(__dirname, 'scan-once.ps1');
  return new Promise(resolve => {
    log('bridge', 'Scan started…');
    const psArgs = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', ps1, '-Out', out, '-Root', toolsDir || __dirname]; if (full) psArgs.push('-NoCrop');
    const p = spawn('powershell.exe', psArgs, { windowsHide: true });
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
          if (F && !full) F.onScan(buf);
          log('bridge', 'Scan received (' + Math.round(buf.length / 1024) + ' KB)');
          return resolve({ code: 200, buf, type: buf[0] === 0x89 && buf[1] === 0x50 ? 'image/png' : 'image/jpeg' });
        }
      } catch (e) { err = err || e.message; }
      fsp.unlink(out).catch(() => {});
      if (code === 3) { log('bridge', 'Scan cancelled'); return resolve({ code: 204 }); }
      const m = (err.trim() || 'Scanner failed (code ' + code + ')');
      log('bridge', 'Scan error: ' + m);
      resolve({ code: 500, msg: m });
    });
    p.on('error', e => { clearTimeout(killer); resolve({ code: 500, msg: 'Could not start PowerShell: ' + e.message }); });
  });
}

const PAGE_ROUTES = {
  '/': 'passport', '/passport-photo-tool.html': 'passport', '/print': 'print', '/whatsapp-print.html': 'print',
  '/photo-document-resize': 'resize', '/photo-document-resize.html': 'resize', '/pdf-image-editor': 'pdf', '/pdf-image-editor.html': 'pdf',
};
const MIME = { '.html': 'text/html; charset=utf-8', '.htm': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif',
  '.webp': 'image/webp', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.otf': 'font/otf',
  '.wasm': 'application/wasm', '.pdf': 'application/pdf', '.txt': 'text/plain; charset=utf-8', '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.mp4': 'video/mp4',
  '.traineddata': 'application/octet-stream', '.gz': 'application/gzip', '.onnx': 'application/octet-stream' };
const PRIVATE_FILES = /^(shop-qr-keys\.json|offline-token\.txt|.*\.(py|pyc|bat|vbs|ps1|cmd|exe|dll|log))$/i;
async function serveStatic(res, rel) {
  if (!toolsDir) return false;
  let decoded; try { decoded = decodeURIComponent(rel); } catch (e) { return false; }
  const f = path.resolve(toolsDir, '.' + path.sep + decoded.replace(/^\/+/, ''));
  if (!f.startsWith(path.resolve(toolsDir) + path.sep)) return false;
  if (PRIVATE_FILES.test(path.basename(f)) || /[\\/]_backup[\\/]/i.test(f)) return false;
  try {
    const st = await fsp.stat(f); if (!st.isFile()) return false;
    const type = MIME[path.extname(f).toLowerCase()] || 'application/octet-stream';
    send(res, 200, type, /^text\/html/.test(type) ? await readPage(f) : await fsp.readFile(f));
    return true;
  } catch (e) { return false; }
}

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
  if (p === '/api/inbox/file') {
    if (!localOrigin(req) || !F) return text(res, 403, 'Not allowed.');
    const f = F.inboxPath(u.searchParams.get('n'));
    try { const buf = await fsp.readFile(f); return send(res, 200, MIME[path.extname(f).toLowerCase()] || 'application/octet-stream', buf); } catch (e) { return text(res, 404, 'Not found.'); }
  }
  if (p === '/api/peer/file') {
    if (!localOrigin(req) || !ctx || !ctx.sync) return text(res, 403, 'Not allowed.');
    try { const n = u.searchParams.get('n') || ''; const buf = await ctx.sync.peerFile(u.searchParams.get('id'), n); return send(res, 200, MIME[path.extname(n).toLowerCase()] || 'application/octet-stream', buf); } catch (e) { return text(res, 404, 'Not available.'); }
  }
  if (p === '/api/ping') return text(res, 200, 'ok');
  if (/^\/(index|home|send)(\.html)?$/i.test(p)) {   // phone sender page (bundled with the app)
    try { return send(res, 200, 'text/html; charset=utf-8', await readPage(SENDER_PAGE)); } catch (e) { return text(res, 404, 'Sender page missing.'); }
  }
  const id = PAGE_ROUTES[p.toLowerCase()];
  if (id) {
    const t = TOOLS.find(x => x.id === id), f = toolFile(t);
    if (!f) return text(res, 404, 'This tool is not in the tools folder.');
    try { return send(res, 200, 'text/html; charset=utf-8', await readPage(f)); } catch (e) { return text(res, 500, e.message); }
  }
  if (p.startsWith('/t/') && await serveStatic(res, p.slice(3))) return;
  if (await serveStatic(res, p)) return;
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
  setStatus('bridge', { state: 'starting', msg: 'Starting…' });
  const s = http.createServer((req, res) => { handle(req, res).catch(e => { try { text(res, 500, e.message); } catch (x) {} }); });
  s.keepAliveTimeout = 5000;
  s.on('error', async e => {
    if (e.code === 'EADDRINUSE' && attempt < 3) {
      log('bridge', 'Port ' + BRIDGE_PORT + ' is busy (old Scan Bridge?) — closing it and retrying…');
      await killPortOwner([BRIDGE_PORT]);
      setTimeout(() => startBridge(attempt + 1), 900);
    } else {
      log('bridge', 'Bridge error: ' + e.message);
      setStatus('bridge', { state: 'error', msg: 'Port ' + BRIDGE_PORT + ' unavailable' });
    }
  });
  s.listen(BRIDGE_PORT, '127.0.0.1', () => {
    server = s;
    log('bridge', 'Tools server running: ' + ORIGIN);
    setStatus('bridge', { state: 'on', msg: 'Running · port ' + BRIDGE_PORT });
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
    if (!toolsDir || !fs.existsSync(path.join(toolsDir, 'bg_server.py'))) { setStatus('bg', { state: 'error', msg: 'bg_server.py not found' }); return; }
    const already = await ping(BG_PORT);
    if (already.ok) { log('bg', 'BG server is already running (started outside the app).'); return poll(); }
    setStatus('bg', { state: 'starting', msg: 'Looking for Python…' });
    const py = await this.findPython();
    if (!py) { this.setup = 'python'; setStatus('bg', { state: 'setup', msg: 'Python 3.10–3.13 is not installed' }); log('bg', 'Python 3.13/3.12/3.11/3.10 not found. Install Python 3.13 from python.org.'); return; }
    if (this.setup !== 'ok') {
      const chk = await run(py.cmd, py.pre.concat(['-c', 'import rembg, flask, flask_cors, PIL']), 60000);
      if (!chk.ok) { this.setup = 'packages'; setStatus('bg', { state: 'setup', msg: 'Packages need to be installed' }); log('bg', 'rembg / flask packages are missing — run "BG Server Setup" once (internet required).'); return; }
      this.setup = 'ok';
    }
    setStatus('bg', { state: 'starting', msg: 'Loading model…' });
    log('bg', 'Start: ' + py.label + ' bg_server.py');
    const env = Object.assign({}, process.env, { PYTHONUNBUFFERED: '1', PYTHONIOENCODING: 'utf-8', SHOP_PC_APP: '1', CAFE_SENDER_PAGE: SENDER_PAGE });
    const c = spawn(py.cmd, py.pre.concat(['-u', 'bg_server.py']), { cwd: toolsDir, env, windowsHide: true });
    this.child = c;
    const onData = d => String(d).split(/\r?\n/).filter(l => l.trim()).forEach(l => log('bg', l));
    c.stdout.on('data', onData); c.stderr.on('data', onData);
    c.on('error', e => { log('bg', 'Start error: ' + e.message); });
    c.on('exit', code => {
      if (this.child === c) this.child = null;
      log('bg', 'BG server stopped (code ' + code + ')');
      if (this.wanted && !quitting) {
        const now = Date.now(); this.restarts = this.restarts.filter(t => now - t < 60000);
        if (this.restarts.length < 3) { this.restarts.push(now); setTimeout(() => this.start(), 1200); }
        else setStatus('bg', { state: 'error', msg: 'Keeps stopping — check the log' });
      }
      poll();
    });
  },
  async stop() {
    this.wanted = false;
    const c = this.child; this.child = null;
    if (c) await killTree(c.pid);
    else await killPortOwner([BG_PORT, LAN_PORT]);
    setStatus('bg', { state: 'off', msg: 'Stopped' });
    setStatus('lan', { state: 'off', msg: 'Stopped' });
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
    if (a.ok) setStatus('bg', { state: 'on', msg: 'Running · ready to remove backgrounds' });
    else if (bg.child) setStatus('bg', { state: 'starting', msg: 'Loading model…' });
    else if (status.bg.state === 'on' || status.bg.state === 'starting') setStatus('bg', { state: 'off', msg: 'Stopped' });
    if (b.ok) {
      let ip = ''; try { ip = JSON.parse(b.body).ip || ''; } catch (e) {}
      setStatus('lan', { state: 'on', msg: ip ? ip + ':' + LAN_PORT : 'Running', ip });
    } else if (status.lan.state === 'on') setStatus('lan', { state: 'off', msg: 'Stopped', ip: '' });
  } finally { polling = false; }
}

// ---------------------------------------------------------------- window + tool views
let win = null, shellCreating = false, quitting = false, active = 'home', overlay = false;
const views = new Map(); // id -> { view, failed }

function sendShell(ch, data) {
  try { if (win && !win.isDestroyed() && !win.webContents.isDestroyed()) win.webContents.send(ch, data); } catch (e) {}
  try { if (ch === 'state' && sideView && !sideView.webContents.isDestroyed()) sideView.webContents.send(ch, data); } catch (e) {}
}
let pushT = null;
function pushState() { clearTimeout(pushT); pushT = setTimeout(() => sendShell('state', snapshot()), 16); }
function snapshot() {
  return {
    active, toolsDir, version: app.getVersion(), autoBg: !!cfg.autoBg, side: sideOpen, lastTool: lastToolId, packaged: app.isPackaged,
    allTools: ALL_TOOLS.map(t => ({ id: t.id, name: t.name, baseName: t.baseName, color: t.color, baseColor: t.baseColor, icon: t.icon, baseIcon: t.baseIcon, hidden: !!t.hidden, fileName: t.fileName, custom: t.custom })),
    extra: F ? F.extraState() : null, quick: cfg.quick || [], quickRunning: ctx && ctx.quick ? ctx.quick.running() : '', jobsOpen: ctx && ctx.jobs ? ctx.jobs.stats().open : 0, theme: cfg.theme, dark: nativeTheme.shouldUseDarkColors,
    status,
    tools: TOOLS.map(t => ({ id: t.id, name: t.name, desc: t.desc, color: t.color, icon: t.icon, custom: t.custom, fileName: t.fileName, available: true, loaded: views.has(t.id),
      zoom: Math.round(effectiveZoom(t.id) * 100), zoomAuto: !cfg.zoom[t.id] && cfg.autoFit !== false, title: views.has(t.id) ? views.get(t.id).view.webContents.getTitle() : '' })),
  };
}

// Tools were designed for a wide desktop browser. Unless you set a zoom yourself, each tool is scaled so that it fits the window the way it would in Chrome.
const FIT_W = 1280, FIT_H = 720, FIT_MIN = 0.55;
function effectiveZoom(id) {
  if (cfg.zoom[id]) return cfg.zoom[id];                       // chosen by the user
  if (cfg.autoFit === false || !win) return 1;
  const [w, h] = win.getContentSize();
  const z = Math.min(1, (w - SIDEBAR) / FIT_W, (h - TOPBAR) / FIT_H);
  return Math.max(FIT_MIN, Math.round(z * 20) / 20);           // steps of 5% so small resizes do not make the page jump
}
function applyZoomAll() {
  for (const [id, v] of views) { const wc = v.view.webContents; if (wc.isDestroyed()) continue; const z = effectiveZoom(id); if (Math.abs(wc.getZoomFactor() - z) > 0.004) wc.setZoomFactor(z); }
}
function layout() {
  if (!win) return;
  const [w, h] = win.getContentSize();
  const sx = sideOpen ? SIDE_OPEN : SIDEBAR;
  const b = { x: sx, y: TOPBAR, width: Math.max(0, w - sx), height: Math.max(0, h - TOPBAR) };
  for (const [id, v] of views) {
    const show = id === active && !overlay;
    v.view.setVisible(show);
    if (show) v.view.setBounds(b);
  }
  applyZoomAll();
  layoutSide();
}
let sideView = null, sideOpen = false;
function layoutSide() {
  if (!win || !sideView) return;
  const [, h] = win.getContentSize();
  sideView.setBounds({ x: 0, y: TOPBAR, width: sideOpen ? SIDE_OPEN : SIDEBAR, height: Math.max(0, h - TOPBAR) });
}

function makeView(t) {
  const view = new WebContentsView({ webPreferences: { backgroundThrottling: false, spellcheck: false, contextIsolation: true, sandbox: true, preload: path.join(__dirname, 'tool-preload.js') } });
  view.setBackgroundColor('#ffffff');
  const rec = { view, failed: false };
  views.set(t.id, rec);
  win.contentView.addChildView(view);
  if (sideView) win.contentView.addChildView(sideView);   // rail always stays on top of the tools
  const wc = view.webContents;
  wc.setZoomFactor(effectiveZoom(t.id));
  wc.on('did-fail-load', (e, code, desc, url, main) => { if (main && code !== -3) { rec.failed = true; log('app', t.name + ' failed to load: ' + desc); } });
  wc.on('page-title-updated', () => pushState());
  wc.on('did-create-window', w => { if (F) F.trackChild(wc, w.webContents, t.id); });
  wc.on('did-finish-load', () => { wc.setZoomFactor(effectiveZoom(t.id)); pushState(); });
  wc.on('render-process-gone', (e, d) => { log('app', t.name + ' crashed (' + d.reason + ') — reloading'); setTimeout(() => { if (!wc.isDestroyed()) wc.reload(); }, 500); });
  wc.loadURL(ORIGIN + t.route);
  layout();
  return rec;
}

let lastToolId = '';
function openTool(id) {
  if (PAGES.includes(id)) { if (id === 'settings' && F && F.locked()) { ui({ toast: { ok: false, msg: LOCK_MSG } }); return; } active = id; layout(); pushState(); return; }
  const t = TOOLS.find(x => x.id === id); if (!t) return;
  active = id; lastToolId = id;
  const rec = views.get(id) || makeView(t);
  layout();
  rec.view.webContents.focus();
  pushState();
}

function closeView(id) {
  const v = views.get(id); if (!v) return;
  views.delete(id);
  try { win.contentView.removeChildView(v.view); } catch (e) {}
  try { v.view.webContents.close(); } catch (e) {}
  if (active === id) { active = 'home'; layout(); }
  pushState();
}

function currentWC() { const v = views.get(active); return v ? v.view.webContents : null; }

function shortcut(input) {
  if (input.type !== 'keyDown') return false;
  const ctrl = input.control || input.meta;
  const k = input.key;
  if (ctrl && /^[1-9]$/.test(k)) { const i = Number(k) - 1; openTool(i === 0 ? 'home' : (TOOLS[i - 1] || {}).id || 'home'); return true; }
  if (ctrl && !input.shift && (k === 'k' || k === 'K')) { openPalette(); return true; }
  if (ctrl && (k === 'h' || k === 'H') && !input.shift) { openTool('home'); return true; }
  if (ctrl && !input.shift && (k === 'o' || k === 'O')) { addTools().then(toast, e => toast({ ok: false, msg: e.message })); return true; }
  if (ctrl && input.shift && (k === 'u' || k === 'U')) { if (TOOLS.some(x => x.id === active)) updateTool(active).then(toast, e => toast({ ok: false, msg: e.message })); return true; }
  if (ctrl && input.shift && (k === 'l' || k === 'L')) { runCmd('theme', nativeTheme.shouldUseDarkColors ? 'light' : 'dark'); return true; }
  if (input.alt && !ctrl && !input.shift) { const n = { f: 'file', e: 'edit', v: 'view', t: 'tools', h: 'help' }[String(k).toLowerCase()]; if (n) { ui({ menuKey: n }); return true; } }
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
  if (d === 0) { delete cfg.zoom[active]; saveCfg(); wc.setZoomFactor(effectiveZoom(active)); pushState(); return; }   // back to fit-to-window
  const z = Math.min(2, Math.max(0.4, Math.round((wc.getZoomFactor() + d) * 20) / 20));
  wc.setZoomFactor(z); cfg.zoom[active] = z; saveCfg(); pushState();
}

function contextMenu(wc, p) {
  const tpl = [];
  if (p.mediaType === 'image' && p.srcURL) {
    tpl.push({ label: 'Copy image', click: () => wc.copyImageAt(p.x, p.y) });
    tpl.push({ label: 'Save image as…', click: () => wc.downloadURL(p.srcURL) });
    tpl.push({ type: 'separator' });
  }
  if (p.isEditable) {
    tpl.push({ label: 'Cut', role: 'cut', enabled: p.editFlags.canCut }, { label: 'Copy', role: 'copy', enabled: p.editFlags.canCopy },
      { label: 'Paste', role: 'paste', enabled: p.editFlags.canPaste }, { type: 'separator' }, { label: 'Select all', role: 'selectAll' });
  } else if (p.selectionText && p.selectionText.trim()) {
    tpl.push({ label: 'Copy', role: 'copy' });
  }
  if (p.linkURL && /^https?:/.test(p.linkURL)) tpl.push({ label: 'Copy link', click: () => clipboard.writeText(p.linkURL) });
  if (tpl.length && tpl[tpl.length - 1].type !== 'separator') tpl.push({ type: 'separator' });
  tpl.push({ label: 'Back', enabled: wc.navigationHistory.canGoBack(), click: () => wc.navigationHistory.goBack() },
    { label: 'Reload  (F5)', click: () => wc.reload() });
  Menu.buildFromTemplate(tpl).popup();
}

// every web page (tools, popups, WhatsApp window): context menu, shortcuts, bgserver:// link, popups
app.on('web-contents-created', (e, wc) => {
  if (shellCreating || (win && wc === win.webContents) || (sideView && wc === sideView.webContents) || (paletteView && wc === paletteView.webContents)) return;
  wc.on('context-menu', (ev, p) => contextMenu(wc, p));
  wc.on('before-input-event', (ev, input) => { if (views.size && [...views.values()].some(v => v.view.webContents === wc) && shortcut(input)) ev.preventDefault(); });
  wc.on('will-navigate', (ev, url) => { if (/^bgserver:/i.test(url)) { ev.preventDefault(); bg.start(); } });
  wc.setWindowOpenHandler(({ url }) => {
    if (/^bgserver:/i.test(url)) { bg.start(); return { action: 'deny' }; }
    if (/^(mailto|tel|whatsapp|upi|intent):/i.test(url)) { shell.openExternal(url); return { action: 'deny' }; }
    return { action: 'allow', overrideBrowserWindowOptions: { autoHideMenuBar: true, backgroundColor: '#ffffff', webPreferences: { backgroundThrottling: false, preload: path.join(__dirname, 'tool-preload.js') } } };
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
    width: 1360, height: 860, minWidth: 760, minHeight: 480, show: false, backgroundColor: chrome().color,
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
  win.once('ready-to-show', () => { if (process.argv.includes('--hidden') && cfg.tray !== false) return; win.maximize(); win.show(); });
  win.on('resize', () => { layout(); if (paletteIsOpen && paletteView) { const [w, h] = win.getContentSize(); paletteView.setBounds({ x: 0, y: 0, width: w, height: h }); } });
  win.on('maximize', layout); win.on('unmaximize', layout);
  win.webContents.on('before-input-event', (ev, input) => { if (shortcut(input)) ev.preventDefault(); });
  win.on('close', e => { if (!quitting && F && F.trayOnClose()) { e.preventDefault(); win.hide(); return; } quitting = true; });
}

// ---------------------------------------------------------------- IPC from the shell
const BATS = {
  'bg-setup': 'Setup_BG_Server.bat', 'firewall': 'Allow_Offline_Port.bat', 'offline-files': 'Download_Offline_Files.bat', 'scanner-check': 'check_scanner.bat',
};
// ---------------------------------------------------------------- add / update / remove tools from inside the app
function stamp() { const d = new Date(), z = n => String(n).padStart(2, '0'); return d.getFullYear() + z(d.getMonth() + 1) + z(d.getDate()) + '-' + z(d.getHours()) + z(d.getMinutes()) + z(d.getSeconds()); }
async function backup(file) {
  const dir = path.join(toolsDir, '_backup'); await fsp.mkdir(dir, { recursive: true });
  const ext = path.extname(file), dest = path.join(dir, path.basename(file, ext) + '.' + stamp() + ext);
  await fsp.copyFile(file, dest); return dest;
}
function validHtml(buf) { const head = buf.toString('utf8', 0, Math.min(buf.length, 4096)).toLowerCase(); return /<(!doctype html|html|head|body|script|div|title)/.test(head); }
async function readNewTool(src) {
  if (!/\.html?$/i.test(src)) throw new Error(path.basename(src) + ' is not an HTML file.');
  const buf = await fsp.readFile(src);
  if (!buf.length || !validHtml(buf)) throw new Error(path.basename(src) + ' does not look like an HTML page.');
  return buf;
}
function needDir() { if (F && F.locked()) throw new Error(LOCK_MSG); if (!toolsDir) throw new Error('Choose a tools folder first (Home > Change folder).'); }
async function addTools(paths) {
  needDir();
  if (!paths || !paths.length) {
    const r = await dialog.showOpenDialog(win, { title: 'Add new tool', buttonLabel: 'Add tool', properties: ['openFile', 'multiSelections'], filters: [{ name: 'HTML tools', extensions: ['html', 'htm'] }] });
    if (r.canceled) return { ok: false, msg: '' };
    paths = r.filePaths;
  }
  const done = [];
  for (const src of paths) {
    const buf = await readNewTool(src);
    let name = path.basename(src);
    if (HIDDEN_HTML.test(name) || /^[._]/.test(name)) name = 'tool-' + name.replace(/^[._]+/, '');
    let dest = path.join(toolsDir, name);
    if (path.resolve(src) === path.resolve(dest)) { done.push(prettify(name)); continue; }
    if (fs.existsSync(dest)) {
      const a = await dialog.showMessageBox(win, { type: 'question', buttons: ['Replace', 'Keep both', 'Skip'], defaultId: 0, cancelId: 2, title: 'Tool already exists',
        message: name + ' is already in the tools folder.', detail: 'Replace it with the new file (the old one is kept in the _backup folder), or keep both?' });
      if (a.response === 2) continue;
      if (a.response === 0) await backup(dest);
      else { const ext = path.extname(name), base = path.basename(name, ext); let i = 2; while (fs.existsSync(dest)) dest = path.join(toolsDir, base + ' (' + (i++) + ')' + ext); }
    }
    await fsp.writeFile(dest, buf);
    done.push(path.basename(dest));
    log('app', 'Tool added: ' + path.basename(dest));
  }
  scanTools();
  return { ok: done.length > 0, msg: done.length ? (done.length === 1 ? 'Added ' + done[0] : 'Added ' + done.length + ' tools') : 'Nothing was added.' };
}
async function updateTool(id) {
  needDir();
  const t = TOOLS.find(x => x.id === id); if (!t) throw new Error('Tool not found.');
  const r = await dialog.showOpenDialog(win, { title: 'Update ' + t.name + ' — choose the new HTML file', buttonLabel: 'Update tool', properties: ['openFile'], filters: [{ name: 'HTML tools', extensions: ['html', 'htm'] }] });
  if (r.canceled) return { ok: false, msg: '' };
  if (path.resolve(r.filePaths[0]) === path.resolve(t.file)) return { ok: false, msg: 'That is the file already in use.' };
  const buf = await readNewTool(r.filePaths[0]);
  await backup(t.file);
  await fsp.writeFile(t.file, buf);            // same file name, so the tool keeps its place, link and saved settings
  log('app', t.name + ' updated from ' + path.basename(r.filePaths[0]));
  scanTools();
  if (views.has(id)) views.get(id).view.webContents.reload();
  return { ok: true, msg: t.name + ' updated' };
}
async function removeTool(id) {
  needDir();
  const t = TOOLS.find(x => x.id === id); if (!t) throw new Error('Tool not found.');
  const a = await dialog.showMessageBox(win, { type: 'warning', buttons: ['Remove', 'Cancel'], defaultId: 1, cancelId: 1, title: 'Remove tool',
    message: 'Remove ' + t.name + '?', detail: t.fileName + ' will be moved to the _backup folder inside the tools folder.' });
  if (a.response !== 0) return { ok: false, msg: '' };
  await backup(t.file); await fsp.unlink(t.file);
  log('app', 'Tool removed: ' + t.fileName);
  scanTools();
  return { ok: true, msg: t.name + ' removed' };
}
const wrap = fn => async (e, arg) => { try { return await fn(arg); } catch (err) { log('app', err.message); return { ok: false, msg: err.message }; } };
ipcMain.handle('tool-add', wrap(addTools));
ipcMain.handle('tool-update', wrap(updateTool));
ipcMain.handle('tool-remove', wrap(removeTool));

ipcMain.handle('state', () => snapshot());
ipcMain.handle('logs', () => LOGS);
ipcMain.on('open', (e, id) => openTool(id));
ipcMain.on('side', (e, open) => { if (sideOpen === !!open) return; sideOpen = !!open; layout(); pushState(); });
ipcMain.on('overlay', (e, on) => { overlay = !!on; layout(); });
async function runCmd(c, arg) {
  if (F && F.locked() && ['pick-folder', 'bat', 'bg-stop', 'auto-bg'].includes(c)) { ui({ toast: { ok: false, msg: LOCK_MSG } }); return; }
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
      const r = await dialog.showOpenDialog(win, { title: 'Choose the tools folder', properties: ['openDirectory'] });
      if (!r.canceled && r.filePaths[0]) {
        if (!looksLikeTools(r.filePaths[0])) { dialog.showMessageBox(win, { type: 'warning', message: 'No tool HTML files were found in this folder.', detail: 'Choose a folder that contains tool HTML files (and bg_server.py).' }); break; }
        toolsDir = cfg.toolsDir = r.filePaths[0]; saveCfg(); pageCache.clear(); bg.py = null; bg.setup = null;
        for (const id of [...views.keys()]) closeView(id);
        mtimes.clear(); scanTools(); watchTools();
        log('app', 'Tools folder: ' + toolsDir); pushState(); if (cfg.autoBg) bg.start();
      }
      break;
    }
    case 'bat': {
      const f = BATS[arg] && toolsDir ? path.join(toolsDir, BATS[arg]) : null;
      if (!f || !fs.existsSync(f)) { log('app', (BATS[arg] || arg) + ' not found'); break; }
      if (IS_WIN) spawn('cmd.exe', ['/d', '/s', '/c', '"start "" /d "' + toolsDir + '" "' + f + '""'], { windowsVerbatimArguments: true, detached: true, windowsHide: true, stdio: 'ignore' }).unref();
      log('app', BATS[arg] + ' started');
      if (arg === 'bg-setup') { bg.setup = null; }
      break;
    }
    case 'theme': cfg.theme = ['light', 'dark', 'system'].includes(arg) ? arg : 'system'; saveCfg(); applyTheme(); pushState(); break;
    case 'auto-bg': cfg.autoBg = !!arg; saveCfg(); break;
    case 'copy': clipboard.writeText(String(arg || '')); break;
  }
}
ipcMain.on('cmd', (e, c, arg) => runCmd(c, arg));


// ---------------------------------------------------------------- menu bar (File, Edit, View, Tools, Help) — drawn in the title bar, opened as native menus
const MENUS = ['file', 'edit', 'view', 'tools', 'help'];
function ui(msg) { sendShell('ui', msg); }
function toast(r) { if (r && r.msg) ui({ toast: r }); }
function shortcutsHelp() {
  dialog.showMessageBox(win, { type: 'info', title: L('Keyboard shortcuts'), message: L('Keyboard shortcuts'), buttons: ['OK'],
    detail: ['Ctrl+1  Home', 'Ctrl+2 … Ctrl+9  Open tools in navigation order', 'Ctrl+O  Add new tool', 'Ctrl+Shift+U  Update current tool',
      'F5 / Ctrl+R  Reload tool', 'Ctrl+Shift+R  Force reload', 'Ctrl + / Ctrl -  Zoom in / out', 'Ctrl+0  Actual size', 'Ctrl+Shift+L  Light / dark mode',
      'F11  Full screen', 'F12  Developer tools', 'Alt+F / E / V / T / H  Open a menu'].join('\n') });
}
function about() {
  dialog.showMessageBox(win, { type: 'none', icon: path.join(__dirname, 'icon.png'), title: 'About Cafe Studio', message: 'Cafe Studio ' + app.getVersion(), buttons: ['OK'],
    detail: 'All your shop tools in one window.\n\nTools folder:\n' + (toolsDir || 'not set') + '\n\nElectron ' + process.versions.electron + ' · Chromium ' + process.versions.chrome });
}
const ADMIN_LABELS = new Set(['Save Diagnostics File…', 'Add New Tool…', 'Update Current Tool…', 'Remove Current Tool…', 'Change Tools Folder…', 'Stop BG Server', 'BG Server Setup (one time)', 'Open Port 5006 for Phones', 'Download Offline Files', 'Set Up BG Server Automatically', 'Start BG Server When the App Opens', 'Back Up Now…', 'Restore Backup…']);
function menuTemplate(name) {
  const tpl = menuTemplateRaw(name);
  if (F && F.locked()) for (const it of tpl) if (ADMIN_LABELS.has(it.label)) it.enabled = false;
  return tpl;
}
function menuTemplateRaw(name) {
  const wc = currentWC(), t = TOOLS.find(x => x.id === active), onTool = !!(wc && t);
  const edit = fn => () => { const w = currentWC(); if (w) fn(w); };
  switch (name) {
    case 'file': return [
      { label: 'Add New Tool…', accelerator: 'Ctrl+O', click: () => addTools().then(toast, e => toast({ ok: false, msg: e.message })) },
      { label: 'Update Current Tool…', accelerator: 'Ctrl+Shift+U', enabled: onTool, click: () => updateTool(active).then(toast, e => toast({ ok: false, msg: e.message })) },
      { label: 'Remove Current Tool…', enabled: onTool, click: () => removeTool(active).then(toast, e => toast({ ok: false, msg: e.message })) },
      { type: 'separator' },
      { label: 'Open Tools Folder', enabled: !!toolsDir, click: () => runCmd('folder') },
      { label: 'Change Tools Folder…', click: () => runCmd('pick-folder') },
      { type: 'separator' },
      { label: 'Open in Chrome', enabled: onTool, click: () => runCmd('chrome') },
      { label: 'Print…', accelerator: 'Ctrl+P', enabled: onTool, click: edit(w => w.print()) },
      { type: 'separator' },
      { label: 'Exit', accelerator: 'Alt+F4', click: () => { quitting = true; app.quit(); } },
    ];
    case 'edit': return [
      { label: 'Undo', accelerator: 'Ctrl+Z', enabled: onTool, click: edit(w => w.undo()) },
      { label: 'Redo', accelerator: 'Ctrl+Y', enabled: onTool, click: edit(w => w.redo()) },
      { type: 'separator' },
      { label: 'Cut', accelerator: 'Ctrl+X', enabled: onTool, click: edit(w => w.cut()) },
      { label: 'Copy', accelerator: 'Ctrl+C', enabled: onTool, click: edit(w => w.copy()) },
      { label: 'Paste', accelerator: 'Ctrl+V', enabled: onTool, click: edit(w => w.paste()) },
      { label: 'Select All', accelerator: 'Ctrl+A', enabled: onTool, click: edit(w => w.selectAll()) },
    ];
    case 'view': return [
      { label: 'Command Palette…', accelerator: 'Ctrl+K', click: () => openPalette() },
      { type: 'separator' },
      { label: 'Home', accelerator: 'Ctrl+1', type: 'radio', checked: active === 'home', click: () => openTool('home') },
      ...TOOLS.map((x, i) => ({ label: x.name.replace(/&/g, '&&'), accelerator: i < 8 ? 'Ctrl+' + (i + 2) : undefined, type: 'radio', checked: active === x.id, click: () => openTool(x.id) })),
      { type: 'separator' },
      { label: 'Jobs & Dues', type: 'radio', checked: active === 'jobs', click: () => openTool('jobs') },
      { label: 'Customer Files', type: 'radio', checked: active === 'inbox', click: () => openTool('inbox') },
      { label: 'Reports', type: 'radio', checked: active === 'reports', click: () => openTool('reports') },
      { label: 'Settings', type: 'radio', checked: active === 'settings', click: () => openTool('settings') },
      { type: 'separator' },
      { label: 'Reload', accelerator: 'F5', enabled: onTool, click: edit(w => w.reload()) },
      { label: 'Force Reload', accelerator: 'Ctrl+Shift+R', enabled: onTool, click: edit(w => w.reloadIgnoringCache()) },
      { type: 'separator' },
      { label: 'Zoom In', accelerator: 'Ctrl+=', enabled: onTool, click: () => zoom(0.1) },
      { label: 'Zoom Out', accelerator: 'Ctrl+-', enabled: onTool, click: () => zoom(-0.1) },
      { label: 'Fit to Window', accelerator: 'Ctrl+0', enabled: onTool, click: () => zoom(0) },
      { label: 'Actual Size (100%)', enabled: onTool, click: () => { cfg.zoom[active] = 1; saveCfg(); applyZoomAll(); pushState(); } },
      { type: 'separator' },
      { label: 'Theme', submenu: [
        { label: 'Light', type: 'radio', checked: cfg.theme === 'light', click: () => runCmd('theme', 'light') },
        { label: 'Dark', type: 'radio', checked: cfg.theme === 'dark', click: () => runCmd('theme', 'dark') },
        { label: 'Match Windows', type: 'radio', checked: cfg.theme !== 'light' && cfg.theme !== 'dark', click: () => runCmd('theme', 'system') },
      ] },
      { label: 'Full Screen', accelerator: 'F11', type: 'checkbox', checked: win.isFullScreen(), click: () => win.setFullScreen(!win.isFullScreen()) },
    ];
    case 'tools': {
      const bgOn = status.bg.state === 'on' || status.bg.state === 'starting';
      return [
        { label: 'Quick Actions', submenu: (cfg.quick || []).length ? cfg.quick.map(a => ({ label: a.name.replace(/&/g, '&&'), click: () => ctx.quick.run(a.id).then(toast, e => toast({ ok: false, msg: e.message })) })) : [{ label: 'No quick actions yet', enabled: false }] },
        { label: 'Add New Job…', click: () => { openTool('jobs'); ui({ newJob: true }); } },
        { type: 'separator' },
        { label: bgOn ? 'Restart BG Server' : 'Start BG Server', click: () => runCmd(bgOn ? 'bg-restart' : 'bg-start') },
        { label: 'Stop BG Server', enabled: bgOn, click: () => runCmd('bg-stop') },
        { label: 'Restart Tools Server', click: () => runCmd('bridge-restart') },
        { type: 'separator' },
        { label: 'BG Server Setup (one time)', click: () => runCmd('bat', 'bg-setup') },
        { label: 'Open Port 5006 for Phones', click: () => runCmd('bat', 'firewall') },
        { label: 'Download Offline Files', click: () => runCmd('bat', 'offline-files') },
        { label: 'Check Scanner', click: () => runCmd('bat', 'scanner-check') },
        { type: 'separator' },
        { label: 'Set Up BG Server Automatically', click: () => F.autoSetup() },
        { label: 'Start BG Server When the App Opens', type: 'checkbox', checked: !!cfg.autoBg, click: m => { cfg.autoBg = m.checked; saveCfg(); pushState(); } },
        { type: 'separator' },
        { label: 'Back Up Now…', click: () => ipcInvoke('backup-now') },
        { label: 'Restore Backup…', click: () => ipcInvoke('backup-restore') },
        { type: 'separator' },
        { label: F.locked() ? 'Staff Mode: On (unlock in Settings)' : 'Turn Staff Mode On', enabled: !F.locked() && !!cfg.staff.pinHash, click: () => ipcInvoke('staff-lock') },
        { label: 'Show Log', click: () => { openTool('home'); ui({ showLog: true }); } },
      ];
    }
    case 'help': return [
      { label: 'Keyboard Shortcuts', click: shortcutsHelp },
      { label: 'Check for Updates', click: () => F.checkUpdates() },
      { label: 'Save Diagnostics File…', click: () => ipcInvoke('diag-save') },
      { label: 'Developer Tools', accelerator: 'F12', enabled: onTool, click: edit(w => w.toggleDevTools()) },
      { type: 'separator' },
      { label: 'About Cafe Studio', click: about },
    ];
  }
  return [];
}
const ipcInvoke = ch => F.invoke(ch).then(toast);
let menuOpen = null;
function openMenu(name, x, y) {
  if (!MENUS.includes(name) || !win) return;
  if (sideOpen) { sideOpen = false; layout(); }
  const trItems = items => items.map(it => { const o = Object.assign({}, it); if (o.label) o.label = L(o.label.replace(/&&/g, '&')).replace(/&/g, '&&'); if (o.submenu) o.submenu = trItems(o.submenu); return o; });
  const m = Menu.buildFromTemplate(trItems(menuTemplate(name)));
  menuOpen = name; ui({ menu: name });
  m.popup({ window: win, x: Math.round(x), y: Math.round(y), callback: () => { if (menuOpen === name) { menuOpen = null; ui({ menu: null }); } } });
}
ipcMain.on('menu', (e, name, x, y) => openMenu(name, x, y));


// ---------------------------------------------------------------- command palette (Ctrl+K)
let paletteView = null, paletteCmds = new Map(), paletteIsOpen = false;
function paletteList() {
  paletteCmds = new Map(); const out = []; let n = 0;
  const add = (group, label, hint, fn) => { const id = 'c' + (n++); paletteCmds.set(id, fn); out.push({ id, group, label, hint: hint || '' }); };
  add('Go to', 'Home', 'Ctrl+1', () => openTool('home'));
  add('Go to', 'Jobs & Dues', '', () => openTool('jobs'));
  add('Go to', 'Customer Files', '', () => openTool('inbox'));
  for (const a of cfg.quick || []) add('Quick actions', a.name, '', () => ctx.quick.run(a.id).then(toast, e => toast({ ok: false, msg: e.message })));
  add('Go to', 'Reports', '', () => openTool('reports'));
  if (!(F && F.locked())) add('Go to', 'Settings', '', () => openTool('settings'));
  TOOLS.forEach((t, i) => add('Tools', t.name, i < 8 ? 'Ctrl+' + (i + 2) : '', () => openTool(t.id)));
  for (const m of MENUS) {
    const walk = (items, prefix) => { for (const it of items) {
      if (it.type === 'separator' || it.enabled === false || it.type === 'radio') continue;
      if (it.submenu) { walk(it.submenu, (prefix ? prefix + ' › ' : '') + it.label + ' › '); continue; }
      if (it.label && it.click) add(m[0].toUpperCase() + m.slice(1), (prefix || '') + it.label.replace(/&&/g, '&'), it.accelerator ? String(it.accelerator).replace('Ctrl+=', 'Ctrl++') : '', () => it.click({ checked: true }, win));
    } };
    walk(menuTemplate(m), '');
  }
  return out;
}
function openPalette() {
  if (!win || paletteIsOpen) return;
  if (!paletteView) {
    shellCreating = true;
    paletteView = new WebContentsView({ webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true, spellcheck: false } });
    shellCreating = false;
    paletteView.setBackgroundColor('#00000000');
    paletteView.webContents.loadFile(path.join(__dirname, 'shell', 'palette.html'));
    paletteView.webContents.on('before-input-event', (ev, input) => { if (input.type === 'keyDown' && input.key === 'Escape') { closePalette(); ev.preventDefault(); } });
  }
  paletteIsOpen = true;
  win.contentView.addChildView(paletteView);
  const [w, h] = win.getContentSize(); paletteView.setBounds({ x: 0, y: 0, width: w, height: h });
  const send = () => { paletteView.webContents.send('palette-open', paletteList()); paletteView.webContents.focus(); };
  if (paletteView.webContents.isLoading()) paletteView.webContents.once('did-finish-load', send); else send();
}
function closePalette() {
  if (!paletteIsOpen) return; paletteIsOpen = false;
  try { win.contentView.removeChildView(paletteView); } catch (e) {}
  const v = views.get(active); if (v) v.view.webContents.focus();
}
ipcMain.on('palette-close', closePalette);
ipcMain.on('palette-run', (e, id) => { const fn = paletteCmds.get(id); closePalette(); if (fn) setTimeout(fn, 30); });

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

  ctx = {
    cfg, saveCfg, log, ui, ORIGIN, IS_WIN, pushState, status, bg, runCmd, openTool, scanTools, handlers: {}, runScan, logDir: () => LOG_DIR, F: () => F, activeTool: () => active,
    applyZoom: () => { applyZoomAll(); pushState(); }, win: () => win, toolsDir: () => toolsDir, TOOLS: () => TOOLS, views,
    lastTool: () => lastToolId || (TOOLS[0] || {}).id || '', setQuitting: () => { quitting = true; },
  };
  F = require('./features')(ctx);
  ctx.jobs = require('./jobs')(ctx); ctx.summary = require('./summary')(ctx); ctx.sync = require('./sync')(ctx); ctx.quick = require('./quick')(ctx);
  session.defaultSession.on('will-download', (e, item, wc) => { F.handleDownload(item, wc); });
  session.defaultSession.webRequest.onCompleted({ urls: ['http://127.0.0.1:5005/remove'] }, d => { if (d.statusCode === 200 && d.method === 'POST') F.count(lastToolId, 'bg'); });
  applyTheme();
  scanTools(); watchTools();
  createWindow();
  startBridge();
  log('app', 'Tools folder: ' + (toolsDir || '(not found)'));
  if (toolsDir && cfg.autoBg) bg.start();
  setInterval(poll, 2500); poll();
  F.start(); ctx.summary.start(); ctx.sync.start();
  // warm up the two busiest tools in the background so the first click is instant
  setTimeout(() => { for (const t of TOOLS) if (t.preload && toolFile(t) && !views.has(t.id)) { makeView(t); } layout(); pushState(); }, 2500);
});

app.on('before-quit', () => { quitting = true; try { ctx && ctx.jobs && ctx.jobs.flush(); } catch (e) {} });
app.on('window-all-closed', async () => {
  quitting = true;
  try { if (bg.child) await killTree(bg.child.pid); } catch (e) {}
  try { if (server) server.close(); } catch (e) {}
  app.quit();
});
