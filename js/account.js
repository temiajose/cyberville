(() => {
  'use strict';
  const API = '/api/account';
  const $ = (id) => document.getElementById(id);
  let data = null;          // computed state from the server
  let tab = 'overview';
  const ui = { jobQ: '', jobStatus: 'active', renewFilter: 'all' };

  // ---------- helpers ----------
  const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const usd = (n) => '$' + Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const fdate = (iso) => {
    if (!iso) return '–';
    const d = new Date(iso + 'T00:00:00Z');
    return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
  };
  const monthLabel = (m) => new Date(m + '-01T00:00:00Z').toLocaleDateString('en-GB', { month: 'short', year: '2-digit', timeZone: 'UTC' });
  const digits = (s) => String(s || '').replace(/[^\d]/g, '');

  async function api(action, { method = 'GET', body } = {}) {
    const init = { method, credentials: 'same-origin', headers: {} };
    if (body !== undefined) { init.headers['Content-Type'] = 'application/json'; init.body = JSON.stringify(body); }
    const res = await fetch(`${API}?action=${encodeURIComponent(action)}`, init);
    const json = await res.json().catch(() => ({}));
    if (res.status === 401 && action !== 'login') { lock(); throw new Error('Session ended. Enter your PIN again.'); }
    if (!res.ok) throw new Error(json.error || 'Something went wrong');
    return json;
  }

  let noticeTimer;
  function notice(msg, isErr = false) {
    const n = $('notice');
    n.textContent = msg; n.className = 'notice' + (isErr ? ' err' : ''); n.hidden = false;
    clearTimeout(noticeTimer);
    noticeTimer = setTimeout(() => { n.hidden = true; }, isErr ? 7000 : 3500);
    if (isErr) n.scrollIntoView({ block: 'nearest' });
  }

  // ---------- session ----------
  function lock() {
    data = null;
    $('appView').hidden = true; $('loginView').hidden = false; $('logoutBtn').hidden = true; $('syncNote').hidden = true;
    $('pin').value = '';
  }

  async function boot() {
    try {
      const s = await api('session');
      if (!s.authenticated) return lock();
      await open();
    } catch { lock(); }
  }

  async function open() {
    $('loginView').hidden = true; $('appView').hidden = false; $('logoutBtn').hidden = false;
    await refresh();
  }

  async function refresh() {
    try { data = await api('state'); render(); }
    catch (e) { if ($('appView').hidden) return; $('panel').innerHTML = `<div class="card empty">${esc(e.message)}</div>`; }
  }

  $('loginForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = $('loginBtn'); btn.disabled = true; $('loginError').textContent = '';
    try { await api('login', { method: 'POST', body: { pin: $('pin').value } }); await open(); }
    catch (err) { $('loginError').textContent = err.message; $('pin').select(); }
    finally { btn.disabled = false; }
  });
  $('logoutBtn').addEventListener('click', async () => { try { await api('logout', { method: 'POST', body: {} }); } catch {} lock(); });
  $('tabs').addEventListener('click', (e) => {
    const b = e.target.closest('[data-tab]'); if (!b) return;
    tab = b.dataset.tab; render(); window.scrollTo({ top: 0 });
  });

  // ---------- render ----------
  function render() {
    if (!data) return;
    document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('is-active', t.dataset.tab === tab));
    const urgent = data.alerts.filter((a) => a.kind === 'renewal' && a.level !== 'info').length;
    $('renewBadge').hidden = !urgent; $('renewBadge').textContent = urgent;
    $('syncNote').hidden = false;
    $('syncNote').textContent = data.updatedAt ? 'Saved ' + new Date(data.updatedAt).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : 'No data yet';
    const views = { overview, jobs, renewals, spend, settings };
    $('panel').innerHTML = views[tab]();
    bindPanel();
  }

  const kpi = (label, value, sub = '', cls = '') => `<div class="kpi ${cls}"><span>${esc(label)}</span><strong>${esc(value)}</strong>${sub ? `<small>${esc(sub)}</small>` : ''}</div>`;
  const alertHtml = (a) => `<div class="alert ${esc(a.level)}"><i class="dot"></i><div><b>${esc(a.title)}</b><small>${esc(a.detail || '')}</small></div></div>`;

  function emptyBooks() {
    return `<div class="card empty"><b>The books are empty.</b><br>Add your first job, or import your existing data in Settings.<br><br><button class="btn btn-primary" data-act="new-job">Add a job</button></div>`;
  }

  function overview() {
    const t = data.totals;
    if (!data.jobs.length && !data.expenses.length) return emptyBooks();
    const alerts = data.alerts.length ? data.alerts.slice(0, 8).map(alertHtml).join('') : '<div class="empty">Nothing needs attention right now.</div>';
    return `
      <div class="kpis">
        ${kpi('Total invoiced', usd(t.invoiced), `${data.jobs.filter((j) => !j.archived).length} jobs`)}
        ${kpi('Cash collected', usd(t.collected), '', 'good')}
        ${kpi('Receivables', usd(t.receivables), 'Still owed to you', t.receivables > 0 ? 'bad' : '')}
        ${kpi('Realized profit', usd(t.realizedProfit), `Projected ${usd(t.projectedProfit)}`, 'good')}
        ${kpi('Project expenses', usd(t.projectExpenses))}
        ${kpi('Operating costs paid', usd(t.opDisbursed), `${usd(t.opPayables)} still payable`)}
        ${kpi('Net after operating', usd(t.netAfterOperating), 'Realized profit − operating costs paid', t.netAfterOperating >= 0 ? 'good' : 'bad')}
        ${kpi('Yearly renewals', usd(t.renewalsYearly), `${t.renewalsTracked} websites & apps`)}
      </div>
      <div class="kpis" style="margin-top:10px">
        ${kpi('In progress', t.activeProjects)}${kpi('Pending', t.pendingProjects)}${kpi('Delivered', t.completed)}${kpi('Open alerts', data.alerts.length)}
      </div>
      <div class="two" style="margin-top:12px">
        <div class="card"><h2>Needs attention</h2><div style="margin-top:10px">${alerts}</div>${data.alerts.length > 8 ? `<p class="muted" style="margin:10px 0 0;font-size:13px">+ ${data.alerts.length - 8} more in Renewals and Jobs</p>` : ''}</div>
        <div class="card"><h2>Revenue by service</h2><div class="bars" style="margin-top:12px">${categoryBars()}</div></div>
      </div>
      <div class="card chart" style="margin-top:12px"><h2>Invoiced vs collected by month</h2>${monthChart()}
        <div class="legend"><span><i style="background:#9ec5f4"></i>Invoiced</span><span><i style="background:var(--ok)"></i>Collected</span></div></div>`;
  }

  function categoryBars() {
    const max = Math.max(...data.byCategory.map((c) => c.invoiced), 1);
    if (!data.byCategory.length) return '<div class="empty">No jobs yet.</div>';
    return data.byCategory.map((c) => `<div class="bar-line"><span>${esc(c.service)}<br><small class="muted">${c.jobs} job${c.jobs === 1 ? '' : 's'}</small></span>
      <div class="bar-track"><div class="bar-fill" style="width:${(c.invoiced / max) * 100}%;opacity:.35"></div><div class="bar-fill paid" style="width:${(c.collected / max) * 100}%"></div></div>
      <strong class="num">${usd(c.invoiced)}</strong></div>`).join('');
  }

  function monthChart() {
    const m = data.byMonth; if (!m.length) return '<div class="empty">No dated jobs yet.</div>';
    const W = 640, H = 220, pl = 44, pb = 28, pt = 10, pr = 8;
    const max = Math.max(...m.map((x) => x.invoiced), 1);
    const step = (W - pl - pr) / m.length, bw = Math.min(34, step / 2.6);
    let out = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Invoiced and collected per month">`;
    for (let i = 0; i <= 4; i++) {
      const y = pt + (H - pt - pb) * (1 - i / 4);
      out += `<line x1="${pl}" x2="${W - pr}" y1="${y}" y2="${y}" stroke="#d5e5f5"/><text x="${pl - 6}" y="${y + 4}" font-size="11" text-anchor="end" fill="#4a5c73">$${Math.round((max * i) / 4)}</text>`;
    }
    m.forEach((x, i) => {
      const cx = pl + step * i + step / 2, h1 = ((H - pt - pb) * x.invoiced) / max, h2 = ((H - pt - pb) * x.collected) / max;
      out += `<rect x="${cx - bw - 1}" y="${H - pb - h1}" width="${bw}" height="${h1}" rx="4" fill="#9ec5f4"/><rect x="${cx + 1}" y="${H - pb - h2}" width="${bw}" height="${h2}" rx="4" fill="#087443"/>`;
      out += `<text x="${cx}" y="${H - 8}" font-size="11" text-anchor="middle" fill="#4a5c73">${esc(monthLabel(x.month))}</text>`;
    });
    return out + '</svg>';
  }

  // jobs
  const statusClass = { Delivered: 'ok', 'In Progress': '', Pending: 'warn' };
  const payClass = { Paid: 'ok', Partial: 'warn', Unpaid: 'danger' };

  function jobs() {
    const q = ui.jobQ.toLowerCase();
    let list = data.jobs.filter((j) => {
      if (ui.jobStatus === 'active' && j.archived) return false;
      if (ui.jobStatus === 'archived' && !j.archived) return false;
      if (['Pending', 'In Progress', 'Delivered'].includes(ui.jobStatus) && (j.status !== ui.jobStatus || j.archived)) return false;
      if (ui.jobStatus === 'owing' && (j.balance <= 0 || j.archived)) return false;
      return !q || `${j.id} ${j.customer} ${j.service} ${j.details} ${j.contact}`.toLowerCase().includes(q);
    }).sort((a, b) => b.id.localeCompare(a.id));
    const opt = (v, l) => `<option value="${v}" ${ui.jobStatus === v ? 'selected' : ''}>${l}</option>`;
    return `<div class="toolbar">
      <input id="jobQ" type="search" placeholder="Search customer, job ID, service…" value="${esc(ui.jobQ)}" aria-label="Search jobs">
      <select id="jobStatus" aria-label="Filter jobs">${opt('active', 'All active')}${opt('owing', 'Owing money')}${opt('In Progress', 'In progress')}${opt('Pending', 'Pending')}${opt('Delivered', 'Delivered')}${opt('archived', 'Archived')}</select>
      <button class="btn btn-primary" data-act="new-job">+ New job</button></div>
      <div class="rows wide">${list.length ? list.map(jobRow).join('') : '<div class="card empty">No jobs match.</div>'}</div>`;
  }

  function jobRow(j) {
    const wa = digits(j.contact);
    return `<article class="row ${j.archived ? 'archived' : ''}">
      <div class="row-top"><div><b>${esc(j.customer)}</b><small>${esc(j.id)} · ${esc(j.service)}${j.details && j.details !== j.service ? ' · ' + esc(j.details) : ''}</small></div>
        <div style="text-align:right"><span class="pill ${statusClass[j.status] || ''}">${esc(j.status)}</span></div></div>
      <div class="row-money"><div><span>Billed</span> <strong>${usd(j.billed)}</strong></div><div><span>Paid</span> <strong>${usd(j.paid)}</strong></div>
        <div><span>Balance</span> <strong>${usd(j.balance)}</strong></div><div><span class="pill ${payClass[j.paymentStatus]}">${esc(j.paymentStatus)}</span></div></div>
      <div class="row-money"><div><span>Profit</span> <strong>${usd(j.realizedProfit)}</strong> <span>of ${usd(j.projectedProfit)}</span></div><div><span>Ordered</span> <strong>${fdate(j.orderDate)}</strong></div><div><span>Target</span> <strong>${fdate(j.targetDate)}</strong></div></div>
      <div class="row-actions">
        ${j.balance > 0 && !j.archived ? `<button class="btn btn-primary btn-sm" data-act="pay-job" data-id="${esc(j.id)}">Record payment</button>` : ''}
        <button class="btn btn-line btn-sm" data-act="edit-job" data-id="${esc(j.id)}">Edit</button>
        ${wa ? `<a class="btn btn-line btn-sm" target="_blank" rel="noopener" href="https://wa.me/${wa}">WhatsApp</a>` : ''}
        <button class="btn btn-line btn-sm" data-act="archive-job" data-id="${esc(j.id)}" data-archived="${j.archived ? '0' : '1'}">${j.archived ? 'Restore' : 'Archive'}</button>
      </div></article>`;
  }

  // renewals
  const renewClass = { Overdue: 'danger', 'Contact now': 'warn', 'Coming up': '', Upcoming: 'ok' };

  function renewals() {
    const f = ui.renewFilter;
    const list = data.renewals.filter((r) => f === 'all' || (f === 'action' ? ['Overdue', 'Contact now'].includes(r.status) : r.status === f));
    const due = data.renewals.filter((r) => ['Overdue', 'Contact now'].includes(r.status));
    const opt = (v, l) => `<option value="${v}" ${f === v ? 'selected' : ''}>${l}</option>`;
    return `
      <div class="kpis">${kpi('Tracked', data.totals.renewalsTracked, 'Websites & apps')}${kpi('Yearly value', usd(data.totals.renewalsYearly))}${kpi('Act now', due.length, 'Overdue or contact window open', due.length ? 'bad' : '')}${kpi('Next due', data.renewals[0] ? fdate(data.renewals[0].dueDate) : '–', data.renewals[0]?.customer || '')}</div>
      ${due.length ? `<div class="card" style="margin-top:12px"><h2>Who to renew now</h2><div style="margin-top:10px">${due.map((r) => alertHtml({ level: r.status === 'Overdue' ? 'danger' : 'warn', title: `${r.customer} · ${usd(r.fee)}`, detail: `${r.status === 'Overdue' ? 'Overdue since' : 'Due'} ${fdate(r.dueDate)} · ${r.contact || 'no contact saved'}` })).join('')}</div></div>` : ''}
      <div class="section-head"><h2>All renewals</h2><select id="renewFilter" style="width:auto" aria-label="Filter renewals">${opt('all', 'All')}${opt('action', 'Act now')}${opt('Coming up', 'Coming up')}${opt('Upcoming', 'Upcoming')}</select></div>
      <p class="muted" style="margin:0 2px 10px;font-size:13px">A job counts as a renewal when its service or details mention web, website, app, application or platform. Renewal is one year after the order date; the "tell the business" window opens 30 days before it. The fee is the renewal fee set on the job, or the job's project expenses when none is set.</p>
      <div class="rows wide">${list.length ? list.map(renewRow).join('') : '<div class="card empty">No renewals in this view.</div>'}</div>`;
  }

  function renewRow(r) {
    const wa = digits(r.contact);
    const msg = encodeURIComponent(`Hello ${r.customer}, this is Cyberville Tech. Your yearly renewal of ${usd(r.fee)} for your ${r.details || r.service} is due on ${fdate(r.dueDate)}. Please let us know how you would like to pay. Thank you!`);
    return `<article class="row">
      <div class="row-top"><div><b>${esc(r.customer)}</b><small>${esc(r.jobId)} · ${esc(r.details || r.service)}</small></div><span class="pill ${renewClass[r.status]}">${esc(r.status)}</span></div>
      <div class="row-money"><div><span>Fee</span> <strong>${usd(r.fee)}</strong></div><div><span>Due</span> <strong>${fdate(r.dueDate)}</strong></div>
        <div><span>${r.daysLeft < 0 ? 'Overdue' : 'Days left'}</span> <strong>${Math.abs(r.daysLeft)}</strong></div><div><span>Tell from</span> <strong>${fdate(r.tellFrom)}</strong></div></div>
      <div class="row-money"><div><span>Contact</span> <strong>${esc(r.contact || '–')}</strong></div><div><span>Renewed</span> <strong>${r.renewedCount}×</strong></div></div>
      <div class="row-actions">
        <button class="btn btn-primary btn-sm" data-act="renew" data-id="${esc(r.jobId)}">Mark renewed</button>
        ${wa ? `<a class="btn btn-line btn-sm" target="_blank" rel="noopener" href="https://wa.me/${wa}?text=${msg}">Remind on WhatsApp</a>` : ''}
        ${r.renewedCount ? `<button class="btn btn-line btn-sm" data-act="renew-undo" data-id="${esc(r.jobId)}">Undo last</button>` : ''}
      </div></article>`;
  }

  // expenditures
  function spend() {
    const t = data.totals;
    const list = data.expenses.slice().sort((a, b) => b.date.localeCompare(a.date));
    return `<div class="kpis">${kpi('Total committed', usd(t.opCommitted))}${kpi('Disbursed', usd(t.opDisbursed))}${kpi('Outstanding payables', usd(t.opPayables), '', t.opPayables > 0 ? 'bad' : '')}${kpi('Project expenses', usd(t.projectExpenses), 'Inside jobs')}</div>
      <div class="section-head"><h2>Operating expenditures</h2><button class="btn btn-primary" data-act="new-exp">+ New expense</button></div>
      <div class="rows wide">${list.length ? list.map(expRow).join('') : '<div class="card empty">No expenses yet.</div>'}</div>`;
  }

  function expRow(e) {
    const cls = { Settled: 'ok', Partial: 'warn', Unpaid: 'danger' }[e.status];
    return `<article class="row ${e.archived ? 'archived' : ''}">
      <div class="row-top"><div><b>${esc(e.recipient)}</b><small>${esc(e.id)} · ${esc(e.category)} · ${fdate(e.date)}</small></div><span class="pill ${cls}">${esc(e.status)}</span></div>
      <div>${esc(e.particulars)}</div>
      <div class="row-money"><div><span>Total</span> <strong>${usd(e.total)}</strong></div><div><span>Paid</span> <strong>${usd(e.paid)}</strong></div><div><span>Balance</span> <strong>${usd(e.balance)}</strong></div></div>
      <div class="row-actions">${e.balance > 0 && !e.archived ? `<button class="btn btn-primary btn-sm" data-act="pay-exp" data-id="${esc(e.id)}">Record payment</button>` : ''}
        <button class="btn btn-line btn-sm" data-act="edit-exp" data-id="${esc(e.id)}">Edit</button>
        <button class="btn btn-line btn-sm" data-act="archive-exp" data-id="${esc(e.id)}" data-archived="${e.archived ? '0' : '1'}">${e.archived ? 'Restore' : 'Archive'}</button></div></article>`;
  }

  // settings
  function settings() {
    const audit = data.audit.length ? data.audit.map((a) => `<li>${esc(new Date(a.at).toLocaleString('en-GB'))} · ${esc(a.action)}</li>`).join('') : '<li>No changes yet.</li>';
    return `<div class="two">
      <div class="card"><h2>Back up &amp; move data</h2>
        <p class="muted">Everything lives here. Download a copy any time. Every change also keeps an automatic backup on the server.</p>
        <a class="btn btn-primary" href="${API}?action=export" download>Download backup (JSON)</a>
        <h3 style="margin:20px 0 4px;font-size:15px">Import</h3>
        <p class="muted" style="margin-top:0;font-size:13px">Load a Cyberville account file. If the books already have data you must confirm replacing it.</p>
        <input type="file" id="importFile" accept="application/json,.json">
        <label style="display:flex;gap:8px;align-items:center;font-weight:600"><input type="checkbox" id="importReplace" style="width:auto;min-height:0"> Replace existing data</label>
        <button class="btn btn-line" id="importBtn" style="margin-top:8px">Import file</button></div>
      <div class="card"><h2>Recent changes</h2><ul class="hist">${audit}</ul></div></div>`;
  }

  // ---------- panel events ----------
  function bindPanel() {
    const q = $('jobQ');
    if (q) q.addEventListener('input', () => { ui.jobQ = q.value; const pos = q.selectionStart; render(); const n = $('jobQ'); n.focus(); n.setSelectionRange(pos, pos); });
    const js = $('jobStatus'); if (js) js.addEventListener('change', () => { ui.jobStatus = js.value; render(); });
    const rf = $('renewFilter'); if (rf) rf.addEventListener('change', () => { ui.renewFilter = rf.value; render(); });
    const ib = $('importBtn'); if (ib) ib.addEventListener('click', importFile);
  }

  $('panel').addEventListener('click', (e) => {
    const b = e.target.closest('[data-act]'); if (!b) return;
    const id = b.dataset.id, act = b.dataset.act;
    const job = id && data.jobs.find((j) => j.id === id), exp = id && data.expenses.find((x) => x.id === id);
    const run = {
      'new-job': () => jobForm(), 'edit-job': () => jobForm(job), 'pay-job': () => payForm('job', job),
      'archive-job': () => confirmAct(`${b.dataset.archived === '1' ? 'Archive' : 'Restore'} ${job.customer}?`, () => doPost('job-archive', { id, archived: b.dataset.archived === '1' }, 'Done')),
      'new-exp': () => expForm(), 'edit-exp': () => expForm(exp), 'pay-exp': () => payForm('exp', exp),
      'archive-exp': () => confirmAct(`${b.dataset.archived === '1' ? 'Archive' : 'Restore'} this expense?`, () => doPost('expense-archive', { id, archived: b.dataset.archived === '1' }, 'Done')),
      'renew': () => renewForm(data.renewals.find((r) => r.jobId === id)),
      'renew-undo': () => confirmAct('Undo the last recorded renewal?', () => doPost('renewal-undo', { id }, 'Renewal undone')),
    }[act];
    if (run) run();
  });

  async function doPost(action, body, okMsg) {
    try { await api(action, { method: 'POST', body }); await refresh(); notice(okMsg); return true; }
    catch (err) { notice(err.message, true); return false; }
  }

  // ---------- dialogs ----------
  const dlg = $('dlg');
  function showDialog(html, onSubmit) {
    dlg.innerHTML = `<form method="dialog" id="dForm">${html}<p class="form-error" id="dErr" role="alert"></p>
      <div class="dlg-actions"><button type="button" class="btn btn-line" id="dCancel">Cancel</button><button type="submit" class="btn btn-primary" id="dOk">Save</button></div></form>`;
    $('dCancel').onclick = () => dlg.close();
    $('dForm').onsubmit = async (ev) => {
      ev.preventDefault();
      const ok = $('dOk'); ok.disabled = true; $('dErr').textContent = '';
      const fd = Object.fromEntries(new FormData($('dForm')).entries());
      try { await onSubmit(fd); dlg.close(); } catch (err) { $('dErr').textContent = err.message; } finally { ok.disabled = false; }
    };
    if (!dlg.open) dlg.showModal();
    const first = dlg.querySelector('input,select,textarea'); if (first) first.focus();
  }

  const field = (label, name, val = '', opts = {}) => {
    const { type = 'text', full = false, req = false, extra = '' } = opts;
    return `<div class="${full ? 'full' : ''}"><label for="f_${name}">${esc(label)}</label><input id="f_${name}" name="${name}" type="${type}" value="${esc(val)}" ${req ? 'required' : ''} ${extra}></div>`;
  };

  function jobForm(j) {
    const t = j || {};
    const services = ['POS', 'Web Development', 'Web & POS Development', 'CCTV', 'IT Infrastructure', 'Mobile App', 'Accounting / ERP', 'Cybersecurity', 'Other'];
    const svc = services.includes(t.service) || !t.service ? services : [t.service, ...services];
    showDialog(`<h2>${j ? 'Edit job' : 'New job'}</h2><p class="muted" style="margin:2px 0 8px">${j ? esc(j.id) : 'The job ID is assigned automatically.'}</p>
      <div class="fields">
        ${field('Customer name', 'customer', t.customer, { full: true, req: true })}
        <div><label for="f_service">Service category</label><select id="f_service" name="service">${svc.map((s) => `<option ${s === (t.service || 'POS') ? 'selected' : ''}>${esc(s)}</option>`).join('')}</select></div>
        ${field('Requirement details', 'details', t.details, { extra: 'placeholder="e.g. Website and App"' })}
        ${field('Order date', 'orderDate', t.orderDate || data.today, { type: 'date', req: true })}
        ${field('Target date', 'targetDate', t.targetDate, { type: 'date' })}
        <div><label for="f_status">Delivery status</label><select id="f_status" name="status">${['Pending', 'In Progress', 'Delivered'].map((s) => `<option ${s === (t.status || 'Pending') ? 'selected' : ''}>${s}</option>`).join('')}</select></div>
        ${field('Delivery date', 'deliveryDate', t.deliveryDate, { type: 'date' })}
        ${field('Customer contact (phone)', 'contact', t.contact, { full: true, extra: 'inputmode="tel"' })}
        ${field('Total billed ($)', 'billed', t.billed ?? '', { type: 'number', req: true, extra: 'min="0" step="0.01" inputmode="decimal"' })}
        ${field('Project expenses ($)', 'expenses', t.expenses ?? '', { type: 'number', extra: 'min="0" step="0.01" inputmode="decimal"' })}
        ${field('Yearly renewal fee ($)', 'renewalFee', t.renewalFee || '', { type: 'number', extra: 'min="0" step="0.01" inputmode="decimal" placeholder="Websites & apps only"' })}
        ${j ? '' : field('Paid so far ($)', 'initialPayment', '', { type: 'number', extra: 'min="0" step="0.01" inputmode="decimal"' })}
        <div class="full"><label for="f_notes">Notes</label><textarea id="f_notes" name="notes">${esc(t.notes || '')}</textarea></div>
      </div>`, async (fd) => {
      if (j) fd.id = j.id;
      await api('job-save', { method: 'POST', body: fd }); await refresh(); notice(j ? 'Job updated' : 'Job added');
    });
  }

  function expForm(e) {
    const t = e || {};
    showDialog(`<h2>${e ? 'Edit expense' : 'New expense'}</h2><div class="fields">
      ${field('Recipient', 'recipient', t.recipient, { full: true, req: true })}
      ${field('Category', 'category', t.category || '', { extra: 'placeholder="e.g. Legal & Professional"' })}
      ${field('Date', 'date', t.date || data.today, { type: 'date', req: true })}
      ${field('Particulars', 'particulars', t.particulars, { full: true })}
      ${field('Total cost ($)', 'total', t.total ?? '', { type: 'number', req: true, extra: 'min="0" step="0.01" inputmode="decimal"' })}
      ${e ? '' : field('Paid so far ($)', 'initialPayment', '', { type: 'number', extra: 'min="0" step="0.01" inputmode="decimal"' })}
      <div class="full"><label for="f_notes">Notes</label><textarea id="f_notes" name="notes">${esc(t.notes || '')}</textarea></div></div>`, async (fd) => {
      if (e) fd.id = e.id;
      await api('expense-save', { method: 'POST', body: fd }); await refresh(); notice(e ? 'Expense updated' : 'Expense added');
    });
  }

  function payForm(kind, item) {
    showDialog(`<h2>Record payment</h2><p class="muted" style="margin:2px 0 8px">${esc(kind === 'job' ? item.customer : item.recipient)} · balance ${usd(item.balance)}</p><div class="fields">
      ${field('Amount ($)', 'amount', item.balance, { type: 'number', req: true, extra: `min="0.01" max="${item.balance}" step="0.01" inputmode="decimal"` })}
      ${field('Date', 'date', data.today, { type: 'date', req: true })}
      ${field('Note', 'note', '', { full: true, extra: 'placeholder="e.g. bank transfer, cash"' })}</div>`, async (fd) => {
      fd.id = item.id;
      await api(kind === 'job' ? 'job-payment' : 'expense-payment', { method: 'POST', body: fd }); await refresh(); notice('Payment recorded');
    });
  }

  function renewForm(r) {
    showDialog(`<h2>Mark renewed</h2><p class="muted" style="margin:2px 0 8px">${esc(r.customer)} · was due ${fdate(r.dueDate)}. The next renewal moves one year ahead.</p><div class="fields">
      ${field('Amount received ($)', 'amount', r.fee, { type: 'number', req: true, extra: 'min="0" step="0.01" inputmode="decimal"' })}
      ${field('Date received', 'date', data.today, { type: 'date', req: true })}
      ${field('Note', 'note', '', { full: true })}</div>`, async (fd) => {
      fd.id = r.jobId;
      await api('renewal-pay', { method: 'POST', body: fd }); await refresh(); notice('Renewal recorded');
    });
  }

  function confirmAct(message, fn) {
    showDialog(`<h2>Please confirm</h2><p>${esc(message)}</p>`, async () => { await fn(); });
    $('dOk').textContent = 'Confirm';
  }

  async function importFile() {
    const f = $('importFile').files[0];
    if (!f) return notice('Choose a file first', true);
    if (f.size > 5 * 1024 * 1024) return notice('That file is too large', true);
    let parsed;
    try { parsed = JSON.parse(await f.text()); } catch { return notice('That is not a valid JSON file', true); }
    const replace = $('importReplace').checked;
    try { const r = await api('import', { method: 'POST', body: { data: parsed, replace } }); await refresh(); notice(`Imported ${r.jobs} jobs and ${r.expenses} expenses`); }
    catch (err) { notice(err.message, true); }
  }

  boot();
})();
