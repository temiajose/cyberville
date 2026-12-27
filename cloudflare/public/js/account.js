(() => {
  'use strict';
  const API = '/api/account';
  const C = window.CVA_CHARTS;
  const $ = (id) => document.getElementById(id);
  let data = null;
  let tab = 'overview';
  const ui = { range: 'all', jobQ: '', jobFilter: 'active', jobService: '', jobSort: 'new', renewQ: '', renewFilter: 'all', expQ: '', expFilter: 'active', expCat: '' };

  // ---------- helpers ----------
  const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const usd = (n) => { const v = Number(n || 0); return (v < 0 ? '-$' : '$') + Math.abs(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }); };
  const pct = (n) => (n === null || n === undefined ? '–' : `${n > 0 ? '+' : ''}${Number(n).toFixed(1)}%`);
  const fdate = (iso) => (iso ? new Date(iso + 'T00:00:00Z').toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }) : '–');
  const digits = (s) => String(s || '').replace(/[^\d]/g, '');
  const sign = (n) => (n > 0 ? '▲' : n < 0 ? '▼' : '■');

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
    noticeTimer = setTimeout(() => { n.hidden = true; }, isErr ? 8000 : 3500);
    n.scrollIntoView({ block: 'nearest' });
  }

  // ---------- session ----------
  function lock() {
    data = null;
    $('appView').hidden = true; $('loginView').hidden = false; $('logoutBtn').hidden = true; $('syncNote').hidden = true;
    $('pin').value = '';
    if ($('dlg').open) $('dlg').close();
  }
  async function boot() {
    try { const s = await api('session'); if (!s.authenticated) return lock(); await open(); } catch { lock(); }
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
  $('logoutBtn').addEventListener('click', async () => { try { await api('logout', { method: 'POST', body: {} }); } catch { /* ignore */ } lock(); });
  $('tabs').addEventListener('click', (e) => {
    const b = e.target.closest('[data-tab]'); if (!b) return;
    tab = b.dataset.tab; render(); window.scrollTo({ top: 0 });
  });

  // ---------- render shell ----------
  function render() {
    if (!data) return;
    document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('is-active', t.dataset.tab === tab));
    const urgent = data.renewals.filter((r) => r.status === 'Overdue' || r.status === 'Contact now').length;
    $('renewBadge').hidden = !urgent; $('renewBadge').textContent = urgent;
    $('syncNote').hidden = false;
    $('syncNote').textContent = data.updatedAt ? 'Saved ' + new Date(data.updatedAt).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : 'No data yet';
    const views = { overview, analytics, jobs, renewals, spend, settings };
    $('panel').innerHTML = views[tab]();
    bindPanel();
  }

  const kpi = (label, value, sub = '', cls = '') => `<div class="kpi ${cls}"><span>${esc(label)}</span><strong>${esc(value)}</strong>${sub ? `<small>${esc(sub)}</small>` : ''}</div>`;
  const alertHtml = (a) => `<div class="alert ${esc(a.level)}"><i class="dot"></i><div><b>${esc(a.title)}</b><small>${esc(a.detail || '')}</small></div></div>`;
  const pill = (txt, cls = '') => `<span class="pill ${cls}">${esc(txt)}</span>`;
  const card = (title, inner, extra = '') => `<div class="card ${extra}"><h2>${esc(title)}</h2><div style="margin-top:10px">${inner}</div></div>`;
  const emptyBooks = () => `<div class="card empty"><b>The books are empty.</b><br>Add your first job, or import your existing data in Settings.<br><br><button class="btn btn-primary" data-act="new-job">Add a job</button></div>`;

  // ---------- overview ----------
  function overview() {
    const t = data.totals, a = data.analytics, k = a.kpis, sm = a.summary;
    if (!data.jobs.length && !data.expenses.length) return emptyBooks();
    const alerts = data.alerts.length ? data.alerts.slice(0, 8).map(alertHtml).join('') : '<div class="empty">Nothing needs attention right now.</div>';
    const rev = C.trendLine({ title: 'Actual revenue per month with trendline', labels: a.series.months, values: a.series.revenue, color: '#087443', name: 'Actual revenue' });
    return `
      <div class="kpis">
        ${kpi('Actual revenue', usd(sm.actualRevenue), 'Cash received so far', 'good')}
        ${kpi('Actual profit', usd(sm.actualProfit), 'After costs and operating spend', sm.actualProfit >= 0 ? 'good' : 'bad')}
        ${kpi('Money outside', usd(sm.outside), `${sm.outsideShare.toFixed(0)}% of invoiced is unpaid`, sm.outside > 0 ? 'bad' : '')}
        ${kpi('Total invoiced', usd(t.invoiced), `${data.jobs.filter((j) => !j.archived).length} jobs`)}
        ${kpi('Project expenses', usd(t.projectExpenses))}
        ${kpi('Operating costs paid', usd(t.opDisbursed), `${usd(t.opPayables)} still payable`)}
        ${kpi('Profit still outside', usd(sm.profitOutside), 'Unlocks as clients pay')}
        ${kpi('Yearly renewals', usd(t.renewalsYearly), `${t.renewalsTracked} websites & apps`)}
      </div>
      <div class="kpis" style="margin-top:10px">${kpi('In progress', t.activeProjects)}${kpi('Pending', t.pendingProjects)}${kpi('Delivered', t.completed)}${kpi('Open alerts', data.alerts.length, '', data.alerts.some((x) => x.level === 'danger') ? 'bad' : '')}</div>
      <div class="card chart" style="margin-top:12px"><h2>Actual revenue trend</h2><p class="muted" style="margin:2px 0 6px;font-size:13px">${esc(slopeText(rev.slope))} · full detail in Analytics</p>${rev.svg}</div>
      <div class="two" style="margin-top:12px">
        ${card('Needs attention', alerts + (data.alerts.length > 8 ? `<p class="muted" style="margin:10px 0 0;font-size:13px">+ ${data.alerts.length - 8} more in Jobs, Renewals and Expenses</p>` : ''))}
        ${card('Revenue by service', C.hbars(data.byCategory.map((c) => ({ label: c.service, sub: `${c.jobs} job${c.jobs === 1 ? '' : 's'}`, a: c.invoiced, b: c.collected, text: usd(c.invoiced) }))))}
      </div>`;
  }

  // ---------- analytics ----------
  const slopeText = (v) => (Math.abs(v) < 0.5 ? 'Flat trend' : v > 0 ? `Trending up about ${usd(v)} a month` : `Trending down about ${usd(-v)} a month`);
  const slopeTag = (v, goodUp = true) => { const up = v > 0.5, dn = v < -0.5; const good = goodUp ? up : dn, bad = goodUp ? dn : up; return `<span class="trendtag ${good ? 'up' : bad ? 'down' : ''}">${up ? '▲' : dn ? '▼' : '►'} ${esc(slopeText(v))}</span>`; };

  function analytics() {
    if (!data.jobs.length) return emptyBooks();
    const a = data.analytics, S = a.series, sm = a.summary, k = a.kpis;
    const total = S.months.length;
    const n = ui.range === 'all' ? total : Math.min(total, Number(ui.range));
    const sl = (arr) => arr.slice(total - n);
    const months = sl(S.months);
    const V = {}; ['invoiced', 'revenue', 'profit', 'outside', 'costShare', 'opPaid', 'jobCash', 'renewalIn', 'cumInvoiced', 'cumRevenue', 'cumProfit'].forEach((key) => { V[key] = sl(S[key]); });
    const cost = V.costShare.map((v, i) => Math.round((v + V.opPaid[i]) * 100) / 100);
    const tot = (arr) => Math.round(arr.reduce((x, y) => x + y, 0) * 100) / 100;
    const rangeLabel = ui.range === 'all' ? 'All time' : `Last ${n} month${n === 1 ? '' : 's'}`;
    const best = V.revenue.length ? V.revenue.indexOf(Math.max(...V.revenue)) : -1;

    const cRev = C.trendLine({ title: 'Actual revenue', labels: months, values: V.revenue, color: '#087443', name: 'Actual revenue', avg: true });
    const cProf = C.trendLine({ title: 'Actual profit', labels: months, values: V.profit, color: '#0069e0', name: 'Actual profit', avg: true });
    const cOut = C.trendLine({ title: 'Money outside', labels: months, values: V.outside, color: '#b42318', name: 'Money outside (end of month)' });
    const inv = C.linreg(V.invoiced), col = C.linreg(V.jobCash);
    const cInv = C.chart({ title: 'Invoiced and collected', labels: months, series: [
      { type: 'line', name: 'Invoiced', color: '#7a8da6', values: V.invoiced },
      { type: 'line', name: 'Collected', color: '#087443', values: V.jobCash },
      { type: 'line', name: 'Invoiced trend', color: '#7a8da6', dash: true, values: inv.fit },
      { type: 'line', name: 'Collected trend', color: '#087443', dash: true, values: col.fit },
    ] }) + C.legend([{ name: 'Invoiced', color: '#7a8da6' }, { name: 'Collected', color: '#087443' }, { name: 'Dashed lines are trendlines', color: '#b54708', dash: true }]);
    const cCum = C.chart({ title: 'Running totals', labels: months, series: [
      { type: 'line', name: 'Invoiced to date', color: '#7a8da6', values: V.cumInvoiced },
      { type: 'line', name: 'Revenue to date', color: '#087443', values: V.cumRevenue },
      { type: 'line', name: 'Profit to date', color: '#0069e0', values: V.cumProfit },
    ] }) + C.legend([{ name: 'Invoiced to date', color: '#7a8da6' }, { name: 'Revenue to date', color: '#087443' }, { name: 'Profit to date', color: '#0069e0' }]);
    const cCost = C.trendLine({ title: 'Costs paid', labels: months, values: cost, color: '#d97706', name: 'Costs paid' });

    const ag = a.aging;
    const agingRows = [['0–30 days', ag.current], ['31–60 days', ag.d31], ['61–90 days', ag.d61], ['90+ days', ag.d90]].map(([label, v]) => ({ label, a: v, text: usd(v) }));
    const flow = [
      ['Invoiced to clients', sm.invoiced, ''],
      ['Collected from jobs', sm.jobCash, 'good'],
      ['+ Renewals collected', sm.renewalCollected, 'good'],
      ['= Actual revenue', sm.actualRevenue, 'total'],
      ['− Cost of the work collected', -sm.costOfSales, ''],
      ['− Operating costs paid', -sm.opDisbursed, ''],
      ['= Actual profit', sm.actualProfit, 'total'],
      ['Money outside (unpaid by clients)', sm.outside, 'bad'],
      ['Profit locked in that money', sm.profitOutside, ''],
    ];
    const ledger = months.map((m, i) => `<tr><td>${esc(C.monthLabel(m))}</td><td>${usd(V.invoiced[i])}</td><td>${usd(V.revenue[i])}</td><td>${usd(cost[i])}</td><td class="${V.profit[i] < 0 ? 'neg' : ''}">${usd(V.profit[i])}</td><td>${usd(V.outside[i])}</td></tr>`).reverse().join('');
    const rangeSel = `<select id="range" aria-label="Period"><option value="all"${ui.range === 'all' ? ' selected' : ''}>All time</option><option value="12"${ui.range === '12' ? ' selected' : ''}>Last 12 months</option><option value="6"${ui.range === '6' ? ' selected' : ''}>Last 6 months</option><option value="3"${ui.range === '3' ? ' selected' : ''}>Last 3 months</option></select>`;
    const chartCard = (title, c, tag, note = '') => `<div class="card chart"><h2>${esc(title)}</h2><p class="muted" style="margin:4px 0 6px;font-size:13px">${tag}${note ? ' ' + esc(note) : ''}</p>${c.svg || c}</div>`;

    return `
      <div class="toolbar"><div><h2 style="margin:0;font-size:18px">Analytics</h2><p class="muted" style="margin:2px 0 0;font-size:13px">Actual means cash that has really come in, not just invoiced.</p></div>${rangeSel}</div>
      <div class="kpis hero">
        ${kpi('Actual revenue', usd(sm.actualRevenue), 'All time · cash received', 'good')}
        ${kpi('Actual profit', usd(sm.actualProfit), `${sm.actualMargin.toFixed(1)}% of revenue`, sm.actualProfit >= 0 ? 'good' : 'bad')}
        ${kpi('Money outside', usd(sm.outside), `${sm.outsideShare.toFixed(0)}% of ${usd(sm.invoiced)} invoiced`, sm.outside > 0 ? 'bad' : 'good')}
      </div>
      <div class="kpis" style="margin-top:10px">
        ${kpi(`Revenue · ${rangeLabel}`, usd(tot(V.revenue)))}
        ${kpi(`Profit · ${rangeLabel}`, usd(tot(V.profit)), '', tot(V.profit) >= 0 ? 'good' : 'bad')}
        ${kpi(`Invoiced · ${rangeLabel}`, usd(tot(V.invoiced)))}
        ${kpi(`Costs paid · ${rangeLabel}`, usd(tot(cost)))}
        ${kpi('Collection rate', k.collectionRate.toFixed(1) + '%', 'Collected ÷ invoiced', k.collectionRate >= 80 ? 'good' : 'bad')}
        ${kpi('Average days to pay', sm.avgDaysToPay === null ? '–' : sm.avgDaysToPay + ' days', 'Order to payment')}
        ${kpi('Profit still outside', usd(sm.profitOutside), 'Arrives as clients pay')}
        ${kpi('Best month', best >= 0 ? C.monthLabel(months[best]) : '–', best >= 0 ? usd(V.revenue[best]) + ' revenue' : '')}
      </div>
      <div class="card" style="margin-top:12px"><h2>Where every dollar stands</h2><div class="flow">${flow.map(([l, v, c]) => `<div class="flow-row ${c}"><span>${esc(l)}</span><strong class="${v < 0 ? 'neg' : ''}">${v < 0 ? '−' + usd(-v) : usd(v)}</strong></div>`).join('')}</div></div>
      <div style="margin-top:12px">${chartCard('Actual revenue', cRev, slopeTag(cRev.slope), '· cash in each month, with a straight trendline through it')}</div>
      <div style="margin-top:12px">${chartCard('Actual profit', cProf, slopeTag(cProf.slope), '· cash received less the cost of that work and operating payments')}</div>
      <div style="margin-top:12px">${chartCard('Money outside', cOut, slopeTag(cOut.slope, false), '· what clients still owe at each month end')}</div>
      <div style="margin-top:12px">${chartCard('Invoiced and collected', cInv, slopeTag(inv.slope) + ' ' + slopeTag(col.slope))}</div>
      <div style="margin-top:12px">${chartCard('Running totals', cCum, '')}</div>
      <div style="margin-top:12px">${chartCard('Costs paid', cCost, slopeTag(cCost.slope, false), '· project costs on collected work plus operating payments')}</div>
      <div style="margin-top:12px">${card('Money outside by age', C.hbars(agingRows, { color: '#b42318' }) + (a.agingJobs.length ? `<div style="margin-top:14px">${a.agingJobs.map((j) => `<div class="mini-row"><span>${esc(j.customer)} <small class="muted">${esc(j.id)}</small></span><strong>${usd(j.balance)} · ${j.age}d</strong></div>`).join('')}</div>` : '<p class="muted">Nothing outstanding. Every client has paid.</p>'))}</div>
      <div class="card" style="margin-top:12px"><h2>Month by month</h2><div class="tbl" style="margin-top:8px"><table><thead><tr><th>Month</th><th>Invoiced</th><th>Actual revenue</th><th>Costs paid</th><th>Actual profit</th><th>Outside</th></tr></thead><tbody>${ledger}</tbody><tfoot><tr><td>${esc(rangeLabel)}</td><td>${usd(tot(V.invoiced))}</td><td>${usd(tot(V.revenue))}</td><td>${usd(tot(cost))}</td><td>${usd(tot(V.profit))}</td><td>${usd(sm.outside)}</td></tr></tfoot></table></div></div>
      <div class="two" style="margin-top:12px">
        ${card('Who owes you', a.owingClients.length ? `<div class="tbl"><table><thead><tr><th>Client</th><th>Billed</th><th>Paid</th><th>Owes</th></tr></thead><tbody>${a.owingClients.map((c) => `<tr><td>${esc(c.customer)}</td><td>${usd(c.billed)}</td><td>${usd(c.paid)}</td><td class="neg">${usd(c.balance)}</td></tr>`).join('')}</tbody></table></div>` : '<div class="empty">Nobody owes you anything.</div>')}
        ${card('Top clients by cash paid', a.topClients.length ? `<div class="tbl"><table><thead><tr><th>Client</th><th>Jobs</th><th>Paid</th><th>Profit</th></tr></thead><tbody>${a.topClients.map((c) => `<tr><td>${esc(c.customer)}</td><td>${c.jobs}</td><td>${usd(c.paid)}</td><td>${usd(c.actualProfit)}</td></tr>`).join('')}</tbody></table></div><p class="muted" style="margin:8px 0 0;font-size:13px">Biggest client is ${k.topClientShare.toFixed(0)}% of cash received.</p>` : '<div class="empty">No clients yet.</div>')}
      </div>
      <div class="card" style="margin-top:12px"><h2>Profitability by service</h2><div class="tbl" style="margin-top:8px"><table><thead><tr><th>Service</th><th>Billed</th><th>Collected</th><th>Outside</th><th>Actual profit</th><th>Margin</th></tr></thead><tbody>${a.services.map((x) => `<tr><td>${esc(x.service)}<br><small class="muted">${x.jobs} job${x.jobs === 1 ? '' : 's'}</small></td><td>${usd(x.billed)}</td><td>${usd(x.paid)}</td><td>${usd(x.outside)}</td><td>${usd(x.actualProfit)}</td><td>${x.margin.toFixed(0)}%</td></tr>`).join('')}</tbody></table></div></div>
      <div class="two" style="margin-top:12px">
        ${card('How clients pay', C.hbars(a.methods.map((m) => ({ label: m.method, a: m.amount, text: usd(m.amount) })), { color: '#0069e0' }))}
        ${card('Where the money goes', C.hbars(a.expenseCategories.map((c) => ({ label: c.category, sub: `${c.count} expense${c.count === 1 ? '' : 's'}`, a: c.total, text: usd(c.total) })), { color: '#7a8da6' }))}
      </div>
      <div class="two" style="margin-top:12px">
        ${card('Where clients come from', C.hbars(a.sources.map((x) => ({ label: x.label, sub: `${x.jobs} job${x.jobs === 1 ? '' : 's'}`, a: x.paid, text: usd(x.paid) })), { color: '#0148c2' }))}
        ${card('Money you owe', C.hbars([['Not due yet', a.payAging.notDue], ['Overdue up to 30 days', a.payAging.d30], ['Overdue 31–60 days', a.payAging.d60], ['Overdue over 60 days', a.payAging.d60plus], ['No due date', a.payAging.noDate]].map(([label, v]) => ({ label, a: v, text: usd(v) })), { color: '#d97706' }) + `<div class="mini-row"><span>Renewals due in 90 days</span><strong>${usd(sm.renewalsDue90)}</strong></div><div class="mini-row"><span>Renewals overdue</span><strong>${usd(sm.renewalsOverdue)}</strong></div>`)}
      </div>`;
  }

  // ---------- jobs ----------
  const statusClass = { Delivered: 'ok', 'In Progress': '', Pending: 'warn' };
  const payClass = { Paid: 'ok', Partial: 'warn', Unpaid: 'danger' };

  function jobs() {
    const q = ui.jobQ.toLowerCase();
    let list = data.jobs.filter((j) => {
      const f = ui.jobFilter;
      if (f === 'archived') { if (!j.archived) return false; } else if (j.archived) return false;
      if (['Pending', 'In Progress', 'Delivered'].includes(f) && j.status !== f) return false;
      if (f === 'owing' && j.balance <= 0) return false;
      if (f === 'paid' && j.paymentStatus !== 'Paid') return false;
      if (ui.jobService && j.service !== ui.jobService) return false;
      return !q || `${j.id} ${j.customer} ${j.contactPerson} ${j.service} ${j.details} ${j.contact} ${j.email} ${j.address} ${j.businessType}`.toLowerCase().includes(q);
    });
    const sorters = {
      new: (a, b) => b.id.localeCompare(a.id), old: (a, b) => a.id.localeCompare(b.id),
      balance: (a, b) => b.balance - a.balance, value: (a, b) => b.billed - a.billed,
      target: (a, b) => (a.targetDate || '9999').localeCompare(b.targetDate || '9999'), name: (a, b) => a.customer.localeCompare(b.customer),
    };
    list = list.sort(sorters[ui.jobSort] || sorters.new);
    const sum = (f) => list.reduce((s, j) => s + f(j), 0);
    const opt = (cur, v, l) => `<option value="${esc(v)}" ${cur === v ? 'selected' : ''}>${esc(l)}</option>`;
    const services = [...new Set(data.jobs.map((j) => j.service).filter(Boolean))].sort();
    return `<div class="toolbar">
      <input id="jobQ" type="search" placeholder="Search client, ID, phone, service…" value="${esc(ui.jobQ)}" aria-label="Search jobs">
      <select id="jobFilter" aria-label="Filter jobs">${[['active', 'All active'], ['owing', 'Owing money'], ['paid', 'Fully paid'], ['In Progress', 'In progress'], ['Pending', 'Pending'], ['Delivered', 'Delivered'], ['archived', 'Archived']].map(([v, l]) => opt(ui.jobFilter, v, l)).join('')}</select>
      <select id="jobService" aria-label="Filter by service">${opt(ui.jobService, '', 'All services')}${services.map((s) => opt(ui.jobService, s, s)).join('')}</select>
      <select id="jobSort" aria-label="Sort jobs">${[['new', 'Newest'], ['old', 'Oldest'], ['balance', 'Highest balance'], ['value', 'Biggest value'], ['target', 'Target date'], ['name', 'Client A–Z']].map(([v, l]) => opt(ui.jobSort, v, l)).join('')}</select>
      <button class="btn btn-primary" data-act="new-job">+ New job</button></div>
      <div class="strip"><span><b>${list.length}</b> jobs</span><span>Billed <b>${usd(sum((j) => j.billed))}</b></span><span>Paid <b>${usd(sum((j) => j.paid))}</b></span><span>Owing <b>${usd(sum((j) => j.balance))}</b></span></div>
      <div class="rows wide">${list.length ? list.map(jobRow).join('') : '<div class="card empty">No jobs match.</div>'}</div>`;
  }

  function jobRow(j) {
    const wa = digits(j.contact);
    const overdue = j.status !== 'Delivered' && j.targetDate && j.targetDate < data.today;
    return `<article class="row ${j.archived ? 'archived' : ''}">
      <div class="row-top"><div><b>${esc(j.customer)}</b><small>${esc(j.id)} · ${esc(j.service)}${j.details && j.details !== j.service ? ' · ' + esc(j.details) : ''}</small></div>
        <div style="text-align:right">${pill(j.status, statusClass[j.status] || '')}${j.priority && j.priority !== 'Normal' ? ' ' + pill(j.priority, 'danger') : ''}</div></div>
      <div class="row-money"><div><span>Billed</span> <strong>${usd(j.billed)}</strong></div><div><span>Paid</span> <strong>${usd(j.paid)}</strong></div>
        <div><span>Balance</span> <strong>${usd(j.balance)}</strong></div><div>${pill(j.paymentStatus, payClass[j.paymentStatus])}</div></div>
      <div class="row-money"><div><span>Ordered</span> <strong>${fdate(j.orderDate)}</strong></div><div><span>Target</span> <strong class="${overdue ? 'late' : ''}">${fdate(j.targetDate)}</strong></div>${j.contact ? `<div><span>Phone</span> <strong>${esc(j.contact)}</strong></div>` : ''}</div>
      <div class="row-actions">
        <button class="btn btn-primary btn-sm" data-act="view-job" data-id="${esc(j.id)}">Open</button>
        <button class="btn btn-line btn-sm" data-act="pdf" data-kind="invoice" data-id="${esc(j.id)}" data-mode="download">Invoice PDF</button>
        ${j.balance > 0 && !j.archived ? `<button class="btn btn-line btn-sm" data-act="pay-job" data-id="${esc(j.id)}">Record payment</button>` : ''}
        ${wa ? `<a class="btn btn-line btn-sm" target="_blank" rel="noopener" href="https://wa.me/${wa}">WhatsApp</a>` : ''}
      </div></article>`;
  }

  function viewJob(id) {
    const j = data.jobs.find((x) => x.id === id); if (!j) return;
    const wa = digits(j.contact);
    const info = [['Contact person', j.contactPerson], ['Phone', j.contact], ['Alt. phone', j.altContact], ['Email', j.email], ['Address', j.address], ['Business type', j.businessType], ['Found us via', j.source]].filter((x) => x[1]);
    const renewal = data.renewals.find((r) => r.jobId === j.id);
    showView(`<div class="view-head"><div><h2>${esc(j.customer)}</h2><p class="muted" style="margin:2px 0 0">${esc(j.id)} · ${esc(j.invoiceNo)}</p></div><div>${pill(j.status, statusClass[j.status] || '')} ${pill(j.paymentStatus, payClass[j.paymentStatus])}</div></div>
      <div class="kpis kpis-sm"><div class="kpi"><span>Billed</span><strong>${usd(j.billed)}</strong></div><div class="kpi good"><span>Paid</span><strong>${usd(j.paid)}</strong></div><div class="kpi ${j.balance > 0 ? 'bad' : ''}"><span>Balance</span><strong>${usd(j.balance)}</strong></div><div class="kpi"><span>Profit</span><strong>${usd(j.projectedProfit)}</strong><small>${j.margin.toFixed(0)}% margin</small></div></div>
      <div class="row-actions" style="margin:12px 0">
        <button class="btn btn-primary btn-sm" data-act="pdf" data-kind="invoice" data-id="${esc(j.id)}" data-mode="download">Download invoice</button>
        <button class="btn btn-line btn-sm" data-act="pdf" data-kind="invoice" data-id="${esc(j.id)}" data-mode="print">Print invoice</button>
        ${j.balance > 0 && !j.archived ? `<button class="btn btn-line btn-sm" data-act="pay-job" data-id="${esc(j.id)}">Record payment</button>` : ''}
        <button class="btn btn-line btn-sm" data-act="edit-job" data-id="${esc(j.id)}">Edit</button>
        ${wa ? `<a class="btn btn-line btn-sm" target="_blank" rel="noopener" href="https://wa.me/${wa}">WhatsApp</a>` : ''}
        ${j.email ? `<a class="btn btn-line btn-sm" href="mailto:${esc(j.email)}?subject=${encodeURIComponent('Invoice ' + j.invoiceNo)}">Email</a>` : ''}
        <button class="btn btn-line btn-sm" data-act="archive-job" data-id="${esc(j.id)}" data-archived="${j.archived ? '0' : '1'}">${j.archived ? 'Restore' : 'Archive'}</button>
      </div>
      <h3 class="sub">Client</h3>${info.length ? `<dl class="kv">${info.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('')}</dl>` : '<p class="muted">No contact details saved.</p>'}
      <h3 class="sub">Project</h3><dl class="kv"><dt>Service</dt><dd>${esc(j.service)}${j.details ? ' · ' + esc(j.details) : ''}</dd><dt>Priority</dt><dd>${esc(j.priority || 'Normal')}</dd><dt>Ordered</dt><dd>${fdate(j.orderDate)}</dd><dt>Target</dt><dd>${fdate(j.targetDate)}</dd><dt>Delivered</dt><dd>${fdate(j.deliveryDate)}</dd>${j.scope ? `<dt>Scope</dt><dd>${esc(j.scope)}</dd>` : ''}</dl>
      <h3 class="sub">Invoice items</h3>
      <div class="tbl"><table><thead><tr><th>Description</th><th>Qty</th><th>Price</th><th>Amount</th></tr></thead><tbody>${j.items.map((it) => `<tr><td>${esc(it.description)}</td><td>${it.qty}</td><td>${usd(it.unitPrice)}</td><td>${usd(it.qty * it.unitPrice)}</td></tr>`).join('')}${j.discount > 0 ? `<tr><td colspan="3">Discount</td><td>−${usd(j.discount)}</td></tr>` : ''}<tr class="tot"><td colspan="3">Total</td><td>${usd(j.billed)}</td></tr></tbody></table></div>
      <h3 class="sub">Payments received</h3>
      ${j.payments.length ? `<div class="tbl"><table><thead><tr><th>Date</th><th>Receipt</th><th>Method</th><th>Amount</th><th></th></tr></thead><tbody>${j.payments.map((p, i) => `<tr><td>${fdate(p.date)}</td><td>${esc(p.receiptNo)}${p.reference ? `<br><small class="muted">${esc(p.reference)}</small>` : ''}</td><td>${esc(p.method || '–')}</td><td>${usd(p.amount)}</td><td class="act-cell"><button class="btn btn-line btn-sm" data-act="pdf" data-kind="receipt" data-id="${esc(j.id)}" data-i="${i}" data-mode="download">Receipt</button> <button class="btn btn-line btn-sm" data-act="pdf" data-kind="receipt" data-id="${esc(j.id)}" data-i="${i}" data-mode="print">Print</button></td></tr>`).join('')}</tbody></table></div>` : '<p class="muted">No payments yet.</p>'}
      ${renewal ? `<h3 class="sub">Yearly renewal</h3><p>${usd(renewal.fee)} due ${fdate(renewal.dueDate)} · ${pill(renewal.status, renewClass[renewal.status])}</p>` : ''}
      ${j.notes ? `<h3 class="sub">Notes</h3><p>${esc(j.notes)}</p>` : ''}`);
  }

  // ---------- renewals ----------
  const renewClass = { Overdue: 'danger', 'Contact now': 'warn', 'Coming up': '', Upcoming: 'ok' };

  function renewals() {
    const a = data.analytics, f = ui.renewFilter, q = ui.renewQ.toLowerCase();
    const list = data.renewals.filter((r) => (f === 'all' || (f === 'action' ? ['Overdue', 'Contact now'].includes(r.status) : r.status === f)) && (!q || `${r.customer} ${r.jobId} ${r.details} ${r.domain} ${r.contact} ${r.contactPerson}`.toLowerCase().includes(q)));
    const due = data.renewals.filter((r) => ['Overdue', 'Contact now'].includes(r.status));
    const dueAmt = due.reduce((s, r) => s + r.fee, 0);
    const next = data.renewals[0];
    const opt = (v, l) => `<option value="${v}" ${f === v ? 'selected' : ''}>${l}</option>`;
    const fc = a.renewalForecast;
    const chart = C.chart({ title: 'Renewal income forecast', labels: fc.map((x) => x.month), series: [{ type: 'bar', name: 'Renewals due', color: '#0069e0', values: fc.map((x) => x.amount) }], height: 200 });
    return `
      <div class="kpis">${kpi('Tracked', data.totals.renewalsTracked, 'Websites & apps')}${kpi('Yearly value', usd(data.totals.renewalsYearly))}${kpi('Act now', due.length, `${usd(dueAmt)} to collect`, due.length ? 'bad' : '')}${kpi('Overdue amount', usd(a.renewalOverdueAmount), '', a.renewalOverdueAmount > 0 ? 'bad' : '')}
        ${kpi('Next due', next ? fdate(next.dueDate) : '–', next ? `${next.customer} · ${usd(next.fee)}` : '')}${kpi('Renewals collected', usd(a.kpis.renewalRevenueLifetime), 'All time', 'good')}${kpi('Next 90 days', usd(fc.slice(0, 4).reduce((s, x) => s + x.amount, 0)), 'Expected')}${kpi('Reminder window', data.settings.renewalWindowDays + ' days', 'Before due date')}</div>
      ${due.length ? `<div class="card" style="margin-top:12px"><h2>Who to renew now</h2><div style="margin-top:10px">${due.map((r) => alertHtml({ level: r.status === 'Overdue' ? 'danger' : 'warn', title: `${r.customer} · ${usd(r.fee)}`, detail: `${r.status === 'Overdue' ? 'Overdue by ' + -r.daysLeft + ' days' : 'Due in ' + r.daysLeft + ' days'} (${fdate(r.dueDate)}) · ${r.contactPerson ? r.contactPerson + ' · ' : ''}${r.contact || 'no phone saved'}${r.lastReminded ? ' · reminded ' + fdate(r.lastReminded) : ''}` })).join('')}</div></div>` : ''}
      <div class="card chart" style="margin-top:12px"><h2>Renewal income, next 12 months</h2>${chart}</div>
      <div class="toolbar" style="margin-top:14px"><input id="renewQ" type="search" placeholder="Search client, domain, phone…" value="${esc(ui.renewQ)}" aria-label="Search renewals"><select id="renewFilter" aria-label="Filter renewals">${opt('all', 'All')}${opt('action', 'Act now')}${opt('Overdue', 'Overdue')}${opt('Contact now', 'Contact now')}${opt('Coming up', 'Coming up')}${opt('Upcoming', 'Upcoming')}</select></div>
      <p class="muted" style="margin:0 2px 10px;font-size:13px">Websites, apps and platforms renew one year after the order date. Status becomes “Contact now” ${data.settings.renewalWindowDays} days before the due date. Mark any job as renewing or not in its Renewal section. The fee is the renewal fee on the job, or its project expenses if none is set.</p>
      <div class="rows wide">${list.length ? list.map(renewRow).join('') : '<div class="card empty">No renewals in this view.</div>'}</div>`;
  }

  function renewRow(r) {
    const wa = digits(r.contact);
    const msg = `Hello ${r.contactPerson || r.customer}, this is ${data.settings.businessName}. Your yearly renewal of ${usd(r.fee)} for ${r.details || r.service}${r.domain ? ' (' + r.domain + ')' : ''} is ${r.daysLeft < 0 ? 'overdue since' : 'due on'} ${fdate(r.dueDate)}. Please let us know how you would like to pay. Thank you!`;
    const elapsed = Math.max(0, Math.min(100, ((365 - r.daysLeft) / 365) * 100));
    return `<article class="row">
      <div class="row-top"><div><b>${esc(r.customer)}</b><small>${esc(r.jobId)} · ${esc(r.details || r.service)}${r.domain ? ' · ' + esc(r.domain) : ''}</small></div>${pill(r.status, renewClass[r.status])}</div>
      <div class="meter" title="${Math.round(elapsed)}% of the year elapsed"><i style="width:${elapsed}%" class="${esc(renewClass[r.status] || 'ok')}"></i></div>
      <div class="row-money"><div><span>Fee</span> <strong>${usd(r.fee)}</strong></div><div><span>Due</span> <strong>${fdate(r.dueDate)}</strong></div><div><span>${r.daysLeft < 0 ? 'Overdue' : 'Days left'}</span> <strong class="${r.daysLeft < 0 ? 'late' : ''}">${Math.abs(r.daysLeft)}</strong></div><div><span>Tell from</span> <strong>${fdate(r.tellFrom)}</strong></div></div>
      <div class="row-money">${r.contactPerson ? `<div><span>Contact</span> <strong>${esc(r.contactPerson)}</strong></div>` : ''}<div><span>Phone</span> <strong>${esc(r.contact || '–')}</strong></div>${r.email ? `<div><span>Email</span> <strong>${esc(r.email)}</strong></div>` : ''}</div>
      <div class="row-money">${r.hosting ? `<div><span>Hosting</span> <strong>${esc(r.hosting)}</strong></div>` : ''}<div><span>Renewed</span> <strong>${r.renewedCount}×</strong></div><div><span>Collected</span> <strong>${usd(r.lifetimeRenewals)}</strong></div><div><span>Reminders</span> <strong>${r.reminderCount}${r.lastReminded ? ' · last ' + fdate(r.lastReminded) : ''}</strong></div></div>
      ${r.renewalNote ? `<div class="muted" style="font-size:13px">${esc(r.renewalNote)}</div>` : ''}
      <div class="row-actions">
        <button class="btn btn-primary btn-sm" data-act="renew" data-id="${esc(r.jobId)}">Mark renewed</button>
        ${wa ? `<a class="btn btn-line btn-sm" data-act="remind" data-id="${esc(r.jobId)}" target="_blank" rel="noopener" href="https://wa.me/${wa}?text=${encodeURIComponent(msg)}">WhatsApp reminder</a>` : ''}
        ${r.email ? `<a class="btn btn-line btn-sm" data-act="remind" data-id="${esc(r.jobId)}" href="mailto:${esc(r.email)}?subject=${encodeURIComponent('Renewal due ' + fdate(r.dueDate))}&body=${encodeURIComponent(msg)}">Email reminder</a>` : ''}
        <button class="btn btn-line btn-sm" data-act="remind-log" data-id="${esc(r.jobId)}">Log reminder</button>
        <button class="btn btn-line btn-sm" data-act="pdf" data-kind="renewal-invoice" data-id="${esc(r.jobId)}" data-mode="download">Renewal invoice</button>
        <button class="btn btn-line btn-sm" data-act="edit-job" data-id="${esc(r.jobId)}">Edit details</button>
      </div>
      ${r.history.length ? `<details class="hist-box"><summary>Past renewals (${r.history.length})</summary>${r.history.map((c, i) => `<div class="mini-row"><span>${fdate(c.paidOn)} · ${esc(c.method || '–')}${c.reference ? ' · ' + esc(c.reference) : ''}<br><small class="muted">covered due ${fdate(c.dueDate)} · ${esc(c.receiptNo)}</small></span><span><strong>${usd(c.amount)}</strong> <button class="btn btn-line btn-sm" data-act="pdf" data-kind="renewal-receipt" data-id="${esc(r.jobId)}" data-i="${i}" data-mode="download">Receipt</button></span></div>`).join('')}<button class="btn btn-line btn-sm" style="margin-top:8px" data-act="renew-undo" data-id="${esc(r.jobId)}">Undo last renewal</button></details>` : ''}
    </article>`;
  }

  // ---------- expenses ----------
  function spend() {
    const a = data.analytics, t = data.totals, q = ui.expQ.toLowerCase();
    const live = data.expenses.filter((e) => !e.archived);
    const overdueAmt = live.filter((e) => e.overdue).reduce((s, e) => s + e.balance, 0);
    const thisMonth = live.filter((e) => (e.date || '').slice(0, 7) === data.today.slice(0, 7)).reduce((s, e) => s + e.total, 0);
    const top = a.expenseCategories[0];
    const list = data.expenses.filter((e) => {
      const f = ui.expFilter;
      if (f === 'archived') { if (!e.archived) return false; } else if (e.archived) return false;
      if (f === 'unpaid' && e.balance <= 0) return false;
      if (f === 'overdue' && !e.overdue) return false;
      if (f === 'settled' && e.status !== 'Settled') return false;
      if (ui.expCat && e.category !== ui.expCat) return false;
      return !q || `${e.id} ${e.recipient} ${e.particulars} ${e.category} ${e.reference} ${e.jobId}`.toLowerCase().includes(q);
    }).sort((x, y) => y.date.localeCompare(x.date));
    const cats = [...new Set(data.expenses.map((e) => e.category))].sort();
    const opt = (cur, v, l) => `<option value="${esc(v)}" ${cur === v ? 'selected' : ''}>${esc(l)}</option>`;
    const pa = a.payAging;
    const sum = (f) => list.reduce((s, e) => s + f(e), 0);
    return `<div class="kpis">${kpi('Total committed', usd(t.opCommitted))}${kpi('Disbursed', usd(t.opDisbursed), '', 'good')}${kpi('Outstanding payables', usd(t.opPayables), '', t.opPayables > 0 ? 'bad' : '')}${kpi('Overdue payables', usd(overdueAmt), '', overdueAmt > 0 ? 'bad' : '')}
      ${kpi('This month', usd(thisMonth))}${kpi('Biggest category', top ? top.category : '–', top ? usd(top.total) : '')}${kpi('Project expenses', usd(t.projectExpenses), 'Inside jobs')}${kpi('Operating share', t.opCommitted + t.projectExpenses ? Math.round((t.opCommitted / (t.opCommitted + t.projectExpenses)) * 100) + '%' : '–', 'Of all costs')}</div>
      <div class="two" style="margin-top:12px">
        ${card('Spend by category', C.hbars(a.expenseCategories.map((c) => ({ label: c.category, sub: `${c.count} · paid ${usd(c.paid)}`, a: c.total, text: usd(c.total) })), { color: '#7a8da6' }))}
        ${card('Payables ageing', C.hbars([['Not yet due', pa.notDue], ['1–30 days late', pa.d30], ['31–60 days late', pa.d60], ['60+ days late', pa.d60plus], ['No due date', pa.noDate]].map(([label, v]) => ({ label, a: v, text: usd(v) })), { color: '#b54708' }))}
      </div>
      <div class="section-head"><h2>Expenditure ledger</h2><button class="btn btn-primary" data-act="new-exp">+ New expense</button></div>
      <div class="toolbar"><input id="expQ" type="search" placeholder="Search recipient, reference, particulars…" value="${esc(ui.expQ)}" aria-label="Search expenses">
        <select id="expFilter" aria-label="Filter expenses">${[['active', 'All active'], ['unpaid', 'Unpaid / part-paid'], ['overdue', 'Overdue'], ['settled', 'Settled'], ['archived', 'Archived']].map(([v, l]) => opt(ui.expFilter, v, l)).join('')}</select>
        <select id="expCat" aria-label="Filter by category">${opt(ui.expCat, '', 'All categories')}${cats.map((c) => opt(ui.expCat, c, c)).join('')}</select></div>
      <div class="strip"><span><b>${list.length}</b> expenses</span><span>Total <b>${usd(sum((e) => e.total))}</b></span><span>Paid <b>${usd(sum((e) => e.paid))}</b></span><span>Owing <b>${usd(sum((e) => e.balance))}</b></span></div>
      <div class="rows wide">${list.length ? list.map(expRow).join('') : '<div class="card empty">No expenses match.</div>'}</div>`;
  }

  function expRow(e) {
    const cls = { Settled: 'ok', Partial: 'warn', Unpaid: 'danger' }[e.status];
    const job = e.jobId ? data.jobs.find((j) => j.id === e.jobId) : null;
    return `<article class="row ${e.archived ? 'archived' : ''}">
      <div class="row-top"><div><b>${esc(e.recipient)}</b><small>${esc(e.id)} · ${esc(e.category)} · ${fdate(e.date)}</small></div><div style="text-align:right">${pill(e.status, cls)}${e.overdue ? ' ' + pill(`${e.daysOverdue}d late`, 'danger') : ''}</div></div>
      <div>${esc(e.particulars)}</div>
      <div class="row-money"><div><span>Total</span> <strong>${usd(e.total)}</strong></div><div><span>Paid</span> <strong>${usd(e.paid)}</strong></div><div><span>Balance</span> <strong>${usd(e.balance)}</strong></div>${e.dueDate ? `<div><span>Due</span> <strong class="${e.overdue ? 'late' : ''}">${fdate(e.dueDate)}</strong></div>` : ''}</div>
      <div class="row-money">${e.reference ? `<div><span>Ref</span> <strong>${esc(e.reference)}</strong></div>` : ''}${job ? `<div><span>Job</span> <strong>${esc(job.customer)}</strong></div>` : ''}${e.recurring && e.recurring !== 'None' ? `<div><span>Repeats</span> <strong>${esc(e.recurring)}</strong></div>` : ''}</div>
      ${e.payments.length ? `<details class="hist-box"><summary>Payments (${e.payments.length})</summary>${e.payments.map((p, i) => `<div class="mini-row"><span>${fdate(p.date)} · ${esc(p.method || '–')}${p.reference ? ' · ' + esc(p.reference) : ''}<br><small class="muted">${esc(p.voucherNo)}</small></span><span><strong>${usd(p.amount)}</strong> <button class="btn btn-line btn-sm" data-act="pdf" data-kind="voucher" data-id="${esc(e.id)}" data-i="${i}" data-mode="download">Voucher</button></span></div>`).join('')}</details>` : ''}
      ${e.notes ? `<div class="muted" style="font-size:13px">${esc(e.notes)}</div>` : ''}
      <div class="row-actions">${e.balance > 0 && !e.archived ? `<button class="btn btn-primary btn-sm" data-act="pay-exp" data-id="${esc(e.id)}">Record payment</button>` : ''}
        <button class="btn btn-line btn-sm" data-act="edit-exp" data-id="${esc(e.id)}">Edit</button>
        <button class="btn btn-line btn-sm" data-act="archive-exp" data-id="${esc(e.id)}" data-archived="${e.archived ? '0' : '1'}">${e.archived ? 'Restore' : 'Archive'}</button></div></article>`;
  }

  // ---------- settings ----------
  function settings() {
    const s = data.settings;
    const audit = data.audit.length ? data.audit.map((a) => `<li>${esc(new Date(a.at).toLocaleString('en-GB'))} · ${esc(a.action)}</li>`).join('') : '<li>No changes yet.</li>';
    return `<div class="two">
      <div class="card"><h2>Business profile</h2><p class="muted" style="font-size:13px">Printed on every invoice, receipt and voucher.</p>
        <form id="settingsForm" autocomplete="off"><div class="fields">
          ${field('Business name', 'businessName', s.businessName, { full: true })}${field('Tagline', 'tagline', s.tagline, { full: true })}
          ${field('Address', 'address', s.address, { full: true })}${field('Email', 'email', s.email)}${field('Phone', 'phone', s.phone)}
          ${field('Website', 'website', s.website)}${field('Tax / registration no.', 'taxId', s.taxId)}
          ${field('Renewal reminder window (days)', 'renewalWindowDays', s.renewalWindowDays, { type: 'number', extra: 'min="7" max="90"' })}
          ${area('Payment instructions (bank, mobile money…)', 'paymentInstructions', s.paymentInstructions)}${area('Invoice terms', 'invoiceTerms', s.invoiceTerms)}${field('Footer note', 'footerNote', s.footerNote, { full: true })}
        </div><button class="btn btn-primary" type="submit" style="margin-top:14px">Save profile</button></form></div>
      <div class="card"><h2>Back up &amp; move data</h2>
        <p class="muted">Everything lives here. Download a copy any time. Every change also keeps an automatic backup on the server.</p>
        <a class="btn btn-primary" href="${API}?action=export" download>Download backup (JSON)</a>
        <h3 style="margin:20px 0 4px;font-size:15px">Import</h3>
        <p class="muted" style="margin-top:0;font-size:13px">Load a Cyberville account file. If the books already have data you must confirm replacing it.</p>
        <input type="file" id="importFile" accept="application/json,.json">
        <label style="display:flex;gap:8px;align-items:center;font-weight:600"><input type="checkbox" id="importReplace" style="width:auto;min-height:0"> Replace existing data</label>
        <button class="btn btn-line" id="importBtn" style="margin-top:8px">Import file</button>
        <h3 style="margin:22px 0 4px;font-size:15px">Recent changes</h3><ul class="hist">${audit}</ul></div></div>`;
  }

  // ---------- panel events ----------
  const bind = (id, ev, fn) => { const el = $(id); if (el) el.addEventListener(ev, fn); };
  function keepFocusRender(id, key, value) {
    ui[key] = value; const el = $(id); const pos = el.selectionStart; render(); const n = $(id); n.focus(); try { n.setSelectionRange(pos, pos); } catch { /* ignore */ }
  }
  function bindPanel() {
    bind('range', 'change', (e) => { ui.range = e.target.value; render(); });
    bind('jobQ', 'input', (e) => keepFocusRender('jobQ', 'jobQ', e.target.value));
    bind('jobFilter', 'change', (e) => { ui.jobFilter = e.target.value; render(); });
    bind('jobService', 'change', (e) => { ui.jobService = e.target.value; render(); });
    bind('jobSort', 'change', (e) => { ui.jobSort = e.target.value; render(); });
    bind('renewQ', 'input', (e) => keepFocusRender('renewQ', 'renewQ', e.target.value));
    bind('renewFilter', 'change', (e) => { ui.renewFilter = e.target.value; render(); });
    bind('expQ', 'input', (e) => keepFocusRender('expQ', 'expQ', e.target.value));
    bind('expFilter', 'change', (e) => { ui.expFilter = e.target.value; render(); });
    bind('expCat', 'change', (e) => { ui.expCat = e.target.value; render(); });
    bind('importBtn', 'click', importFile);
    bind('settingsForm', 'submit', async (e) => {
      e.preventDefault();
      try { await api('settings-save', { method: 'POST', body: Object.fromEntries(new FormData(e.target).entries()) }); await refresh(); notice('Business profile saved'); }
      catch (err) { notice(err.message, true); }
    });
  }

  async function doPost(action, body, okMsg) {
    try { await api(action, { method: 'POST', body }); await refresh(); notice(okMsg); return true; }
    catch (err) { notice(err.message, true); return false; }
  }

  async function makePdf(kind, id, i, mode) {
    try {
      notice('Preparing PDF…');
      const payload = {};
      if (kind === 'invoice' || kind === 'receipt') {
        payload.job = data.jobs.find((j) => j.id === id);
        if (kind === 'receipt') payload.payment = payload.job.payments[i];
      } else if (kind === 'renewal-invoice' || kind === 'renewal-receipt') {
        payload.renewal = data.renewals.find((r) => r.jobId === id);
        payload.job = data.jobs.find((j) => j.id === id);
        if (kind === 'renewal-receipt') payload.cycle = payload.renewal.history[i];
      } else if (kind === 'voucher') {
        payload.expense = data.expenses.find((e) => e.id === id);
        payload.payment = payload.expense.payments[i];
      }
      await window.CVA_PDF[mode === 'print' ? 'print' : 'download'](kind, payload, data.settings);
      $('notice').hidden = true;
    } catch (err) { notice(err.message || 'Could not create the PDF', true); }
  }

  function onAct(e) {
    const b = e.target.closest('[data-act]'); if (!b || !data) return;
    const id = b.dataset.id, act = b.dataset.act;
    const job = id && data.jobs.find((j) => j.id === id), exp = id && data.expenses.find((x) => x.id === id);
    const ren = id && data.renewals.find((r) => r.jobId === id);
    const done = () => { if ($('dlg').open) $('dlg').close(); };
    const run = {
      'new-job': () => jobForm(), 'edit-job': () => jobForm(job), 'view-job': () => viewJob(id), 'pay-job': () => payForm('job', job),
      'archive-job': () => confirmAct(`${b.dataset.archived === '1' ? 'Archive' : 'Restore'} ${job.customer}?`, () => doPost('job-archive', { id, archived: b.dataset.archived === '1' }, 'Done')),
      'new-exp': () => expForm(), 'edit-exp': () => expForm(exp), 'pay-exp': () => payForm('exp', exp),
      'archive-exp': () => confirmAct(`${b.dataset.archived === '1' ? 'Archive' : 'Restore'} this expense?`, () => doPost('expense-archive', { id, archived: b.dataset.archived === '1' }, 'Done')),
      renew: () => renewForm(ren),
      'renew-undo': () => confirmAct('Undo the last recorded renewal?', () => doPost('renewal-undo', { id }, 'Renewal undone')),
      'remind-log': () => doPost('renewal-remind', { id }, 'Reminder logged'),
      remind: () => { api('renewal-remind', { method: 'POST', body: { id } }).then(refresh).catch(() => {}); },
      pdf: () => makePdf(b.dataset.kind, id, Number(b.dataset.i), b.dataset.mode),
    }[act];
    if (!run) return;
    if (act === 'remind') { run(); return; }
    if (['edit-job', 'pay-job', 'view-job', 'archive-job'].includes(act) && !['view-job'].includes(act)) done();
    run();
  }
  $('panel').addEventListener('click', onAct);
  $('dlg').addEventListener('click', onAct);

  // ---------- dialogs ----------
  const dlg = $('dlg');
  function showView(html) {
    dlg.className = 'dlg wide';
    dlg.innerHTML = `<div class="dlg-body">${html}<div class="dlg-actions"><button type="button" class="btn btn-primary" id="dClose">Close</button></div></div>`;
    $('dClose').onclick = () => dlg.close();
    if (!dlg.open) dlg.showModal();
  }
  function showDialog(html, onSubmit, { wide = false, ok = 'Save' } = {}) {
    dlg.className = 'dlg' + (wide ? ' wide' : '');
    dlg.innerHTML = `<form method="dialog" id="dForm" novalidate>${html}<p class="form-error" id="dErr" role="alert"></p>
      <div class="dlg-actions"><button type="button" class="btn btn-line" id="dCancel">Cancel</button><button type="submit" class="btn btn-primary" id="dOk">${esc(ok)}</button></div></form>`;
    $('dCancel').onclick = () => dlg.close();
    $('dForm').onsubmit = async (ev) => {
      ev.preventDefault();
      const form = $('dForm');
      if (!form.checkValidity()) { form.reportValidity(); return; }
      const okBtn = $('dOk'); okBtn.disabled = true; $('dErr').textContent = '';
      const fd = Object.fromEntries(new FormData(form).entries());
      try { await onSubmit(fd, form); dlg.close(); } catch (err) { $('dErr').textContent = err.message; } finally { okBtn.disabled = false; }
    };
    if (!dlg.open) dlg.showModal();
    const first = dlg.querySelector('input:not([type=hidden]),select,textarea'); if (first) first.focus();
  }

  function field(label, name, val = '', opts = {}) {
    const { type = 'text', full = false, req = false, extra = '', list = '' } = opts;
    return `<div class="${full ? 'full' : ''}"><label for="f_${name}">${esc(label)}${req ? ' *' : ''}</label><input id="f_${name}" name="${name}" type="${type}" value="${esc(val)}" ${req ? 'required' : ''} ${list ? `list="${list}"` : ''} ${extra}></div>`;
  }
  const area = (label, name, val = '') => `<div class="full"><label for="f_${name}">${esc(label)}</label><textarea id="f_${name}" name="${name}">${esc(val)}</textarea></div>`;
  const sel = (label, name, options, val, { full = false } = {}) => `<div class="${full ? 'full' : ''}"><label for="f_${name}">${esc(label)}</label><select id="f_${name}" name="${name}">${options.map((o) => { const [v, l] = Array.isArray(o) ? o : [o, o]; return `<option value="${esc(v)}" ${v === val ? 'selected' : ''}>${esc(l)}</option>`; }).join('')}</select></div>`;
  const money = (label, name, val = '', extra = '', opts = {}) => field(label, name, val === 0 ? '' : val, { type: 'number', extra: `min="0" step="0.01" inputmode="decimal" ${extra}`, ...opts });

  function itemRow(it = { description: '', qty: 1, unitPrice: '' }) {
    return `<div class="item-row"><input class="it-desc" placeholder="Description (e.g. Website design)" value="${esc(it.description)}" aria-label="Item description"><input class="it-qty" type="number" min="0.01" step="any" value="${esc(it.qty)}" aria-label="Quantity"><input class="it-price" type="number" min="0" step="0.01" inputmode="decimal" placeholder="Price" value="${esc(it.unitPrice === 0 ? '' : it.unitPrice)}" aria-label="Unit price"><span class="it-amt">$0.00</span><button type="button" class="btn btn-line btn-sm" data-del-item aria-label="Remove item">✕</button></div>`;
  }

  function recalc() {
    const form = $('dForm'); if (!form) return;
    let gross = 0;
    form.querySelectorAll('.item-row').forEach((r) => {
      const amt = (Number(r.querySelector('.it-qty').value) || 0) * (Number(r.querySelector('.it-price').value) || 0);
      r.querySelector('.it-amt').textContent = usd(amt); gross += amt;
    });
    const disc = Number(form.querySelector('[name=discount]')?.value) || 0;
    const set = (id, v) => { const el = $(id); if (el) el.textContent = v; };
    set('billGross', usd(gross)); set('billTotal', usd(Math.max(gross - disc, 0)));
    const exp = Number(form.querySelector('[name=expenses]')?.value) || 0;
    set('billProfit', usd(Math.max(gross - disc, 0) - exp));
  }
  dlg.addEventListener('input', recalc);
  dlg.addEventListener('click', (e) => {
    const form = $('dForm'); if (!form) return;
    if (e.target.closest('[data-add-item]')) { form.querySelector('#itemRows').insertAdjacentHTML('beforeend', itemRow()); recalc(); form.querySelector('.item-row:last-child .it-desc').focus(); }
    const del = e.target.closest('[data-del-item]');
    if (del) { const rows = form.querySelectorAll('.item-row'); if (rows.length > 1) { del.closest('.item-row').remove(); recalc(); } }
  });

  function jobForm(j) {
    const t = j || {};
    const items = (t.items && t.items.length ? t.items : [{ description: '', qty: 1, unitPrice: '' }]);
    const o = data.options;
    const services = o.services.includes(t.service) || !t.service ? o.services : [t.service, ...o.services];
    const rn = t.renewable || 'auto';
    showDialog(`<h2>${j ? 'Edit job' : 'New job'}</h2><p class="muted" style="margin:2px 0 6px">${j ? esc(j.id) + ' · ' + esc(j.invoiceNo) : 'The job and invoice numbers are assigned automatically.'} Fields marked * are required.</p>
      <fieldset class="fs"><legend>1 · Client</legend><div class="fields">
        ${field('Business / client name', 'customer', t.customer, { full: true, req: true })}
        ${field('Contact person', 'contactPerson', t.contactPerson)}${field('Business type', 'businessType', t.businessType, { extra: 'placeholder="e.g. Restaurant, School, Retail"' })}
        ${field('Phone / WhatsApp', 'contact', t.contact, { extra: 'inputmode="tel" placeholder="e.g. 211 9xx xxx xxx"' })}${field('Alternative phone', 'altContact', t.altContact, { extra: 'inputmode="tel"' })}
        ${field('Email', 'email', t.email, { type: 'email' })}${field('How did they find us?', 'source', t.source, { extra: 'placeholder="Referral, Facebook, walk-in…"' })}
        ${field('Address / location', 'address', t.address, { full: true })}
      </div></fieldset>
      <fieldset class="fs"><legend>2 · Project</legend><div class="fields">
        ${sel('Service category', 'service', services, t.service || 'POS')}${field('Short requirement', 'details', t.details, { extra: 'placeholder="e.g. Website and App"' })}
        ${area('Scope of work (printed on the invoice)', 'scope', t.scope)}
        ${field('Order date', 'orderDate', t.orderDate || data.today, { type: 'date', req: true })}${field('Target delivery date', 'targetDate', t.targetDate, { type: 'date' })}
        ${sel('Delivery status', 'status', ['Pending', 'In Progress', 'Delivered'], t.status || 'Pending')}${field('Delivered on', 'deliveryDate', t.deliveryDate, { type: 'date' })}
        ${sel('Priority', 'priority', o.priorities, t.priority || 'Normal')}
      </div></fieldset>
      <fieldset class="fs"><legend>3 · Billing</legend>
        <div class="items-head"><span>Description</span><span>Qty</span><span>Price</span><span>Amount</span><span></span></div>
        <div id="itemRows">${items.map(itemRow).join('')}</div>
        <button type="button" class="btn btn-line btn-sm" data-add-item style="margin:6px 0 10px">+ Add line item</button>
        <div class="fields">${money('Discount ($)', 'discount', t.discount || '')}${money('Project expenses / cost ($)', 'expenses', t.expenses ?? '')}</div>
        <div class="bill-sum"><div><span>Items</span><b id="billGross">$0.00</b></div><div><span>Invoice total</span><b id="billTotal">$0.00</b></div><div><span>Projected profit</span><b id="billProfit">$0.00</b></div></div>
        ${j ? `<p class="muted" style="font-size:13px;margin:8px 0 0">Payments are recorded from the job: ${usd(j.paid)} paid so far.</p>` : `<div class="fields" style="margin-top:6px"><div class="full"><label style="margin-top:4px">Deposit received now (optional)</label></div>${money('Amount ($)', 'initialPayment', '')}${field('Date received', 'initialDate', data.today, { type: 'date' })}${sel('Method', 'initialMethod', data.options.payMethods, 'Cash')}${field('Reference', 'initialReference', '', { extra: 'placeholder="Transaction ID"' })}</div>`}
      </fieldset>
      <fieldset class="fs"><legend>4 · Yearly renewal</legend><div class="fields">
        ${sel('Does this job renew yearly?', 'renewable', [['auto', 'Automatic (websites, apps, platforms)'], ['yes', 'Yes, always'], ['no', 'No renewal']], rn, { full: true })}
        ${money('Yearly renewal fee ($)', 'renewalFee', t.renewalFee || '', 'placeholder="Leave empty to use project expenses"')}${field('Domain', 'domain', t.domain, { extra: 'placeholder="example.com"' })}
        ${field('Hosting / platform', 'hosting', t.hosting)}${field('Renewal note', 'renewalNote', t.renewalNote)}
      </div></fieldset>
      <fieldset class="fs"><legend>5 · Notes</legend><div class="fields">${area('Internal notes (not printed)', 'notes', t.notes)}</div></fieldset>`,
    async (fd, form) => {
      const rows = [...form.querySelectorAll('.item-row')].map((r) => ({ description: r.querySelector('.it-desc').value, qty: r.querySelector('.it-qty').value, unitPrice: r.querySelector('.it-price').value }));
      const filled = rows.filter((r) => r.description.trim() || Number(r.unitPrice) > 0);
      if (!filled.length) throw new Error('Add at least one line item with a price');
      fd.items = filled;
      if (j) fd.id = j.id;
      await api('job-save', { method: 'POST', body: fd }); await refresh(); notice(j ? 'Job updated' : 'Job added');
    }, { wide: true });
    recalc();
  }

  function expForm(e) {
    const t = e || {}, o = data.options;
    const cats = [...new Set([...o.expenseCategories, ...data.expenses.map((x) => x.category)])];
    showDialog(`<h2>${e ? 'Edit expense' : 'New expense'}</h2><p class="muted" style="margin:2px 0 6px">${e ? esc(e.id) : 'The expense number is assigned automatically.'}</p>
      <datalist id="catList">${cats.map((c) => `<option value="${esc(c)}">`).join('')}</datalist>
      <div class="fields">
        ${field('Paid to (recipient / vendor)', 'recipient', t.recipient, { full: true, req: true })}
        ${field('Category', 'category', t.category || '', { list: 'catList', extra: 'placeholder="Choose or type"' })}${field('Invoice / reference no.', 'reference', t.reference)}
        ${area('Particulars (what was it for?)', 'particulars', t.particulars)}
        ${field('Expense date', 'date', t.date || data.today, { type: 'date', req: true })}${field('Payment due date', 'dueDate', t.dueDate, { type: 'date' })}
        ${money('Total cost ($)', 'total', t.total ?? '', 'required')}${sel('Preferred payment method', 'method', [['', 'Not set'], ...data.options.payMethods], t.method || '')}
        ${sel('Linked job (optional)', 'jobId', [['', 'Not linked to a job'], ...data.jobs.filter((j) => !j.archived).map((j) => [j.id, `${j.customer} (${j.id})`])], t.jobId || '', { full: true })}
        ${sel('Repeats', 'recurring', o.recurring, t.recurring || 'None')}<div></div>
        ${e ? '' : `<div class="full"><label style="margin-top:6px">Paid already (optional)</label></div>${money('Amount ($)', 'initialPayment', '')}${sel('Method', 'initialMethod', o.payMethods, 'Cash')}${field('Payment reference', 'initialReference', '')}`}
        ${area('Notes', 'notes', t.notes)}
      </div>`, async (fd) => {
      if (e) fd.id = e.id;
      await api('expense-save', { method: 'POST', body: fd }); await refresh(); notice(e ? 'Expense updated' : 'Expense added');
    }, { wide: true });
  }

  function payForm(kind, item) {
    showDialog(`<h2>Record payment</h2><p class="muted" style="margin:2px 0 8px">${esc(kind === 'job' ? item.customer : item.recipient)} · balance ${usd(item.balance)}</p><div class="fields">
      ${money('Amount ($)', 'amount', item.balance, `required min="0.01" max="${item.balance}"`)}${field('Date', 'date', data.today, { type: 'date', req: true })}
      ${sel('Method', 'method', data.options.payMethods, 'Cash')}${field('Reference', 'reference', '', { extra: 'placeholder="Transaction ID / cheque no."' })}
      ${field('Note', 'note', '', { full: true })}</div>`, async (fd) => {
      fd.id = item.id;
      await api(kind === 'job' ? 'job-payment' : 'expense-payment', { method: 'POST', body: fd }); await refresh(); notice(kind === 'job' ? 'Payment recorded. A receipt is ready in the job.' : 'Payment recorded');
    });
  }

  function renewForm(r) {
    showDialog(`<h2>Mark renewed</h2><p class="muted" style="margin:2px 0 8px">${esc(r.customer)} · was due ${fdate(r.dueDate)}. The next renewal moves one year ahead.</p><div class="fields">
      ${money('Amount received ($)', 'amount', r.fee, 'required')}${field('Date received', 'date', data.today, { type: 'date', req: true })}
      ${sel('Method', 'method', data.options.payMethods, 'Cash')}${field('Reference', 'reference', '')}${field('Note', 'note', '', { full: true })}</div>`, async (fd) => {
      fd.id = r.jobId;
      await api('renewal-pay', { method: 'POST', body: fd }); await refresh(); notice('Renewal recorded. A receipt is ready under past renewals.');
    });
  }

  function confirmAct(message, fn) {
    showDialog(`<h2>Please confirm</h2><p>${esc(message)}</p>`, async () => { await fn(); }, { ok: 'Confirm' });
  }

  async function importFile() {
    const f = $('importFile').files[0];
    if (!f) return notice('Choose a file first', true);
    if (f.size > 5 * 1024 * 1024) return notice('That file is too large', true);
    let parsed;
    try { parsed = JSON.parse(await f.text()); } catch { return notice('That is not a valid JSON file', true); }
    try { const r = await api('import', { method: 'POST', body: { data: parsed, replace: $('importReplace').checked } }); await refresh(); notice(`Imported ${r.jobs} jobs and ${r.expenses} expenses`); }
    catch (err) { notice(err.message, true); }
  }

  boot();
})();
