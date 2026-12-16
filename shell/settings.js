/* Settings page (tabs). Uses PG helpers from pages.js and globals of index.html. */
(function () {
  const { rupee, call, opt, locked, modal } = Object.assign({}, PG, { modal: PG.modal });
  const TABS = [['general', 'General'], ['printing', 'Printing'], ['receipt', 'Receipt & rates'], ['quick', 'Quick actions'], ['summary', 'Daily summary'], ['pcs', 'Shop PCs'], ['backup', 'Backup & updates'], ['nav', 'Navigation'], ['setup', 'Setup']];
  let tab = 'general', printers = [], printConf = {}, qEdit = null;
  const PAPER = [['auto', 'Automatic (tool decides)'], ['A4', 'A4'], ['A5', 'A5'], ['4x6', '4 × 6 in (10 × 15 cm)'], ['5x7', '5 × 7 in'], ['6x8', '6 × 8 in'], ['Letter', 'Letter']];
  const ICONS_CHOICE = ['passport', 'print', 'resize', 'pdf', 'custom', 'camera', 'idcard', 'cart', 'calc', 'star'];
  const ex = () => S.extra || {};
  const chk = (k, label, on) => `<label class="chk big"><input type="checkbox" data-pref="${k}" ${on ? 'checked' : ''}> ${label}</label>`;
  const F = (id, label, val, ph, type, extra) => `<label>${label}<input id="${id}" type="${type || 'text'}" value="${esc(val == null ? '' : val)}" placeholder="${esc(ph || '')}" ${extra || ''}></label>`;

  // ------------------------------------------------------------------ tabs
  const TAB = {
    async general() {
      const pr = ex().prefs || {}, st = ex().staff || {};
      return `
      <section class="card"><h3>Language</h3><p class="mut">Choose the language of menus, buttons and messages. The tools themselves have their own language setting.</p>
        <div class="seg" id="langseg"><button data-lang="en" class="${S.lang !== 'hi' ? 'on' : ''}">English</button><button data-lang="hi" class="${S.lang === 'hi' ? 'on' : ''}">हिन्दी</button></div></section>
      <section class="card"><h3>Notifications and startup</h3>
        ${[['notify', 'Show a notification when a phone sends a file or a file is saved'], ['sound', 'Play a sound with notifications'], ['saveScans', 'Save every scanner scan in Customer Files'], ['tray', 'Keep running in the tray when the window is closed'], ['startWithWindows', 'Start Cafe Studio when Windows starts']].map(([k, l]) => chk(k, l, pr[k])).join('')}
        <p class="mut">Phone alerts work for files sent over the shop Wi-Fi (offline mode). Files sent through the online QR open inside the tool itself.</p></section>
      <section class="card"><h3>Staff mode</h3>
        ${st.has ? `<p class="mut">An admin PIN is set. In staff mode the tools, jobs and receipts work normally, but Settings, adding or removing tools, deleting jobs and server setup are locked.</p>
          <div class="row"><button class="btn pri" data-st="lock">Turn staff mode on</button><button class="btn" data-st="clear">Remove PIN…</button></div>`
        : `<p class="mut">Set a PIN (4 to 12 digits) so staff can use the tools but cannot change anything.</p>
          <div class="frm"><input id="newPin" type="password" inputmode="numeric" maxlength="12" placeholder="New admin PIN"><button class="btn pri" data-st="set">Set PIN</button></div>`}</section>
      <section class="card"><h3>Help and support</h3><p class="mut">If something does not work, save a diagnostics file and send it. It contains logs and settings, and never passwords or PINs.</p>
        <div class="row"><button class="btn" data-sx="diag">Save diagnostics file…</button></div></section>`;
    },
    async printing() {
      printers = (await shop.call('printers')) || []; printConf = (await shop.call('print-get')) || {};
      return `<section class="card"><h3>Printing</h3><p class="mut">Choose “Print directly” to send a tool's print jobs straight to a printer without the Windows print window.</p>
        <div class="ptable"><div class="phead"><span>Tool</span><span>When printing</span><span>Printer</span><span>Paper</span><span>Copies</span><span>Margins</span></div>
        ${S.allTools.map(t => { const c = printConf[t.id] || {}; return `<div class="prw" data-pt="${t.id}"><b>${esc(t.name)}</b>
          <select data-f="mode">${opt('ask', 'Ask every time', c.mode || 'ask')}${opt('direct', 'Print directly', c.mode || 'ask')}</select>
          <select data-f="printer"><option value="">Default printer</option>${printers.map(p => opt(p.name, p.label + (p.isDefault ? ' (default)' : ''), c.printer || '')).join('')}</select>
          <select data-f="paper">${PAPER.map(p => opt(p[0], p[1], c.paper || 'auto')).join('')}</select>
          <input data-f="copies" type="number" min="1" max="99" value="${c.copies || 1}">
          <select data-f="margins">${opt('none', 'None', c.margins || 'none')}${opt('default', 'Default', c.margins || 'none')}</select></div>`; }).join('')}</div>
        ${printers.length ? '' : '<p class="mut">No printers were found. Install your printer in Windows and reopen this page.</p>'}</section>`;
    },
    async receipt() {
      const r = (await shop.call('receipt-get')) || {}, rt = (await shop.call('rates-get')) || { rates: [] }, wa = (await shop.call('wa-get')) || { templates: {} };
      printers = (await shop.call('printers')) || [];
      return `
      <section class="card"><h3>Receipt and token</h3><p class="mut">Printed for a job on a thermal roll printer (58 mm or 80 mm) or any other printer.</p>
        <div class="grid2">${F('rcShop', 'Shop name', r.shopName)}${F('rcPhone', 'Phone', r.phone)}</div>
        <div class="grid2">${F('rcAddr', 'Address', r.address)}${F('rcFoot', 'Footer line', r.footer)}</div>
        <div class="grid2">${F('rcQr', 'QR on the receipt (for example your UPI link: upi://pay?pa=name@bank&pn=Shop)', r.qrText)}
          <label>Paper width<select id="rcW">${opt(58, '58 mm roll', r.width)}${opt(80, '80 mm roll', r.width)}</select></label></div>
        <div class="grid2"><label>Receipt printer<select id="rcPrinter"><option value="">Default printer</option>${printers.map(p => opt(p.name, p.label, r.printer || '')).join('')}</select></label>
          <div><label class="chk big"><input type="checkbox" id="rcDirect" ${r.direct ? 'checked' : ''}> Print directly (no print window)</label><label class="chk big"><input type="checkbox" id="rcShowQr" ${r.showQr ? 'checked' : ''}> Show the QR code</label></div></div>
        <div class="row"><button class="btn pri" data-rc="save">Save receipt settings</button></div></section>
      <section class="card"><h3>Rate card</h3><p class="mut">Your prices. They appear as quick choices when you write a job, and you can print them as a rate list for the shop wall.</p>
        <div id="rateRows">${rt.rates.map(rateRow).join('') || rateRow({ name: '', price: '' })}</div>
        <div class="row" style="margin-top:8px"><button class="btn sm" data-rt="add">+ Add item</button><button class="btn pri" data-rt="save">Save rate card</button><button class="btn" data-rt="print">Print rate list (A4)</button></div></section>
      <section class="card"><h3>WhatsApp messages</h3><p class="mut">Messages for the “WhatsApp…” button on a job. You can use {name}, {amount}, {paid}, {balance}, {token}, {due} and {shop}.</p>
        <label>Work is ready<textarea id="waReady" rows="2">${esc(wa.templates.ready || '')}</textarea></label><label>Payment reminder<textarea id="waDue" rows="2">${esc(wa.templates.due || '')}</textarea></label><label>Thank you<textarea id="waThanks" rows="2">${esc(wa.templates.thanks || '')}</textarea></label>
        <div class="grid2"><label>Open WhatsApp in<select id="waMode">${opt('app', 'WhatsApp Web inside Cafe Studio', wa.mode)}${opt('browser', 'My web browser (wa.me)', wa.mode)}${opt('desktop', 'WhatsApp desktop app', wa.mode)}</select></label>${F('waCc', 'Country code for 10-digit numbers', wa.countryCode, '91')}</div>
        <div class="row"><button class="btn pri" data-wa="save">Save messages</button></div>
        <p class="mut">WhatsApp opens with the message already typed. You press Send yourself; Cafe Studio cannot send WhatsApp messages on its own.</p></section>`;
    },
    async quick() {
      const q = (await shop.call('quick-list')) || { actions: [] };
      if (qEdit) return quickEditor();
      return `<section class="card"><h3>Quick actions</h3><p class="mut">A quick action is a saved list of steps that works a tool for you: open the tool, send the latest customer photo, press buttons, wait and print. Run them from Home, the Tools menu or Ctrl+K.</p>
        <div class="qlist">${q.actions.map(a => `<div class="qrow"><div><b>${esc(a.name)}</b><div class="mut">${a.steps.length} steps</div></div><div class="row"><button class="btn sm pri" data-qa="run" data-id="${a.id}">Run</button><button class="btn sm" data-qa="edit" data-id="${a.id}">Edit</button><button class="btn sm danger" data-qa="del" data-id="${a.id}">Delete</button></div></div>`).join('') || '<p class="mut">No quick actions yet.</p>'}</div>
        <div class="row" style="margin-top:10px"><button class="btn pri" data-qa="new">+ New quick action</button><button class="btn" data-qa="reset">Restore the ready-made ones</button></div></section>`;
    },
    async summary() {
      const s = (await shop.call('summary-get')) || { telegram: {}, email: {} };
      return `<section class="card"><h3>Daily summary on your phone</h3><p class="mut">Every evening Cafe Studio sends you the day's earnings, prints, scans, open jobs and udhaar by Telegram and/or email. It needs the internet.</p>
        <label class="chk big"><input type="checkbox" id="smOn" ${s.enabled ? 'checked' : ''}> Send the summary every day at <input id="smTime" type="time" value="${esc(s.time || '21:30')}" style="width:110px"></label></section>
      <section class="card"><h3>Telegram (free)</h3><p class="mut">1) In Telegram open <b>@BotFather</b>, send /newbot and copy the token it gives you. 2) Open your new bot and press Start. 3) Open <b>@userinfobot</b> to see your chat ID. Paste both below.</p>
        <div class="grid2">${F('tgToken', 'Bot token' + (s.telegram.hasToken ? ' (saved — leave empty to keep)' : ''), '', '123456:ABC…', 'password')}${F('tgChat', 'Your chat ID', s.telegram.chatId, '123456789')}</div>
        <div class="row"><button class="btn" data-sm="test-telegram">Send a test to Telegram</button></div></section>
      <section class="card"><h3>Email</h3><p class="mut">Use your email provider's SMTP settings (Gmail needs an “app password”).</p>
        <div class="grid3">${F('emHost', 'SMTP server', s.email.host, 'smtp.gmail.com')}${F('emPort', 'Port', s.email.port, '587', 'number')}<label class="chk big" style="align-self:end"><input type="checkbox" id="emSecure" ${s.email.secure ? 'checked' : ''}> Secure (port 465)</label></div>
        <div class="grid2">${F('emUser', 'User name', s.email.user)}${F('emPass', 'Password' + (s.email.hasPass ? ' (saved — leave empty to keep)' : ''), '', '', 'password')}</div>
        <div class="grid2">${F('emTo', 'Send the summary to', s.email.to)}${F('emFrom', 'From (optional)', s.email.from)}</div>
        <div class="row"><button class="btn" data-sm="test-email">Send a test email</button></div></section>
      <div class="row"><button class="btn pri" data-sm="save">Save summary settings</button><button class="btn" data-sm="preview">Preview today's message</button></div>`;
    },
    async pcs() {
      const y = (await shop.call('sync-get')) || { peers: [], ips: [] };
      return `<section class="card"><h3>This PC</h3><p class="mut">Connect your shop PCs on the same Wi-Fi or cable network. Then you can send customer files between them and see all reports together.</p>
        <label class="chk big"><input type="checkbox" id="syOn" ${y.enabled ? 'checked' : ''}> Let other shop PCs connect to this PC</label>
        <div class="grid2">${F('syName', 'Name of this PC', y.name, 'Counter PC')}<div><label>Pairing code<div class="frm"><code class="big">${esc(y.key)}</code><button class="btn sm" data-sy="newkey">New code</button></div></label></div></div>
        <p class="mut">Type this on the other PC: address <b>${(y.ips || []).map(esc).join(' or ') || 'not connected to a network'}</b> and the pairing code above. Windows may ask once to allow Cafe Studio through the firewall.</p>
        <div class="row"><button class="btn pri" data-sy="save">Save</button></div></section>
      <section class="card"><h3>Other shop PCs</h3>
        ${y.peers.length ? y.peers.map(p => `<div class="qrow"><div><b>${esc(p.name)}</b><div class="mut">${esc(p.host)}</div></div><div class="row"><button class="btn sm" data-sy="test" data-id="${p.id}">Test</button><button class="btn sm danger" data-sy="remove" data-id="${p.id}">Remove</button></div></div>`).join('') : '<p class="mut">No other PC connected yet.</p>'}
        <h4 style="margin:16px 0 6px">Add a PC</h4><div class="grid3">${F('syPName', 'Name', '', 'Billing PC')}${F('syHost', 'Its address (IP)', '', '192.168.1.20')}${F('syKey', 'Its pairing code', '', 'ABCD-1234')}</div>
        <div class="row"><button class="btn pri" data-sy="add">Connect</button></div></section>`;
    },
    async backup() {
      const bk = ex().backup || {}, up = ex().update || {};
      return `<section class="card"><h3>Backup and restore</h3>
        <p class="mut">A backup holds all your tools, settings, jobs, QR keys and reports in one .zip file. Save it on a USB drive or in a Google Drive folder.</p>
        <div class="row"><button class="btn pri" data-bk="now">Back up now…</button><button class="btn" data-bk="restore">Restore a backup…</button></div>
        <div class="frm" style="margin-top:12px"><span class="mut">Automatic backup folder:</span><code>${esc(bk.folder || 'not set')}</code><button class="btn" data-bk="folder">Choose folder…</button>${bk.folder ? '<button class="btn" data-bk="off">Turn off</button>' : ''}
          <label class="chk">every <input id="bkDays" type="number" min="1" max="60" value="${bk.everyDays || 7}" style="width:56px"> days</label></div>
        <p class="mut" id="bkLast">Last backup: ${bk.last ? new Date(bk.last).toLocaleString('en-IN') : 'never'}</p></section>
      <section class="card"><h3>Updates</h3>
        <p class="mut">Version ${esc(S.version)} · <span id="updMsg">${esc(up.msg || '')}</span></p>
        <div class="row"><button class="btn" data-upd="check">Check for updates</button><button class="btn pri" data-upd="install" id="updInstall" ${up.state === 'ready' ? '' : 'hidden'}>Restart and update</button></div></section>`;
    },
    async nav() {
      const tl = S.allTools;
      return `<section class="card"><h3>Navigation</h3><p class="mut">Change the order, name, colour and icon of the tools in the left bar, or hide a tool.</p>
        <div class="navlist">${tl.map((t, i) => `<div class="nrow" data-nid="${t.id}"><span class="ic nic" style="--c:${t.color}">${svg(t.icon)}</span>
          <input data-n="name" value="${esc(t.name)}" maxlength="40" aria-label="Name"><input data-n="color" type="color" value="${t.color}" aria-label="Colour">
          <select data-n="icon">${ICONS_CHOICE.map(x => opt(x, x === 'idcard' ? 'ID card' : x[0].toUpperCase() + x.slice(1), t.icon)).join('')}</select>
          <label class="chk"><input type="checkbox" data-n="vis" ${t.hidden ? '' : 'checked'}> Show</label>
          <button class="ib2" data-mv="-1" ${i === 0 ? 'disabled' : ''} title="Move up">${svg('up')}</button><button class="ib2" data-mv="1" ${i === tl.length - 1 ? 'disabled' : ''} title="Move down">${svg('down')}</button></div>`).join('')}</div>
        <div class="row" style="margin-top:10px"><button class="btn" data-nav="reset">Reset navigation</button></div></section>`;
    },
    async setup() {
      const su = ex().setup || {};
      return `<section class="card"><h3>Automatic setup</h3>
        <p class="mut">Installs Python 3.13 if needed, the background-removal packages, and opens the firewall ports for phones (5006) and other shop PCs (8766). Needs the internet; Windows asks permission once for the firewall.</p>
        <div class="row"><button class="btn pri" data-su="run" id="suRun" ${su.running ? 'disabled' : ''}>Set up BG Server automatically</button><button class="btn" data-su="fw">Open firewall ports</button></div>
        <p class="mut" id="suMsg">${esc(su.msg || '')}</p></section>`;
    },
  };
  const rateRow = r => `<div class="prow2"><input data-rn placeholder="Item (e.g. Passport photo 8 pcs)" value="${esc(r.name)}" maxlength="50"><input data-rp type="number" min="0" step="0.5" placeholder="₹" value="${r.price}"><button class="ib2" data-rt="del" title="Remove">${svg('trash')}</button></div>`;

  // ------------------------------------------------------------------ quick action editor
  const STEPS = { open: 'Open a tool', send: 'Send a customer file to the tool', set: 'Set a field', click: 'Press a button', waitfor: 'Wait until something appears', wait: 'Wait a few seconds', toast: 'Show a message' };
  function stepRow(s) {
    const tools = S.allTools.map(t => opt(t.id, t.name, s.tool)).join('');
    const f = { open: `<select data-k="tool">${tools}</select>`, send: `<input data-k="file" placeholder="latest, or a file name" value="${esc(s.file || 'latest')}"><input data-k="sel" placeholder="Upload field selector (optional)" value="${esc(s.sel || '')}"><select data-k="direct">${opt('', 'Normal', s.direct || '')}${opt('1', 'Open directly in the cropper', s.direct || '')}</select>`,
      set: `<input data-k="sel" placeholder="Field selector, e.g. #copies" value="${esc(s.sel || '')}"><input data-k="value" placeholder="Value" value="${esc(s.value || '')}">`,
      click: `<input data-k="sel" placeholder="Button selector, e.g. #print" value="${esc(s.sel || '')}"><input data-k="text" placeholder="or button text" value="${esc(s.text || '')}">`,
      waitfor: `<input data-k="sel" placeholder="Selector to wait for" value="${esc(s.sel || '')}"><input data-k="timeout" type="number" min="1" placeholder="Seconds" value="${esc(s.timeout || 30)}">`,
      wait: `<input data-k="ms" type="number" min="0" step="100" placeholder="Milliseconds" value="${esc(s.ms === undefined ? 1000 : s.ms)}">`, toast: `<input data-k="msg" placeholder="Message" value="${esc(s.msg || '')}">` }[s.t] || '';
    return `<div class="step" data-t="${s.t}"><select data-k="t">${Object.entries(STEPS).map(([k, l]) => opt(k, l, s.t)).join('')}</select><div class="sf">${f}</div><button class="ib2" data-qs="up" title="Move up">${svg('up')}</button><button class="ib2" data-qs="down" title="Move down">${svg('down')}</button><button class="ib2" data-qs="del" title="Remove">${svg('trash')}</button></div>`;
  }
  function quickEditor() {
    return `<section class="card"><h3>${qEdit.id ? 'Edit quick action' : 'New quick action'}</h3>
      <label>Name<input id="qName" value="${esc(qEdit.name)}" maxlength="80"></label>
      <div id="qSteps">${qEdit.steps.map(stepRow).join('')}</div>
      <div class="row" style="margin:8px 0"><button class="btn sm" data-qa="addstep">+ Add step</button></div>
      <p class="mut">A selector is the technical name of a button or field inside a tool (for example <code>#print</code>). Ask for help if you need to find one: right-click the button in a tool and choose Inspect from the Help menu's Developer Tools.</p>
      <div class="row"><button class="btn pri" data-qa="save">Save</button><button class="btn" data-qa="cancel">Cancel</button></div></section>`;
  }
  const readSteps = () => [...document.querySelectorAll('#qSteps .step')].map(r => { const o = { t: r.querySelector('[data-k=t]').value }; r.querySelectorAll('.sf [data-k]').forEach(i => { o[i.dataset.k] = i.type === 'number' ? Number(i.value) : i.value; }); return o; });

  // ------------------------------------------------------------------ render
  window.renderSettings = async function () {
    const body = await TAB[tab]();
    $('#page-settings').innerHTML = `<div class="ph1"><div><h1>Settings</h1></div></div><div class="tabs">${TABS.map(([k, l]) => `<button data-tab="${k}" class="${k === tab ? 'on' : ''}">${l}</button>`).join('')}</div><div id="stab">${body}</div>`;
    if (window.I18N && window.I18N.refresh) window.I18N.refresh();
  };
  window.liveSettings = function () {
    const e = ex(), up = e.update || {}, su = e.setup || {}, bk = e.backup || {};
    let el;
    if ((el = $('#updMsg'))) el.textContent = up.msg || '';
    if ((el = $('#updInstall'))) el.hidden = up.state !== 'ready';
    if ((el = $('#suMsg'))) el.textContent = su.msg || '';
    if ((el = $('#suRun'))) el.disabled = !!su.running;
    if ((el = $('#bkLast'))) el.textContent = 'Last backup: ' + (bk.last ? new Date(bk.last).toLocaleString('en-IN') : 'never');
  };
  const refresh = () => window.renderSettings();

  // ------------------------------------------------------------------ events
  document.addEventListener('click', async ev => {
    const b = ev.target.closest('button'); if (!b || b.disabled || S.active !== 'settings') return;
    const d = b.dataset;
    if (d.tab) { tab = d.tab; qEdit = null; return refresh(); }
    if (d.lang) { shop.cmd('lang', d.lang); return; }
    if (d.sx === 'diag') return call('diag-save');
    if (d.st === 'set') { const r = await call('staff-set-pin', { pin: $('#newPin').value }); if (r && r.ok) refresh(); return; }
    if (d.st === 'lock') return call('staff-lock');
    if (d.st === 'clear') { const pin = await askPin('Enter the admin PIN to remove it'); if (pin === null) return; const r = await call('staff-clear', { pin }); if (r && r.ok) refresh(); return; }
    if (d.bk === 'now') return call('backup-now');
    if (d.bk === 'restore') return call('backup-restore');
    if (d.bk === 'folder') { await call('backup-folder'); return refresh(); }
    if (d.bk === 'off') { await call('backup-auto-set', { off: true }); return refresh(); }
    if (d.su === 'run') return call('auto-setup');
    if (d.su === 'fw') return call('open-firewall');
    if (d.nav === 'reset') { await call('nav-reset'); return refresh(); }
    if (d.mv) { const row = b.closest('.nrow'), ids = [...document.querySelectorAll('.nrow')].map(x => x.dataset.nid), i = ids.indexOf(row.dataset.nid), j = i + Number(d.mv); if (j < 0 || j >= ids.length) return; [ids[i], ids[j]] = [ids[j], ids[i]]; await call('nav-set', { order: ids }); return refresh(); }
    // receipt / rates / whatsapp
    if (d.rc === 'save') { const r = await call('receipt-set', { shopName: $('#rcShop').value, phone: $('#rcPhone').value, address: $('#rcAddr').value, footer: $('#rcFoot').value, qrText: $('#rcQr').value, width: $('#rcW').value, printer: $('#rcPrinter').value, direct: $('#rcDirect').checked, showQr: $('#rcShowQr').checked }); if (r && r.ok) toast({ ok: true, msg: 'Receipt settings saved' }); return; }
    if (d.rt === 'add') { $('#rateRows').insertAdjacentHTML('beforeend', rateRow({ name: '', price: '' })); $('#rateRows').lastElementChild.querySelector('input').focus(); return; }
    if (d.rt === 'del') { const rows = document.querySelectorAll('.prow2'); if (rows.length > 1) b.closest('.prow2').remove(); else b.closest('.prow2').querySelectorAll('input').forEach(i => { i.value = ''; }); return; }
    if (d.rt === 'save') { const rates = [...document.querySelectorAll('.prow2')].map(r => ({ name: r.querySelector('[data-rn]').value, price: r.querySelector('[data-rp]').value })); const r = await call('rates-set', { rates }); if (r && r.ok) { const g = await shop.call('rates-get'); window.setRateNames && window.setRateNames(g.rates); } return; }
    if (d.rt === 'print') return call('rates-print');
    if (d.wa === 'save') { const r = await call('wa-set', { templates: { ready: $('#waReady').value, due: $('#waDue').value, thanks: $('#waThanks').value }, mode: $('#waMode').value, countryCode: $('#waCc').value }); if (r && r.ok) toast({ ok: true, msg: 'Messages saved' }); return; }
    // quick actions
    if (d.qa === 'run') return call('quick-run', { id: d.id });
    if (d.qa === 'new') { qEdit = { id: '', name: '', steps: [{ t: 'open', tool: (S.allTools[0] || {}).id }] }; return refresh(); }
    if (d.qa === 'edit') { const q = await shop.call('quick-list'); qEdit = JSON.parse(JSON.stringify(q.actions.find(a => a.id === d.id))); return refresh(); }
    if (d.qa === 'del') { if (!confirm('Delete this quick action?')) return; await call('quick-delete', { id: d.id }); return refresh(); }
    if (d.qa === 'reset') { if (!confirm('Replace your quick actions with the ready-made ones?')) return; await call('quick-reset'); return refresh(); }
    if (d.qa === 'cancel') { qEdit = null; return refresh(); }
    if (d.qa === 'addstep') { $('#qSteps').insertAdjacentHTML('beforeend', stepRow({ t: 'click' })); return; }
    if (d.qa === 'save') { const r = await call('quick-save', { id: qEdit.id, name: $('#qName').value, steps: readSteps() }); if (r && r.ok) { qEdit = null; refresh(); } return; }
    if (d.qs) { const row = b.closest('.step'); if (d.qs === 'del') row.remove(); else if (d.qs === 'up' && row.previousElementSibling) row.previousElementSibling.before(row); else if (d.qs === 'down' && row.nextElementSibling) row.nextElementSibling.after(row); return; }
    // summary
    if (d.sm) {
      const payload = () => ({ enabled: $('#smOn').checked, time: $('#smTime').value, telegram: { chatId: $('#tgChat').value, token: $('#tgToken').value }, email: { host: $('#emHost').value, port: $('#emPort').value, secure: $('#emSecure').checked, user: $('#emUser').value, pass: $('#emPass').value, to: $('#emTo').value, from: $('#emFrom').value } });
      if (d.sm === 'save') { const r = await call('summary-set', payload()); if (r && r.ok) refresh(); return; }
      if (d.sm === 'preview') { const r = await shop.call('summary-preview'); PG.modal('<h3>Today\'s summary</h3><pre class="pre">' + esc(r.text) + '</pre><div class="row"><button class="btn" data-close>Close</button></div>'); return; }
      if (d.sm.startsWith('test-')) { const s = await shop.call('summary-set', payload()); if (!s || !s.ok) { toast(s); return; } b.disabled = true; await call('summary-test', { channel: d.sm.slice(5) }); b.disabled = false; return; }
    }
    // shop PCs
    if (d.sy === 'save') { await call('sync-set', { enabled: $('#syOn').checked, name: $('#syName').value }); return refresh(); }
    if (d.sy === 'newkey') { if (!confirm('Other PCs will need the new code. Continue?')) return; await call('sync-set', { newKey: true }); return refresh(); }
    if (d.sy === 'add') { const r = await call('sync-add', { name: $('#syPName').value, host: $('#syHost').value, key: $('#syKey').value }); if (r && r.ok) refresh(); return; }
    if (d.sy === 'test') return call('sync-test', { id: d.id });
    if (d.sy === 'remove') { await call('sync-remove', { id: d.id }); return refresh(); }
  });
  document.addEventListener('change', async ev => {
    const t = ev.target; if (S.active !== 'settings') return;
    if (t.dataset.pref) return call('prefs-set', { [t.dataset.pref]: t.checked });
    if (t.id === 'bkDays') return call('backup-auto-set', { everyDays: Number(t.value) });
    const pr = t.closest('.prw');
    if (pr && t.dataset.f) { const v = t.dataset.f === 'copies' ? Math.max(1, Math.min(99, Number(t.value) || 1)) : t.value; return call('print-set', { id: pr.dataset.pt, conf: { [t.dataset.f]: v } }); }
    const nr = t.closest('.nrow');
    if (nr && t.dataset.n) {
      const m = {}, nm = nr.querySelector('[data-n=name]').value.trim(), col = nr.querySelector('[data-n=color]').value, ic = nr.querySelector('[data-n=icon]').value, vis = nr.querySelector('[data-n=vis]').checked;
      const base = S.allTools.find(x => x.id === nr.dataset.nid) || {};
      if (nm && nm !== base.baseName) m.name = nm; if (col.toLowerCase() !== String(base.baseColor).toLowerCase()) m.color = col; if (ic !== base.baseIcon) m.icon = ic; if (!vis) m.hidden = true;
      await call('nav-set', { meta: { [nr.dataset.nid]: m } }); return refresh();
    }
    const st = t.closest('.step');
    if (st && t.dataset.k === 't') { const steps = readSteps(); const i = [...document.querySelectorAll('#qSteps .step')].indexOf(st); steps[i] = { t: t.value }; qEdit.name = $('#qName').value; qEdit.steps = steps; return refresh(); }
  });
})();
