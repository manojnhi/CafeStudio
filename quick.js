'use strict';
// Quick actions: a saved list of steps that drives a tool for you (open, send latest file, press a button, wait, ...).
const { ipcMain } = require('electron');
const crypto = require('crypto');

module.exports = function init(ctx) {
  const { cfg, saveCfg, log, ui } = ctx;
  const Q = {};
  const handle = (ch, fn) => { ctx.handlers[ch] = fn; ipcMain.handle(ch, fn); };
  const wrap = fn => async (e, arg) => { try { return await fn(arg); } catch (err) { log('app', 'Quick action: ' + err.message); return { ok: false, msg: err.message }; } };
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const adminOnly = () => { if (ctx.F().locked()) throw new Error('Staff mode is on. Unlock with the admin PIN to do this.'); };

  const PRESETS = [
    { id: 'q-passport', name: 'Passport photos: latest file → remove background → print', steps: [
      { t: 'open', tool: 'passport' }, { t: 'send', file: 'latest', sel: '#photo1', direct: '1' },
      { t: 'click', sel: '#aiRemove' }, { t: 'waitfor', sel: '#undoBg:not([disabled])', timeout: 120 },
      { t: 'set', sel: '#pageSize', value: '4x6' }, { t: 'set', sel: '#copies', value: '6' },
      { t: 'click', sel: '#generatePreview' }, { t: 'waitfor', sel: '#print:not([disabled])', timeout: 40 }, { t: 'click', sel: '#print' }] },
    { id: 'q-passport-nobg', name: 'Passport photos: latest file → print (no background removal)', steps: [
      { t: 'open', tool: 'passport' }, { t: 'send', file: 'latest', sel: '#photo1', direct: '1' }, { t: 'wait', ms: 1200 },
      { t: 'set', sel: '#pageSize', value: '4x6' }, { t: 'set', sel: '#copies', value: '6' },
      { t: 'click', sel: '#generatePreview' }, { t: 'waitfor', sel: '#print:not([disabled])', timeout: 40 }, { t: 'click', sel: '#print' }] },
  ];
  if (!cfg.quickSeeded) { cfg.quick = (cfg.quick || []).concat(PRESETS); cfg.quickSeeded = true; saveCfg(); }
  cfg.quick = cfg.quick || [];
  let running = '';

  const pageJs = {
    set: s => '(()=>{const e=document.querySelector(' + JSON.stringify(s.sel) + ');if(!e)return "not found: ' + String(s.sel).replace(/["\\]/g, '') + '";e.value=' + JSON.stringify(String(s.value)) + ';e.dispatchEvent(new Event("input",{bubbles:true}));e.dispatchEvent(new Event("change",{bubbles:true}));return "ok"})()',
    click: s => '(()=>{let e=null;const sel=' + JSON.stringify(s.sel || '') + ',tx=' + JSON.stringify(String(s.text || '').toLowerCase()) + ';if(sel)e=document.querySelector(sel);else if(tx){e=[...document.querySelectorAll("button,a,label,[role=button],input[type=button],input[type=submit]")].find(x=>((x.textContent||x.value||"").trim().toLowerCase()).includes(tx))}if(!e)return "not found: "+(sel||tx);if(e.disabled)return "disabled: "+(sel||tx);e.click();return "ok"})()',
    waitfor: s => '(async()=>{const sel=' + JSON.stringify(s.sel) + ',end=Date.now()+' + (Math.max(1, Number(s.timeout) || 30) * 1000) + ';while(Date.now()<end){if(document.querySelector(sel))return "ok";await new Promise(r=>setTimeout(r,200))}return "timed out waiting for "+sel})()',
  };

  async function runSteps(steps, label) {
    let tool = null;
    for (let i = 0; i < steps.length; i++) {
      const s = steps[i], at = 'step ' + (i + 1) + ' (' + s.t + ')';
      if (s.t === 'open') { tool = s.tool; ctx.openTool(tool); const v = ctx.views.get(tool); if (!v) throw new Error(at + ': tool "' + tool + '" is not available.'); if (v.view.webContents.isLoading()) await new Promise(r => v.view.webContents.once('did-finish-load', r)); await sleep(300); continue; }
      if (s.t === 'wait') { await sleep(Math.min(120000, Math.max(0, Number(s.ms) || 0))); continue; }
      if (s.t === 'toast') { ui({ toast: { ok: true, msg: String(s.msg || '') } }); continue; }
      if (s.t === 'send') {
        let name = s.file;
        if (!name || name === 'latest') { const l = (await ctx.F().inboxList()).filter(f => !f.pdf); if (!l.length) throw new Error(at + ': there is no photo in Customer Files.'); name = l[0].name; }
        const r = await ctx.F().invoke('inbox-send', { name, tool: s.tool || tool, sel: s.sel, direct: s.direct === '1' || s.direct === true }); if (!r || !r.ok) throw new Error(at + ': ' + ((r && r.msg) || 'could not send the file')); await sleep(900); continue;
      }
      if (['set', 'click', 'waitfor'].includes(s.t)) {
        const v = ctx.views.get(tool || ctx.activeTool()); if (!v) throw new Error(at + ': open a tool first.');
        const res = await v.view.webContents.executeJavaScript(pageJs[s.t](s));
        if (res !== 'ok') throw new Error(at + ': ' + res);
        continue;
      }
      throw new Error(at + ': unknown step type.');
    }
  }

  Q.run = async id => {
    const a = cfg.quick.find(x => x.id === id); if (!a) throw new Error('Quick action not found.');
    if (running) throw new Error('Another quick action is still running.');
    running = id; ctx.pushState();
    try { log('app', 'Quick action: ' + a.name); await runSteps(a.steps, a.name); return { ok: true, msg: a.name.split(':')[0] + ' done' }; }
    finally { running = ''; ctx.pushState(); }
  };
  const clean = a => ({ id: a.id || 'q-' + crypto.randomBytes(3).toString('hex'), name: String(a.name || 'Quick action').trim().slice(0, 80),
    steps: (a.steps || []).slice(0, 40).map(s => ({ t: String(s.t), tool: s.tool && String(s.tool).slice(0, 60), file: s.file && String(s.file).slice(0, 120), sel: s.sel && String(s.sel).slice(0, 200), direct: s.direct && String(s.direct).slice(0, 2), text: s.text && String(s.text).slice(0, 80),
      value: s.value !== undefined ? String(s.value).slice(0, 100) : undefined, ms: s.ms !== undefined ? Number(s.ms) || 0 : undefined, timeout: s.timeout !== undefined ? Number(s.timeout) || 30 : undefined, msg: s.msg && String(s.msg).slice(0, 120) }))
      .map(s => { Object.keys(s).forEach(k => s[k] === undefined && delete s[k]); return s; }) });
  handle('quick-list', () => ({ actions: cfg.quick, running }));
  handle('quick-run', wrap(({ id }) => Q.run(id)));
  handle('quick-save', wrap(async a => { adminOnly(); const c = clean(a), i = cfg.quick.findIndex(x => x.id === c.id); if (i >= 0) cfg.quick[i] = c; else cfg.quick.push(c); saveCfg(); ctx.pushState(); return { ok: true, msg: 'Saved', id: c.id }; }));
  handle('quick-delete', wrap(async ({ id }) => { adminOnly(); cfg.quick = cfg.quick.filter(x => x.id !== id); saveCfg(); ctx.pushState(); return { ok: true, msg: 'Deleted' }; }));
  handle('quick-reset', wrap(async () => { adminOnly(); cfg.quick = PRESETS.map(p => JSON.parse(JSON.stringify(p))); saveCfg(); ctx.pushState(); return { ok: true, msg: 'Quick actions reset' }; }));
  Q.running = () => running;
  return Q;
};
