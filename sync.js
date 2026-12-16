'use strict';
// Several shop PCs working together on the same Wi-Fi: send files between PCs and see all reports in one place.
const { ipcMain } = require('electron');
const http = require('http');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const PORT = 8766;

module.exports = function init(ctx) {
  const { cfg, saveCfg, log } = ctx;
  const Y = {};
  const handle = (ch, fn) => { ctx.handlers[ch] = fn; ipcMain.handle(ch, fn); };
  const wrap = fn => async (e, arg) => { try { return await fn(arg); } catch (err) { log('app', 'Sync: ' + err.message); return { ok: false, msg: err.message }; } };
  const newKey = () => { const a = crypto.randomBytes(4).toString('hex').toUpperCase(); return a.slice(0, 4) + '-' + a.slice(4); };
  cfg.sync = Object.assign({ enabled: false, name: os.hostname().slice(0, 30), key: newKey(), peers: [] }, cfg.sync || {});
  const adminOnly = () => { if (ctx.F().locked()) throw new Error('Staff mode is on. Unlock with the admin PIN to do this.'); };
  const keyOk = k => { const a = Buffer.from(String(k || '')), b = Buffer.from(cfg.sync.key); return a.length === b.length && crypto.timingSafeEqual(a, b); };
  const ips = () => Object.values(os.networkInterfaces()).flat().filter(i => i && i.family === 'IPv4' && !i.internal).map(i => i.address);

  // ------------------------------------------------------------ server
  let server = null;
  Y.startServer = () => {
    Y.stopServer();
    if (!cfg.sync.enabled) return;
    const s = http.createServer(async (req, res) => {
      const send = (code, body, type) => { const b = Buffer.isBuffer(body) ? body : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body)); res.writeHead(code, { 'Content-Type': type || (Buffer.isBuffer(body) ? 'application/octet-stream' : 'application/json'), 'Content-Length': b.length, 'Cache-Control': 'no-store' }); res.end(b); };
      try {
        if (!keyOk(req.headers['x-cafe-key'])) return send(401, { error: 'Wrong pairing code' });
        const u = new URL(req.url, 'http://x'), p = u.pathname;
        if (p === '/sync/hello') return send(200, { name: cfg.sync.name, version: require('electron').app.getVersion() });
        if (p === '/sync/report') return send(200, Object.assign({ name: cfg.sync.name }, ctx.F().report()));
        if (p === '/sync/files') return send(200, { files: await ctx.F().inboxList() });
        if (p === '/sync/file' && req.method === 'GET') { const f = ctx.F().inboxPath(u.searchParams.get('n')); try { return send(200, await require('fs').promises.readFile(f)); } catch (e) { return send(404, { error: 'Not found' }); } }
        if (p === '/sync/file' && req.method === 'POST') {
          const name = path.basename(String(u.searchParams.get('name') || 'file')).replace(/[\\/:*?"<>|]/g, '_').slice(0, 120) || 'file';
          const chunks = []; let n = 0;
          for await (const c of req) { n += c.length; if (n > 60 * 1048576) return send(413, { error: 'File too large' }); chunks.push(c); }
          const saved = await ctx.F().saveToInbox(name, Buffer.concat(chunks));
          ctx.F().notify('File from ' + (u.searchParams.get('from') || 'another PC'), saved + ' is in Customer Files', () => ctx.openTool('inbox'));
          return send(200, { ok: true, name: saved });
        }
        send(404, { error: 'Unknown' });
      } catch (e) { try { send(500, { error: e.message }); } catch (x) {} }
    });
    s.on('error', e => { log('app', 'Sync server: ' + e.message); });
    s.listen(PORT, '0.0.0.0', () => { server = s; log('app', 'PC sync listening on port ' + PORT); });
  };
  Y.stopServer = () => { try { if (server) server.close(); } catch (e) {} server = null; };

  // ------------------------------------------------------------ client
  function call(peer, method, p, body, timeout = 4000) {
    return new Promise((resolve, reject) => {
      const req = http.request({ host: peer.host, port: peer.port || PORT, path: p, method, timeout, headers: Object.assign({ 'x-cafe-key': peer.key }, body ? { 'Content-Type': 'application/octet-stream', 'Content-Length': body.length } : {}) }, res => {
        const ch = []; res.on('data', c => ch.push(c)); res.on('end', () => resolve({ status: res.statusCode, buf: Buffer.concat(ch) }));
      });
      req.on('timeout', () => req.destroy(new Error('No answer from ' + (peer.name || peer.host)))); req.on('error', e => reject(new Error(e.code === 'ECONNREFUSED' ? (peer.name || peer.host) + ' is not reachable (is Cafe Studio open and PC sync on?)' : e.message)));
      req.end(body);
    });
  }
  const json = r => { try { return JSON.parse(r.buf.toString('utf8')); } catch (e) { return {}; } };
  const peerOf = id => { const p = cfg.sync.peers.find(x => x.id === id); if (!p) throw new Error('PC not found.'); return p; };
  const okOrThrow = r => { if (r.status === 401) throw new Error('Wrong pairing code for that PC.'); if (r.status !== 200) throw new Error(json(r).error || 'HTTP ' + r.status); return r; };

  Y.peerFile = async (id, name) => { const r = okOrThrow(await call(peerOf(id), 'GET', '/sync/file?n=' + encodeURIComponent(name), null, 15000)); return r.buf; };

  handle('sync-get', () => ({ enabled: cfg.sync.enabled, name: cfg.sync.name, key: cfg.sync.key, port: PORT, ips: ips(), peers: cfg.sync.peers.map(p => ({ id: p.id, name: p.name, host: p.host, port: p.port })) }));
  handle('sync-set', wrap(async p => {
    adminOnly();
    if ('name' in p) cfg.sync.name = String(p.name || 'Counter PC').trim().slice(0, 30) || 'Counter PC';
    if ('enabled' in p) { cfg.sync.enabled = !!p.enabled; if (cfg.sync.enabled) { ctx.F().openFirewall(true).catch(() => {}); } }
    if (p.newKey) cfg.sync.key = newKey();
    saveCfg(); Y.startServer(); return { ok: true, msg: '' };
  }));
  handle('sync-add', wrap(async ({ name, host, key }) => {
    adminOnly();
    host = String(host || '').trim(); key = String(key || '').trim().toUpperCase();
    if (!/^[\w.\-]{3,60}$/.test(host)) throw new Error('Enter the IP address of the other PC (for example 192.168.1.20).');
    if (!key) throw new Error('Enter the pairing code shown on the other PC.');
    const peer = { id: crypto.randomBytes(4).toString('hex'), name: String(name || host).trim().slice(0, 30), host, port: PORT, key };
    const r = okOrThrow(await call(peer, 'GET', '/sync/hello')); const h = json(r); if (h.name && !name) peer.name = h.name;
    cfg.sync.peers.push(peer); saveCfg(); return { ok: true, msg: 'Connected to ' + peer.name };
  }));
  handle('sync-remove', wrap(async ({ id }) => { adminOnly(); cfg.sync.peers = cfg.sync.peers.filter(p => p.id !== id); saveCfg(); return { ok: true, msg: 'PC removed' }; }));
  handle('sync-test', wrap(async ({ id }) => { const p = peerOf(id); okOrThrow(await call(p, 'GET', '/sync/hello')); return { ok: true, msg: p.name + ' is connected' }; }));
  handle('sync-reports', async () => {
    const out = [];
    await Promise.all(cfg.sync.peers.map(async p => { try { out.push({ id: p.id, name: p.name, ok: true, report: json(okOrThrow(await call(p, 'GET', '/sync/report'))) }); } catch (e) { out.push({ id: p.id, name: p.name, ok: false, error: e.message }); } }));
    return out;
  });
  handle('sync-files', wrap(async ({ id }) => { const p = peerOf(id); return { ok: true, files: json(okOrThrow(await call(p, 'GET', '/sync/files'))).files || [] }; }));
  handle('sync-send', wrap(async ({ id, name }) => {
    const p = peerOf(id), f = ctx.F().inboxPath(name); if (!f) throw new Error('File not found.');
    const buf = await require('fs').promises.readFile(f);
    okOrThrow(await call(p, 'POST', '/sync/file?name=' + encodeURIComponent(path.basename(f)) + '&from=' + encodeURIComponent(cfg.sync.name), buf, 60000));
    return { ok: true, msg: 'Sent to ' + p.name };
  }));
  handle('sync-pull', wrap(async ({ id, name }) => { const p = peerOf(id); const buf = await Y.peerFile(id, name); const n = await ctx.F().saveToInbox(name, buf); return { ok: true, msg: 'Copied ' + n + ' from ' + p.name }; }));

  Y.start = () => Y.startServer();
  return Y;
};
