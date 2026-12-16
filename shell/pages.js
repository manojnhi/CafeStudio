/* Jobs, Customer Files and Reports pages + routing. Uses globals of index.html: S, $, esc, svg, toast, shop. Settings live in settings.js */
(function () {
  const ORIGIN = 'http://127.0.0.1:8765';
  const rupee = n => '₹' + Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 });
  const ago = t => { const m = Math.round((Date.now() - t) / 60000); if (m < 1) return 'just now'; if (m < 60) return m + ' min ago'; const h = Math.round(m / 60); if (h < 24) return h + ' h ago'; const d = Math.round(h / 24); return d + (d === 1 ? ' day ago' : ' days ago'); };
  const kb = b => b > 1048576 ? (b / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(b / 1024)) + ' KB';
  const call = async (n, a) => { const r = await shop.call(n, a); if (r && r.msg) toast(r); return r; };
  const opt = (v, label, cur) => `<option value="${esc(v)}"${String(cur) === String(v) ? ' selected' : ''}>${esc(label)}</option>`;
  const locked = () => !!(S && S.extra && S.extra.staff.locked);
  const TITLES = { jobs: 'Jobs & Udhaar', inbox: 'Customer Files', reports: 'Reports', settings: 'Settings' };
  window.pageTitle = id => TITLES[id] || '';
  const PG = window.PG = { rupee, ago, kb, call, opt, locked, ORIGIN };

  // ---------------------------------------------------------------- modal
  PG.modal = function (html, onMount, cls) {
    const ov = document.createElement('div'); ov.className = 'mod';
    ov.innerHTML = `<div class="mbox ${cls || ''}" role="dialog">${html}</div>`;
    document.body.appendChild(ov);
    const close = () => { ov.remove(); document.removeEventListener('keydown', onKey); };
    const onKey = e => { if (e.key === 'Escape') close(); };
    document.addEventListener('keydown', onKey);
    ov.addEventListener('mousedown', e => { if (e.target === ov) close(); });
    ov.querySelectorAll('[data-close]').forEach(b => b.addEventListener('click', close));
    if (onMount) onMount(ov, close);
    const f = ov.querySelector('[autofocus],input,select,textarea'); if (f) f.focus();
    return { el: ov, close };
  };

  // ================================================================ JOBS
  let jobsState = { filter: 'open', q: '' }, jobsData = null;
  const STAT_LBL = { pending: 'In progress', ready: 'Ready', delivered: 'Delivered' };
  async function renderJobs(keepInputs) {
    const d = jobsData = await shop.call('jobs-list', jobsState); if (!d || !d.jobs) return;
    window.setRateNames && window.setRateNames(d.rates);
    const st = d.stats, lock = locked();
    const html = `
      <div class="ph1"><div><h1>Jobs &amp; Udhaar</h1><p class="lead">Write down every customer's work, take advance, give tokens and see who still owes you money.</p></div>
        <div class="row"><button class="btn pri" data-j="new">+ New job</button></div></div>
      <div class="stats">
        <div class="stat"><span>Open jobs</span><b>${st.open}</b><em>${st.ready} ready for pickup</em></div>
        <div class="stat"><span>Outstanding (udhaar)</span><b>${rupee(st.dueTotal)}</b><em>${st.dueCustomers.length} customer${st.dueCustomers.length === 1 ? '' : 's'}</em></div>
        <div class="stat"><span>Collected today</span><b>${rupee(st.collectedToday)}</b><em>${st.created} new · ${st.delivered} delivered</em></div>
      </div>
      <div class="bar3"><div class="seg" id="jfilter">${[['open', 'Open'], ['due', 'Payment pending'], ['delivered', 'Delivered'], ['all', 'All']].map(([k, l]) => `<button data-jf="${k}" class="${jobsState.filter === k ? 'on' : ''}">${l}</button>`).join('')}</div>
        <input id="jsearch" type="text" placeholder="Search name, phone, token or work…" value="${esc(jobsState.q)}"></div>
      ${st.dueCustomers.length && jobsState.filter !== 'delivered' ? `<div class="duebar"><b>Owes you:</b>${st.dueCustomers.slice(0, 6).map(c => `<button class="chip" data-jq="${esc(c.phone || c.name)}">${esc(c.name)} · ${rupee(c.due)}</button>`).join('')}</div>` : ''}
      <div class="jobs">${d.jobs.length ? d.jobs.map(j => jobCard(j, lock)).join('') : '<div class="empty2">No jobs here. Press <b>New job</b> to write down the first one.</div>'}</div>
      ${d.total > d.jobs.length ? `<p class="mut">Showing ${d.jobs.length} of ${d.total}. Use the search box to find older jobs.</p>` : ''}`;
    const root = $('#page-jobs');
    if (keepInputs && $('#jsearch')) {   // refresh only the list so typing in the search box is not interrupted
      const tmp = document.createElement('div'); tmp.innerHTML = html;
      for (const sel of ['.stats', '#jfilter', '.duebar', '.jobs']) { const a = root.querySelector(sel), b = tmp.querySelector(sel); if (a && b) a.replaceWith(b); else if (!a && b && sel === '.duebar') root.querySelector('.bar3').after(b); else if (a && !b) a.remove(); }
    } else root.innerHTML = html;
  }
  function jobCard(j, lock) {
    const items = (j.items || []).map(i => (i.qty !== 1 ? i.qty + '× ' : '') + (i.name || 'Work')).join(', ');
    return `<div class="job ${j.status}" data-jid="${j.id}">
      <div class="jno"><b>#${j.no}</b><span class="pill ${j.status}">${STAT_LBL[j.status]}</span></div>
      <div class="jmain"><b>${esc(j.customer || 'Customer')}</b>${j.phone ? `<span class="mut"> · ${esc(j.phone)}</span>` : ''}<div class="jwork">${esc(items || j.note || '—')}</div>
        ${j.note && items ? `<div class="mut">${esc(j.note)}</div>` : ''}<div class="mut">${ago(j.created)}${j.due ? ` · Ready by ${esc(j.due)}` : ''}</div></div>
      <div class="jmoney"><b>${rupee(j.amount)}</b>${j.balance > 0 ? `<span class="due">Due ${rupee(j.balance)}</span>` : '<span class="paidok">Paid ✓</span>'}${j.paid > 0 && j.balance > 0 ? `<span class="mut">Paid ${rupee(j.paid)}</span>` : ''}</div>
      <div class="jact">
        ${j.balance > 0 ? '<button class="btn sm pri" data-ja="pay">Receive payment</button>' : ''}
        ${j.status === 'pending' ? '<button class="btn sm" data-ja="ready">Mark ready</button>' : ''}${j.status !== 'delivered' ? '<button class="btn sm" data-ja="delivered">Delivered</button>' : '<button class="btn sm" data-ja="pending">Reopen</button>'}
        <button class="btn sm" data-ja="receipt">Print receipt</button>
        ${j.phone ? `<select class="sm" data-jwa><option value="">WhatsApp…</option><option value="ready">Work is ready</option>${j.balance > 0 ? '<option value="due">Payment reminder</option>' : ''}<option value="thanks">Thank you</option></select>` : ''}
        <button class="btn sm" data-ja="edit">Edit</button>${lock ? '' : '<button class="btn sm danger" data-ja="del">Delete</button>'}
      </div></div>`;
  }
  const itemRow = r => `<div class="itrow"><input data-n list="rateNames" placeholder="Work / item" value="${esc(r.name)}" maxlength="60"><input data-q type="number" min="0" step="1" value="${r.qty}" title="Quantity"><input data-p type="number" min="0" step="0.5" placeholder="Price ₹" value="${r.price}"><button class="ib2" data-rm title="Remove">${svg('trash')}</button></div>`;
  function jobForm(j) {
    const rates = (jobsData && jobsData.rates) || [];
    const rows = (j && j.items && j.items.length ? j.items : [{ name: '', qty: 1, price: '' }]);
    PG.modal(`<h3>${j ? 'Edit job #' + j.no : 'New job'}</h3>
      <div class="grid2"><label>Customer name<input id="fCust" value="${esc(j ? j.customer : '')}" maxlength="60" autofocus></label><label>Phone<input id="fPhone" inputmode="tel" value="${esc(j ? j.phone : '')}" maxlength="16"></label></div>
      <div class="itrows" id="fItems">${rows.map(itemRow).join('')}</div>
      <div class="row" style="margin:6px 0 10px"><button class="btn sm" id="fAdd">+ Add item</button>${rates.length ? `<select id="fRate" class="sm"><option value="">Add from rate card…</option>${rates.map(r => `<option value="${r.id}">${esc(r.name)} — ${rupee(r.price)}</option>`).join('')}</select>` : ''}</div>
      <div class="grid2"><label>Note (optional)<input id="fNote" value="${esc(j ? j.note : '')}" maxlength="200"></label><label>Ready by<input id="fDue" type="date" value="${esc(j ? j.due : '')}"></label></div>
      <div class="ftot"><span>Total</span><b id="fTotal">₹0</b>${j ? '' : '<label class="adv">Advance received ₹<input id="fPaid" type="number" min="0" step="1" value=""></label>'}</div>
      ${j ? '' : '<label class="chk big"><input type="checkbox" id="fPrint" checked> Print the token receipt after saving</label>'}
      <div class="row" style="margin-top:14px"><button class="btn pri" id="fSave">Save job</button><button class="btn" data-close>Cancel</button></div>`, (ov, close) => {
      const recalc = () => { let t = 0; ov.querySelectorAll('.itrow').forEach(r => { t += (Number(r.querySelector('[data-q]').value) || 0) * (Number(r.querySelector('[data-p]').value) || 0); }); ov.querySelector('#fTotal').textContent = rupee(t); };
      ov.addEventListener('input', e => {
        if (e.target.matches('[data-n]')) { const r = rates.find(x => x.name.toLowerCase() === e.target.value.trim().toLowerCase()); const row = e.target.closest('.itrow'); if (r && !row.querySelector('[data-p]').value) row.querySelector('[data-p]').value = r.price; }
        recalc();
      });
      recalc();
      ov.querySelector('#fAdd').onclick = () => { const c = ov.querySelector('#fItems'); c.insertAdjacentHTML('beforeend', itemRow({ name: '', qty: 1, price: '' })); c.lastElementChild.querySelector('input').focus(); };
      const rs = ov.querySelector('#fRate');
      if (rs) rs.onchange = () => { const r = rates.find(x => x.id === rs.value); if (!r) return; const empty = [...ov.querySelectorAll('.itrow')].find(x => !x.querySelector('[data-n]').value && !x.querySelector('[data-p]').value); if (empty) empty.remove(); ov.querySelector('#fItems').insertAdjacentHTML('beforeend', itemRow({ name: r.name, qty: 1, price: r.price })); rs.value = ''; recalc(); };
      ov.addEventListener('click', e => { const b = e.target.closest('[data-rm]'); if (b && ov.querySelectorAll('.itrow').length > 1) { b.closest('.itrow').remove(); recalc(); } });
      ov.querySelector('#fSave').onclick = async () => {
        const items = [...ov.querySelectorAll('.itrow')].map(r => ({ name: r.querySelector('[data-n]').value, qty: r.querySelector('[data-q]').value, price: r.querySelector('[data-p]').value }));
        const paid = ov.querySelector('#fPaid');
        const r = await shop.call('job-save', { id: j && j.id, customer: ov.querySelector('#fCust').value, phone: ov.querySelector('#fPhone').value, note: ov.querySelector('#fNote').value, due: ov.querySelector('#fDue').value, items, paid: paid && paid.value });
        toast(r); if (!r || !r.ok) return; close(); renderJobs();
        const pr = ov.querySelector('#fPrint'); if (!j && pr && pr.checked) call('job-receipt', { id: r.job.id });
      };
    }, 'wide');
  }
  function payForm(j) {
    PG.modal(`<h3>Receive payment — #${j.no} ${esc(j.customer || '')}</h3><p class="mut">Total ${rupee(j.amount)} · Paid ${rupee(j.paid)} · <b>Due ${rupee(j.balance)}</b></p>
      <label>Amount received ₹<input id="pAmt" type="number" min="1" step="1" value="${j.balance}" autofocus></label>
      <div class="row" style="margin-top:14px"><button class="btn pri" id="pOk">Save payment</button><button class="btn" data-close>Cancel</button></div>`, (ov, close) => {
      const go = async () => { const r = await call('job-pay', { id: j.id, amount: ov.querySelector('#pAmt').value }); if (r && r.ok) { close(); renderJobs(); } };
      ov.querySelector('#pOk').onclick = go; ov.querySelector('#pAmt').onkeydown = e => { if (e.key === 'Enter') go(); };
      ov.querySelector('#pAmt').select();
    });
  }

  // ================================================================ CUSTOMER FILES
  let inboxState = { q: '', sel: new Set(), pc: '' };
  async function renderInbox() {
    const peers = (await shop.call('sync-get')) || { peers: [] };
    const remote = inboxState.pc && peers.peers.some(p => p.id === inboxState.pc) ? inboxState.pc : '';
    inboxState.pc = remote;
    let d, remoteErr = '';
    if (remote) { const r = await shop.call('sync-files', { id: remote }); d = { files: r && r.ok ? r.files : [], dir: '', keepDays: 7, auto: true }; if (!r || !r.ok) remoteErr = (r && r.msg) || 'Not reachable'; }
    else d = await shop.call('inbox-list');
    if (!d) return;
    const lock = locked(), tools = S.tools, q = inboxState.q.trim().toLowerCase();
    const files = d.files.filter(f => !q || f.name.toLowerCase().includes(q));
    const furl = f => remote ? `${ORIGIN}/api/peer/file?id=${remote}&n=${encodeURIComponent(f.name)}` : `${ORIGIN}/api/inbox/file?n=${encodeURIComponent(f.name)}`;
    $('#page-inbox').innerHTML = `
      <div class="ph1"><div><h1>Customer Files</h1><p class="lead">Photos and PDFs from WhatsApp Web, UIDAI and your scanner are saved here. Send a file to a tool in one click, or join pages into one PDF.</p></div>
        <div class="row">${remote ? '' : '<button class="btn" data-pg="scan-doc">Scan document (PDF)</button><button class="btn" data-pg="inbox-folder">Open folder</button>'}</div></div>
      <div class="bar3"><input id="isearch" type="text" placeholder="Search files by name…" value="${esc(inboxState.q)}">
        ${peers.peers.length ? `<select id="ipc"><option value="">This PC</option>${peers.peers.map(p => opt(p.id, 'Files on ' + p.name, remote)).join('')}</select>` : ''}
        ${!remote ? `<button class="btn" data-pg="make-pdf" id="mkpdf" ${inboxState.sel.size ? '' : 'disabled'}>Make PDF from selected${inboxState.sel.size ? ' (' + inboxState.sel.size + ')' : ''}</button>` : ''}</div>
      ${!remote ? `<div class="bar2">
        <label class="chk"><input type="checkbox" id="inAuto" ${d.auto ? 'checked' : ''} ${lock ? 'disabled' : ''}> Save downloads from WhatsApp Web and UIDAI here automatically</label>
        <label class="chk">Delete files after <select id="inKeep" ${lock ? 'disabled' : ''}>${[[0, 'Never'], [1, '1 day'], [3, '3 days'], [7, '7 days'], [14, '14 days'], [30, '30 days']].map(x => opt(x[0], x[1], d.keepDays)).join('')}</select></label></div>` : ''}
      ${remoteErr ? `<div class="banner bad"><span>${esc(remoteErr)}</span></div>` : ''}
      <div class="files">${files.length ? files.map(f => `
        <div class="file${inboxState.sel.has(f.name) ? ' picked' : ''}"><div class="thumb">${f.pdf ? '<div class="pdfi">PDF</div>' : `<img loading="lazy" src="${furl(f)}" alt="">`}
            ${remote ? '' : `<label class="pick"><input type="checkbox" data-pick="${esc(f.name)}" ${inboxState.sel.has(f.name) ? 'checked' : ''} ${f.pdf ? 'disabled' : ''}></label>`}</div>
          <div class="fm"><b title="${esc(f.name)}">${esc(f.name)}</b><span>${kb(f.size)} · ${ago(f.mtime)}</span></div>
          <div class="fa">${remote ? `<button class="btn sm" data-pull="${esc(f.name)}" style="flex:1">Copy to this PC</button>`
            : `<select data-send="${esc(f.name)}"><option value="">Send to…</option>${tools.map(t => `<option value="t:${t.id}">${esc(t.name)}</option>`).join('')}${peers.peers.map(p => `<option value="p:${p.id}">PC: ${esc(p.name)}</option>`).join('')}</select>
            <button class="ib2" data-ren="${esc(f.name)}" title="Rename" ${lock ? 'disabled' : ''}>${svg('edit')}</button><button class="ib2" data-del="${esc(f.name)}" title="Delete" ${lock ? 'disabled' : ''}>${svg('trash')}</button>`}</div></div>`).join('')
        : `<div class="empty2" style="grid-column:1/-1">${q ? 'No files match your search.' : 'No customer files yet. Files saved from WhatsApp Web, UIDAI or the scanner appear here. You can also drop images and PDFs on this page.'}</div>`}</div>`;
    if (inboxState.focusSearch) { const i = $('#isearch'); if (i) { i.focus(); i.setSelectionRange(i.value.length, i.value.length); } inboxState.focusSearch = false; }
  }
  function scanDoc() {
    PG.modal(`<h3>Scan a document</h3><p class="mut">Put a page on the scanner and press <b>Scan a page</b>. Repeat for every page, then press <b>Finish</b> to save one PDF in Customer Files.</p>
      <div class="scanbig"><b id="sdCount">0</b><span>pages scanned</span></div>
      <label>File name (optional)<input id="sdName" placeholder="e.g. Ramesh land papers"></label>
      <div class="row" style="margin-top:14px"><button class="btn pri" id="sdScan">Scan a page</button><button class="btn" id="sdDone" disabled>Finish and save PDF</button><button class="btn" id="sdCancel">Cancel</button></div>
      <p class="mut" id="sdMsg"></p>`, (ov, close) => {
      const msg = t => { ov.querySelector('#sdMsg').textContent = t || ''; };
      ov.querySelector('#sdScan').onclick = async e => { const b = e.target; b.disabled = true; msg('Scanning… please wait'); const r = await shop.call('scandoc-page'); b.disabled = false; if (r && r.ok) { ov.querySelector('#sdCount').textContent = r.count; ov.querySelector('#sdDone').disabled = false; msg(r.msg); } else msg((r && r.msg) || 'Scan failed'); };
      ov.querySelector('#sdDone').onclick = async () => { const r = await call('scandoc-finish', { name: ov.querySelector('#sdName').value }); if (r && r.ok) { close(); renderInbox(); } };
      ov.querySelector('#sdCancel').onclick = async () => { await shop.call('scandoc-cancel'); close(); };
    });
  }

  // ================================================================ REPORTS
  async function renderReports() {
    const r = await shop.call('stats-get'); if (!r) return;
    const lock = locked(), peers = await shop.call('sync-reports');
    const okPeers = (peers || []).filter(p => p.ok);
    const max = Math.max(1, ...r.series.map(s => s.amount > 0 ? s.amount : s.prints));
    const useAmt = r.series.some(s => s.amount > 0), bw = 600 / r.series.length;
    const bars = r.series.map((s, i) => { const v = useAmt ? s.amount : s.prints, h = Math.round(v / max * 110); return `<rect x="${(i * bw + 3).toFixed(1)}" y="${120 - h}" width="${(bw - 6).toFixed(1)}" height="${Math.max(h, v ? 2 : 0)}" rx="3" class="bar${s.date === r.today ? ' today' : ''}"><title>${s.date}: ${rupee(s.amount)} · ${s.prints} prints · ${s.scans} scans</title></rect>`; }).join('');
    const allToday = r.todayAmount + okPeers.reduce((a, p) => a + (p.report.todayAmount || 0), 0), allMonth = r.monthAmount + okPeers.reduce((a, p) => a + (p.report.monthAmount || 0), 0);
    const sum = (rows, k) => rows.reduce((a, x) => a + (x[k] || 0), 0);
    $('#page-reports').innerHTML = `
      <div class="ph1"><div><h1>Reports</h1><p class="lead">Print jobs, scans, background removals, files received and the money collected on jobs. Set a price per print copy to see print earnings.</p></div>
        <div class="row"><button class="btn" data-pg="csv">Export CSV</button></div></div>
      <div class="stats">
        <div class="stat"><span>Today's earnings</span><b>${rupee(r.todayAmount)}</b><em>${r.jobsCollected ? rupee(r.jobsCollected) + ' from jobs' : 'prints, sales and jobs'}</em></div>
        <div class="stat"><span>Prints today</span><b>${sum(r.rows, 'prints')}</b></div>
        <div class="stat"><span>Scans today</span><b>${sum(r.rows, 'scans')}</b></div>
        <div class="stat"><span>This month</span><b>${rupee(r.monthAmount)}</b><em>${r.monthPrints} prints · ${r.monthScans} scans</em></div>
      </div>
      ${peers && peers.length ? `<h2>All shop PCs</h2><div class="panelc tbl"><table><thead><tr><th>PC</th><th>Today</th><th>Prints</th><th>Scans</th><th>This month</th></tr></thead><tbody>
        <tr><td><b>This PC</b></td><td>${rupee(r.todayAmount)}</td><td>${sum(r.rows, 'prints')}</td><td>${sum(r.rows, 'scans')}</td><td>${rupee(r.monthAmount)}</td></tr>
        ${peers.map(p => p.ok ? `<tr><td>${esc(p.name)}</td><td>${rupee(p.report.todayAmount)}</td><td>${sum(p.report.rows, 'prints')}</td><td>${sum(p.report.rows, 'scans')}</td><td>${rupee(p.report.monthAmount)}</td></tr>` : `<tr><td>${esc(p.name)}</td><td colspan="4" class="mut">${esc(p.error)}</td></tr>`).join('')}
        <tr class="sumrow"><td>All PCs</td><td>${rupee(allToday)}</td><td colspan="2"></td><td>${rupee(allMonth)}</td></tr></tbody></table></div>` : ''}
      <h2>Last 30 days</h2>
      <div class="panelc"><svg viewBox="0 0 600 140" width="100%" height="150" preserveAspectRatio="none" role="img" aria-label="Last 30 days">${bars}<line x1="0" y1="120.5" x2="600" y2="120.5" class="axis"/></svg>
        <div class="axl"><span>${r.series[0].date}</span><span>${useAmt ? 'Earnings per day' : 'Prints per day'}</span><span>${r.today}</span></div></div>
      <h2>Today by tool</h2>
      <div class="panelc tbl"><table><thead><tr><th>Tool</th><th>Print copies</th><th>Scans</th><th>BG removals</th><th>Files received</th><th>Earned</th></tr></thead><tbody>
        ${r.rows.length ? r.rows.map(x => `<tr><td>${esc(x.name)}</td><td>${x.prints}</td><td>${x.scans}</td><td>${x.bg}</td><td>${x.received}</td><td>${rupee(x.earned)}</td></tr>`).join('') : '<tr><td colspan="6" class="mut">Nothing yet today.</td></tr>'}</tbody></table></div>
      <div class="two">
        <div><h2>Add a sale</h2><div class="panelc"><div class="frm"><input id="saleNote" placeholder="What was it? (e.g. Lamination)" maxlength="80"><input id="saleAmt" type="number" min="0" step="1" placeholder="Amount ₹"><button class="btn pri" data-pg="sale-add">Add</button></div>
          ${r.sales.length ? '<ul class="sales">' + r.sales.map(s => `<li><span>${esc(s.note)}</span><b>${rupee(s.amount)}</b><button class="ib2" data-sale-del="${s.id}" title="Remove" ${lock ? 'disabled' : ''}>${svg('trash')}</button></li>`).join('') + '</ul>' : '<p class="mut" style="margin:10px 0 0">No manual sales today.</p>'}</div></div>
        <div><h2>Price per print copy</h2><div class="panelc">${r.tools.map(t => `<div class="prow"><span>${esc(t.name)}</span><input type="number" min="0" step="1" value="${t.price || ''}" placeholder="0" data-price="${t.id}" ${lock ? 'disabled' : ''}><em>₹</em></div>`).join('')}</div></div>
      </div>`;
  }

  // ================================================================ routing
  const RENDER = { jobs: () => renderJobs(), inbox: () => renderInbox(), reports: () => renderReports(), settings: () => window.renderSettings && window.renderSettings() };
  let lastActive = '';
  window.pagesRender = function (force) {
    const act = S.active;
    for (const p of ['jobs', 'inbox', 'reports', 'settings']) $('#page-' + p).hidden = act !== p;
    if (!RENDER[act]) { lastActive = act; return; }
    if (act !== lastActive || force) RENDER[act]();
    else if (act === 'settings' && window.liveSettings) window.liveSettings();
    lastActive = act;
  };
  window.pagesRefresh = (kind, keep) => { if (S && S.active === kind) { if (kind === 'jobs' && keep) renderJobs(true); else pagesRender(true); } };
  window.openNewJob = () => jobForm(null);

  // ================================================================ events
  document.addEventListener('click', async e => {
    const b = e.target.closest('button'); if (!b || b.disabled) return;
    const d = b.dataset;
    if (d.j === 'new') return jobForm(null);
    if (d.jf) { jobsState.filter = d.jf; return renderJobs(); }
    if (d.jq !== undefined) { jobsState.q = d.jq; jobsState.filter = 'due'; return renderJobs(); }
    if (d.ja) {
      const id = b.closest('.job').dataset.jid, j = jobsData.jobs.find(x => x.id === id); if (!j) return;
      if (d.ja === 'pay') return payForm(j);
      if (d.ja === 'edit') return jobForm(j);
      if (d.ja === 'receipt') return call('job-receipt', { id });
      if (d.ja === 'del') { if (!confirm('Delete job #' + j.no + '? This cannot be undone.')) return; await call('job-delete', { id }); return renderJobs(); }
      await call('job-status', { id, status: d.ja }); return renderJobs();
    }
    if (d.pg === 'inbox-folder') return shop.call('inbox-open-folder');
    if (d.pg === 'scan-doc') return scanDoc();
    if (d.pg === 'make-pdf') { const r = await call('inbox-make-pdf', { names: [...inboxState.sel] }); if (r && r.ok) { inboxState.sel.clear(); renderInbox(); } return; }
    if (d.pg === 'csv') return call('stats-csv');
    if (d.pg === 'sale-add') { const r = await call('sale-add', { note: $('#saleNote').value, amount: $('#saleAmt').value }); if (r && r.ok) pagesRefresh('reports'); return; }
    if (d.saleDel) { await call('sale-del', { id: d.saleDel }); return pagesRefresh('reports'); }
    if (d.del) { await call('inbox-delete', { name: d.del }); inboxState.sel.delete(d.del); return pagesRefresh('inbox'); }
    if (d.ren) {
      PG.modal(`<h3>Rename file</h3><label>New name<input id="rnTo" value="${esc(d.ren)}" autofocus></label><div class="row" style="margin-top:14px"><button class="btn pri" id="rnOk">Rename</button><button class="btn" data-close>Cancel</button></div>`, (ov, close) => {
        const go = async () => { const r = await call('inbox-rename', { name: d.ren, to: ov.querySelector('#rnTo').value }); if (r && r.ok) { close(); pagesRefresh('inbox'); } };
        ov.querySelector('#rnOk').onclick = go; const i = ov.querySelector('#rnTo'); i.onkeydown = ev => { if (ev.key === 'Enter') go(); }; i.setSelectionRange(0, Math.max(0, d.ren.lastIndexOf('.')));
      }); return;
    }
    if (d.pull) { await call('sync-pull', { id: inboxState.pc, name: d.pull }); return; }
  });
  document.addEventListener('change', async e => {
    const t = e.target;
    if (t.dataset.jwa !== undefined) { const id = t.closest('.job').dataset.jid, v = t.value; t.value = ''; if (v) call('job-whatsapp', { id, tpl: v }); return; }
    if (t.dataset.send !== undefined) { const v = t.value; if (!v) return; t.value = ''; if (v.startsWith('t:')) return call('inbox-send', { name: t.dataset.send, tool: v.slice(2) }); return call('sync-send', { id: v.slice(2), name: t.dataset.send }); }
    if (t.dataset.pick !== undefined) { t.checked ? inboxState.sel.add(t.dataset.pick) : inboxState.sel.delete(t.dataset.pick); t.closest('.file').classList.toggle('picked', t.checked); const m = $('#mkpdf'); if (m) { m.disabled = !inboxState.sel.size; m.textContent = 'Make PDF from selected' + (inboxState.sel.size ? ' (' + inboxState.sel.size + ')' : ''); } return; }
    if (t.id === 'ipc') { inboxState.pc = t.value; inboxState.sel.clear(); return renderInbox(); }
    if (t.id === 'inKeep') return call('inbox-set', { keepDays: Number(t.value) });
    if (t.id === 'inAuto') return call('inbox-set', { auto: t.checked });
    if (t.dataset.price) return call('price-set', { id: t.dataset.price, price: t.value });
  });
  let jsT = 0;
  document.addEventListener('input', e => {
    const t = e.target;
    if (t.id === 'jsearch') { clearTimeout(jsT); jsT = setTimeout(() => { jobsState.q = t.value; renderJobs(true); }, 180); }
    if (t.id === 'isearch') { clearTimeout(jsT); jsT = setTimeout(() => { inboxState.q = t.value; inboxState.focusSearch = true; renderInbox(); }, 200); }
  });

  // PIN prompt (unlock staff mode / remove the PIN)
  window.askPin = function (title) {
    return new Promise(res => {
      const m = $('#pinbox'); $('#pinTitle').textContent = title || 'Enter the admin PIN'; const inp = $('#pinInp'); inp.value = ''; m.hidden = false; inp.focus();
      const done = v => { m.hidden = true; $('#pinOk').onclick = $('#pinNo').onclick = inp.onkeydown = null; res(v); };
      $('#pinOk').onclick = () => done(inp.value); $('#pinNo').onclick = () => done(null);
      inp.onkeydown = ev => { if (ev.key === 'Enter') done(inp.value); if (ev.key === 'Escape') done(null); };
    });
  };
  window.unlockFlow = async function () {
    const pin = await askPin('Enter the admin PIN to unlock'); if (pin === null) return;
    const r = await shop.call('staff-unlock', { pin }); toast(r);
  };
  // rate-card names for the item boxes
  const dl = document.createElement('datalist'); dl.id = 'rateNames'; document.body.appendChild(dl);
  window.setRateNames = rates => { dl.innerHTML = (rates || []).map(r => `<option value="${esc(r.name)}"></option>`).join(''); };
  shop.call('rates-get').then(r => r && window.setRateNames(r.rates));
})();
