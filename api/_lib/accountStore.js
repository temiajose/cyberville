'use strict';

/**
 * Cyberville /account — storage + accounting rules.
 *
 * Storage: one JSON document in a Redis-compatible REST store (Upstash / Vercel KV).
 *   KV_REST_API_URL + KV_REST_API_TOKEN  (or UPSTASH_REDIS_REST_URL + UPSTASH_REDIS_REST_TOKEN)
 * Local testing: ACCOUNT_DEV_STORE=file keeps the data in .data/account.json (git-ignored).
 *
 * Every write also pushes a snapshot to a backup list (last 30), and nothing is ever hard-deleted:
 * jobs and expenses are archived instead.
 */

const fs = require('fs');
const path = require('path');

const DOC_KEY = 'cv:account:v1';
const BACKUP_KEY = 'cv:account:v1:backups';
const BACKUP_KEEP = 30;
const TZ = 'Africa/Juba';

const RENEWAL_RE = /\b(web|website|websites|app|apps|application|applications|platform)\b/i;

// ---------- storage ----------
function restConfig() {
  const url = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL || '';
  const token = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN || '';
  return url && token ? { url: url.replace(/\/+$/, ''), token } : null;
}

async function redis(cmd) {
  const cfg = restConfig();
  const res = await fetch(cfg.url, {
    method: 'POST',
    headers: { Authorization: `Bearer ${cfg.token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(cmd),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.error) throw new Error(`store error: ${data.error || res.status}`);
  return data.result;
}

const devFile = () => path.join(process.cwd(), '.data', 'account.json');

// Cloudflare Durable Object storage: the Worker sets globalThis.__ACCOUNT_DO = ctx.storage
const doStorage = () => globalThis.__ACCOUNT_DO || null;

function storageMode() {
  if (doStorage()) return 'durable';
  if (process.env.ACCOUNT_DEV_STORE === 'file') return 'file';
  return restConfig() ? 'redis' : 'none';
}

function emptyState() {
  return { version: 0, updatedAt: null, jobs: [], expenses: [], renewals: {}, reminders: {}, settings: {}, audit: [] };
}

async function loadState() {
  const mode = storageMode();
  if (mode === 'none') {
    const e = new Error('Storage is not configured');
    e.status = 503;
    throw e;
  }
  if (mode === 'file') {
    try { return JSON.parse(fs.readFileSync(devFile(), 'utf8')); } catch { return emptyState(); }
  }
  const raw = mode === 'durable' ? await doStorage().get(DOC_KEY) : await redis(['GET', DOC_KEY]);
  if (!raw) return emptyState();
  const state = JSON.parse(raw);
  return { ...emptyState(), ...state };
}

async function saveState(state, label) {
  state.version = (state.version || 0) + 1;
  state.updatedAt = new Date().toISOString();
  state.audit = [{ at: state.updatedAt, action: label }, ...(state.audit || [])].slice(0, 300);
  const json = JSON.stringify(state);
  if (storageMode() === 'file') {
    fs.mkdirSync(path.dirname(devFile()), { recursive: true });
    fs.writeFileSync(devFile(), json);
    return state;
  }
  if (storageMode() === 'durable') {
    const st = doStorage();
    const backups = ((await st.get(BACKUP_KEY)) || []);
    backups.unshift(json);
    await st.put({ [DOC_KEY]: json, [BACKUP_KEY]: backups.slice(0, BACKUP_KEEP) });
    return state;
  }
  await redis(['SET', DOC_KEY, json]);
  await redis(['LPUSH', BACKUP_KEY, json]);
  await redis(['LTRIM', BACKUP_KEY, 0, BACKUP_KEEP - 1]);
  return state;
}

// serialise writes inside one function instance
let chain = Promise.resolve();
function mutate(label, fn) {
  const run = chain.then(async () => {
    const state = await loadState();
    const result = await fn(state);
    await saveState(state, label);
    return result;
  });
  chain = run.catch(() => {});
  return run;
}

// ---------- helpers ----------
class ValidationError extends Error {
  constructor(message) { super(message); this.status = 400; this.expose = true; }
}

const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;

function money(value, field, { required = false } = {}) {
  if (value === '' || value === null || value === undefined) {
    if (required) throw new ValidationError(`${field} is required`);
    return 0;
  }
  const n = Number(String(value).replace(/[$,\s]/g, ''));
  if (!Number.isFinite(n) || n < 0 || n > 1e9) throw new ValidationError(`${field} must be a positive amount`);
  return round2(n);
}

function text(value, max = 200) {
  return String(value ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}

function isoDate(value, field, { required = false } = {}) {
  const v = String(value ?? '').trim();
  if (!v) {
    if (required) throw new ValidationError(`${field} is required`);
    return '';
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v) || Number.isNaN(Date.parse(`${v}T00:00:00Z`))) {
    throw new ValidationError(`${field} must be a valid date`);
  }
  return v;
}

function todayISO() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date());
}

function daysBetween(fromISO, toISO) {
  return Math.round((Date.parse(`${toISO}T00:00:00Z`) - Date.parse(`${fromISO}T00:00:00Z`)) / 86400000);
}

function addYears(iso, years) {
  const d = new Date(`${iso}T00:00:00Z`);
  const month = d.getUTCMonth();
  d.setUTCFullYear(d.getUTCFullYear() + years);
  if (d.getUTCMonth() !== month) d.setUTCDate(0); // 29 Feb → 28 Feb
  return d.toISOString().slice(0, 10);
}

function addDays(iso, days) {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function nextId(prefix, existing) {
  const nums = existing.map((id) => parseInt(String(id).split('-').pop(), 10)).filter(Number.isFinite);
  const n = (nums.length ? Math.max(...nums) : 0) + 1;
  return `${prefix}-${String(n).padStart(3, '0')}`;
}

// ---------- accounting rules (match the Google Sheets they replace) ----------
const SERVICES = ['POS', 'Web Development', 'Web & POS Development', 'Mobile App', 'Accounting / ERP', 'CCTV', 'IT Infrastructure', 'Cybersecurity', 'Branding & Graphics', 'Maintenance & Support', 'Other'];
const EXPENSE_CATEGORIES = ['Legal & Professional', 'Hosting & Domains', 'Software & Subscriptions', 'Hardware & Equipment', 'Marketing & Ads', 'Salaries & Contractors', 'Transport & Travel', 'Rent & Utilities', 'Data & Airtime', 'Taxes & Fees', 'General'];
const PAY_METHODS = ['Cash', 'Bank transfer', 'Mobile money', 'Card', 'Other'];
const PRIORITIES = ['Normal', 'High', 'Urgent'];
const RECURRING = ['None', 'Monthly', 'Quarterly', 'Yearly'];

const serialOf = (id) => String(id).replace(/^[A-Z]+-/, '');

function jobItems(job) {
  if (Array.isArray(job.items) && job.items.length) return job.items;
  const amount = round2((job.billed || 0) + (job.discount || 0));
  return [{ description: job.details || job.service || 'Services', qty: 1, unitPrice: amount }];
}

function jobView(job) {
  const payments = (job.payments || []).map((p, i) => ({ ...p, receiptNo: `RCT-${serialOf(job.id)}-${i + 1}` }));
  const paid = round2(payments.reduce((s, p) => s + p.amount, 0));
  const billed = round2(job.billed || 0);
  const balance = round2(Math.max(billed - paid, 0));
  const expenses = round2(job.expenses || 0);
  const projectedProfit = round2(billed - expenses);
  const realizedProfit = billed > 0 ? round2(projectedProfit * Math.min(paid / billed, 1)) : 0;
  const paymentStatus = billed > 0 && balance === 0 ? 'Paid' : paid > 0 ? 'Partial' : 'Unpaid';
  const margin = billed > 0 ? round2((projectedProfit / billed) * 100) : 0;
  return {
    ...job, payments, paid, billed, balance, expenses, projectedProfit, realizedProfit, paymentStatus, margin,
    items: jobItems(job), invoiceNo: `INV-${serialOf(job.id)}`,
    discount: round2(job.discount || 0),
  };
}

function isRenewable(job) {
  if (job.renewable === 'no') return false;
  if (!job.orderDate) return false;
  if (job.renewable === 'yes') return true;
  return RENEWAL_RE.test(`${job.service} ${job.details}`);
}

function renewalView(job, renewals, reminders, today, win = 30) {
  if (!isRenewable(job)) return null;
  const cycles = (renewals[job.id] || []).map((c, i) => ({ ...c, receiptNo: `RNW-${serialOf(job.id)}-${i + 1}` }));
  const dueDate = addYears(job.orderDate, cycles.length + 1);
  const tellFrom = addDays(dueDate, -win);
  const daysLeft = daysBetween(today, dueDate);
  let status = 'Upcoming';
  if (daysLeft < 0) status = 'Overdue';
  else if (today >= tellFrom) status = 'Contact now';
  else if (daysLeft <= 60) status = 'Coming up';
  const fee = round2(job.renewalFee > 0 ? job.renewalFee : job.expenses || 0);
  const rem = (reminders || {})[job.id] || null;
  return {
    jobId: job.id, customer: job.customer, contactPerson: job.contactPerson || '', service: job.service, details: job.details,
    contact: job.contact, email: job.email || '', orderDate: job.orderDate, deliveryStatus: job.status,
    domain: job.domain || '', hosting: job.hosting || '', renewalNote: job.renewalNote || '',
    fee, dueDate, tellFrom, daysLeft, status, renewedCount: cycles.length, history: cycles,
    lifetimeRenewals: round2(cycles.reduce((s, c) => s + c.amount, 0)),
    lastReminded: rem ? rem.date : '', reminderCount: rem ? rem.count : 0,
    invoiceNo: `INV-${serialOf(job.id)}-R${cycles.length + 1}`,
  };
}

function expenseView(e, today) {
  const payments = (e.payments || []).map((p, i) => ({ ...p, voucherNo: `PV-${serialOf(e.id)}-${i + 1}` }));
  const paid = round2(payments.reduce((s, p) => s + p.amount, 0));
  const total = round2(e.total || 0);
  const balance = round2(Math.max(total - paid, 0));
  const status = total > 0 && balance === 0 ? 'Settled' : paid > 0 ? 'Partial' : 'Unpaid';
  const overdue = balance > 0 && e.dueDate && e.dueDate < today;
  return { ...e, payments, total, paid, balance, status, overdue: Boolean(overdue), daysOverdue: overdue ? daysBetween(e.dueDate, today) : 0 };
}

function linreg(ys) {
  const n = ys.length;
  if (n < 2) return { slope: 0, intercept: ys[0] || 0, fit: ys.slice() };
  const xs = ys.map((_, i) => i);
  const mx = xs.reduce((a, b) => a + b, 0) / n;
  const my = ys.reduce((a, b) => a + b, 0) / n;
  let num = 0, den = 0;
  xs.forEach((x, i) => { num += (x - mx) * (ys[i] - my); den += (x - mx) ** 2; });
  const slope = den ? num / den : 0;
  const intercept = my - slope * mx;
  return { slope: round2(slope), intercept: round2(intercept), fit: xs.map((x) => round2(intercept + slope * x)) };
}

function movingAvg(ys, w = 3) {
  return ys.map((_, i) => {
    const part = ys.slice(Math.max(0, i - w + 1), i + 1);
    return round2(part.reduce((a, b) => a + b, 0) / part.length);
  });
}

function monthRange(from, to) {
  const out = [];
  let [y, m] = from.split('-').map(Number);
  const [ty, tm] = to.split('-').map(Number);
  while (y < ty || (y === ty && m <= tm)) {
    out.push(`${y}-${String(m).padStart(2, '0')}`);
    m += 1; if (m > 12) { m = 1; y += 1; }
  }
  return out;
}

function nextMonths(from, count) {
  const out = [];
  let [y, m] = from.split('-').map(Number);
  for (let i = 0; i < count; i++) { m += 1; if (m > 12) { m = 1; y += 1; } out.push(`${y}-${String(m).padStart(2, '0')}`); }
  return out;
}

function buildAnalytics({ today, jobs, expenses, renewals, state }) {
  const dates = [];
  jobs.forEach((j) => { if (j.orderDate) dates.push(j.orderDate); (j.payments || []).forEach((p) => p.date && dates.push(p.date)); });
  expenses.forEach((e) => { if (e.date) dates.push(e.date); (e.payments || []).forEach((p) => p.date && dates.push(p.date)); });
  for (const list of Object.values(state.renewals || {})) for (const c of list) if (c.paidOn) dates.push(c.paidOn);
  const curMonth = today.slice(0, 7);
  const first = dates.length ? dates.sort()[0].slice(0, 7) : curMonth;
  const months = monthRange(first > curMonth ? curMonth : first, curMonth);
  const idx = Object.fromEntries(months.map((m, i) => [m, i]));
  const z = () => months.map(() => 0);
  const invoiced = z(), jobCash = z(), renewalIn = z(), costShare = z(), opPaid = z(), projectCostBilled = z(), opBilled = z();
  for (const j of jobs) {
    const ob = idx[(j.orderDate || '').slice(0, 7)];
    if (ob !== undefined) { invoiced[ob] += j.billed; projectCostBilled[ob] += j.expenses; }
    const ratio = j.billed > 0 ? Math.min(1, j.expenses / j.billed) : 0;
    for (const p of j.payments) {
      const k = idx[(p.date || '').slice(0, 7)];
      if (k !== undefined) { jobCash[k] += p.amount; costShare[k] += p.amount * ratio; }
    }
  }
  for (const e of expenses) {
    const k = idx[(e.date || '').slice(0, 7)]; if (k !== undefined) opBilled[k] += e.total;
    for (const p of e.payments || []) { const q = idx[(p.date || '').slice(0, 7)]; if (q !== undefined) opPaid[q] += p.amount; }
  }
  for (const list of Object.values(state.renewals || {})) for (const c of list) { const k = idx[(c.paidOn || '').slice(0, 7)]; if (k !== undefined) renewalIn[k] += c.amount; }
  const revenue = months.map((_, i) => round2(jobCash[i] + renewalIn[i]));
  const profit = months.map((_, i) => round2(jobCash[i] - costShare[i] + renewalIn[i] - opPaid[i]));
  let ci = 0, cc = 0; // outstanding at month end = invoiced to date - job cash to date
  const outside = months.map((_, i) => { ci += invoiced[i]; cc += jobCash[i]; return round2(Math.max(ci - cc, 0)); });
  const cum = (arr) => { let t = 0; return arr.map((v) => (t = round2(t + v))); };
  const r2 = (a) => a.map(round2);
  const series = {
    months, invoiced: r2(invoiced), revenue, jobCash: r2(jobCash), renewalIn: r2(renewalIn), costShare: r2(costShare), opPaid: r2(opPaid),
    profit, outside, projectCostBilled: r2(projectCostBilled), opBilled: r2(opBilled),
    cumInvoiced: cum(invoiced), cumRevenue: cum(revenue), cumProfit: cum(profit),
  };

  const sum = (arr, f) => round2(arr.reduce((s, x) => s + f(x), 0));
  const billedTotal = sum(jobs, (j) => j.billed);
  const paidTotal = sum(jobs, (j) => j.paid);
  const projectedProfit = sum(jobs, (j) => j.projectedProfit);
  const realizedProfit = sum(jobs, (j) => j.realizedProfit);
  const renewalCollected = round2(renewalIn.reduce((a, b) => a + b, 0));
  const opDisbursed = sum(expenses, (e) => e.paid);
  const opPayables = sum(expenses, (e) => e.balance);
  const actualRevenue = round2(paidTotal + renewalCollected);
  const actualProfit = round2(realizedProfit + renewalCollected - opDisbursed);
  const outsideNow = sum(jobs, (j) => j.balance);
  const profitOutside = round2(projectedProfit - realizedProfit);
  const renewalsDue90 = sum(renewals.filter((r) => r.daysLeft >= 0 && r.daysLeft <= 90), (r) => r.fee);
  const renewalsOverdue = sum(renewals.filter((r) => r.daysLeft < 0), (r) => r.fee);

  // average days from order to payment (weighted by amount)
  let wDays = 0, wAmt = 0;
  for (const j of jobs) for (const p of j.payments) { if (j.orderDate && p.date) { wDays += Math.max(0, daysBetween(j.orderDate, p.date)) * p.amount; wAmt += p.amount; } }
  const avgDaysToPay = wAmt ? Math.round(wDays / wAmt) : null;

  // clients
  const cl = {};
  for (const j of jobs) {
    const k = j.customer;
    cl[k] = cl[k] || { customer: k, jobs: 0, billed: 0, paid: 0, balance: 0, profit: 0, actualProfit: 0 };
    cl[k].jobs += 1; cl[k].billed = round2(cl[k].billed + j.billed); cl[k].paid = round2(cl[k].paid + j.paid);
    cl[k].balance = round2(cl[k].balance + j.balance); cl[k].profit = round2(cl[k].profit + j.projectedProfit); cl[k].actualProfit = round2(cl[k].actualProfit + j.realizedProfit);
  }
  const allClients = Object.values(cl);
  const topClients = allClients.slice().sort((a, b) => b.paid - a.paid).slice(0, 8);
  const topShare = paidTotal && topClients.length ? round2((topClients[0].paid / paidTotal) * 100) : 0;
  const owingClients = allClients.filter((c) => c.balance > 0).sort((a, b) => b.balance - a.balance);

  // receivable aging
  const aging = { current: 0, d31: 0, d61: 0, d90: 0 };
  const agingJobs = [];
  for (const j of jobs) {
    if (j.balance <= 0) continue;
    const base = j.deliveryDate || j.orderDate; const age = base ? daysBetween(base, today) : 0;
    const key = age <= 30 ? 'current' : age <= 60 ? 'd31' : age <= 90 ? 'd61' : 'd90';
    aging[key] = round2(aging[key] + j.balance);
    agingJobs.push({ id: j.id, customer: j.customer, balance: j.balance, age, service: j.service, status: j.status });
  }
  agingJobs.sort((a, b) => b.age - a.age);

  // service profitability (actual = what has really been earned so far)
  const sv = {};
  for (const j of jobs) {
    const k = j.service || 'Other';
    sv[k] = sv[k] || { service: k, jobs: 0, billed: 0, paid: 0, outside: 0, cost: 0, actualProfit: 0 };
    sv[k].jobs += 1; sv[k].billed = round2(sv[k].billed + j.billed); sv[k].paid = round2(sv[k].paid + j.paid); sv[k].outside = round2(sv[k].outside + j.balance);
    sv[k].cost = round2(sv[k].cost + j.expenses); sv[k].actualProfit = round2(sv[k].actualProfit + j.realizedProfit);
  }
  const services = Object.values(sv).map((x) => ({ ...x, profit: round2(x.billed - x.cost), margin: x.billed ? round2(((x.billed - x.cost) / x.billed) * 100) : 0 })).sort((a, b) => b.paid - a.paid);

  // payment methods (jobs + renewals)
  const pm = {};
  for (const j of jobs) for (const p of j.payments) { const k = p.method || 'Unspecified'; pm[k] = round2((pm[k] || 0) + p.amount); }
  for (const list of Object.values(state.renewals || {})) for (const c of list) { const k = c.method || 'Unspecified'; pm[k] = round2((pm[k] || 0) + c.amount); }
  const methods = Object.entries(pm).map(([method, amount]) => ({ method, amount })).sort((a, b) => b.amount - a.amount);

  // business types / sources (jobs billed)
  const group = (key) => { const m = {}; for (const j of jobs) { const k = (j[key] || '').trim() || 'Not set'; m[k] = m[k] || { label: k, jobs: 0, paid: 0 }; m[k].jobs += 1; m[k].paid = round2(m[k].paid + j.paid); } return Object.values(m).sort((a, b) => b.paid - a.paid); };
  const sources = group('source');

  // expenses
  const ec = {};
  for (const e of expenses) { ec[e.category] = ec[e.category] || { category: e.category, total: 0, paid: 0, count: 0 }; ec[e.category].total = round2(ec[e.category].total + e.total); ec[e.category].paid = round2(ec[e.category].paid + e.paid); ec[e.category].count += 1; }
  const expenseCategories = Object.values(ec).sort((a, b) => b.total - a.total);
  const payAging = { notDue: 0, d30: 0, d60: 0, d60plus: 0, noDate: 0 };
  for (const e of expenses) {
    if (e.balance <= 0) continue;
    if (!e.dueDate) payAging.noDate = round2(payAging.noDate + e.balance);
    else if (!e.overdue) payAging.notDue = round2(payAging.notDue + e.balance);
    else if (e.daysOverdue <= 30) payAging.d30 = round2(payAging.d30 + e.balance);
    else if (e.daysOverdue <= 60) payAging.d60 = round2(payAging.d60 + e.balance);
    else payAging.d60plus = round2(payAging.d60plus + e.balance);
  }

  // renewals due next 12 months (used by the Renewals tab)
  const fm = nextMonths(curMonth, 12); fm.unshift(curMonth);
  const renewalForecast = fm.map((m) => ({ month: m, amount: 0, count: 0 }));
  let overdueAmount = 0;
  for (const r of renewals) {
    const m = r.dueDate.slice(0, 7);
    const slot = renewalForecast.find((x) => x.month === m);
    if (slot) { slot.amount = round2(slot.amount + r.fee); slot.count += 1; }
    else if (r.daysLeft < 0) overdueAmount = round2(overdueAmount + r.fee);
  }

  const delivered = jobs.filter((j) => j.status === 'Delivered');
  const summary = {
    invoiced: billedTotal, actualRevenue, jobCash: paidTotal, renewalCollected,
    costOfSales: round2(paidTotal - realizedProfit), realizedProfit, opDisbursed, actualProfit,
    outside: outsideNow, profitOutside, projectedProfit, opPayables,
    renewalsDue90, renewalsOverdue, avgDaysToPay,
    actualMargin: actualRevenue ? round2((actualProfit / actualRevenue) * 100) : 0,
    collectionRate: billedTotal ? round2((paidTotal / billedTotal) * 100) : 0,
    outsideShare: billedTotal ? round2((outsideNow / billedTotal) * 100) : 0,
  };
  return {
    series, summary,
    kpis: {
      avgJobValue: jobs.length ? round2(billedTotal / jobs.length) : 0,
      collectionRate: summary.collectionRate,
      grossMargin: billedTotal ? round2(((billedTotal - sum(jobs, (j) => j.expenses)) / billedTotal) * 100) : 0,
      deliveredRate: jobs.length ? round2((delivered.length / jobs.length) * 100) : 0,
      topClientShare: topShare, jobCount: jobs.length, clientCount: allClients.length,
      renewalRevenueLifetime: renewalCollected,
    },
    topClients, owingClients, aging, agingJobs: agingJobs.slice(0, 10), services, methods, sources, expenseCategories, payAging,
    renewalForecast, renewalOverdueAmount: overdueAmount,
  };
}

function compute(state) {
  const today = todayISO();
  const allJobs = (state.jobs || []).map(jobView);
  const jobs = allJobs.filter((j) => !j.archived);
  const expenses = (state.expenses || []).map((e) => expenseView(e, today));
  const liveExpenses = expenses.filter((e) => !e.archived);
  const win = Math.min(90, Math.max(7, Number((state.settings || {}).renewalWindowDays) || 30));
  const renewals = jobs
    .map((j) => renewalView(j, state.renewals || {}, state.reminders || {}, today, win))
    .filter(Boolean)
    .sort((a, b) => a.daysLeft - b.daysLeft);

  const sum = (arr, f) => round2(arr.reduce((s, x) => s + f(x), 0));
  const totals = {
    invoiced: sum(jobs, (j) => j.billed),
    collected: sum(jobs, (j) => j.paid),
    receivables: sum(jobs, (j) => j.balance),
    projectExpenses: sum(jobs, (j) => j.expenses),
    projectedProfit: sum(jobs, (j) => j.projectedProfit),
    realizedProfit: sum(jobs, (j) => j.realizedProfit),
    activeProjects: jobs.filter((j) => j.status === 'In Progress').length,
    pendingProjects: jobs.filter((j) => j.status === 'Pending').length,
    completed: jobs.filter((j) => j.status === 'Delivered').length,
    opCommitted: sum(liveExpenses, (e) => e.total),
    opDisbursed: sum(liveExpenses, (e) => e.paid),
    opPayables: sum(liveExpenses, (e) => e.balance),
    renewalsTracked: renewals.length,
    renewalsYearly: sum(renewals, (r) => r.fee),
  };
  totals.netAfterOperating = round2(totals.realizedProfit - totals.opDisbursed);

  const cat = {};
  for (const j of jobs) {
    const k = j.service || 'Other';
    cat[k] = cat[k] || { service: k, jobs: 0, invoiced: 0, collected: 0 };
    cat[k].jobs += 1;
    cat[k].invoiced = round2(cat[k].invoiced + j.billed);
    cat[k].collected = round2(cat[k].collected + j.paid);
  }
  const byCategory = Object.values(cat).sort((a, b) => b.invoiced - a.invoiced);

  const alerts = [];
  for (const r of renewals) {
    if (r.status === 'Overdue') alerts.push({ level: 'danger', kind: 'renewal', title: `${r.customer}: renewal overdue by ${-r.daysLeft} day${r.daysLeft === -1 ? '' : 's'}`, detail: `Due ${r.dueDate} · $${r.fee.toFixed(2)}`, jobId: r.jobId });
  }
  for (const r of renewals) {
    if (r.status === 'Contact now') alerts.push({ level: 'warn', kind: 'renewal', title: `Contact ${r.customer} about renewal`, detail: `Due ${r.dueDate} (${r.daysLeft} days) · $${r.fee.toFixed(2)}${r.lastReminded ? ` · last reminded ${r.lastReminded}` : ''}`, jobId: r.jobId });
  }
  for (const j of jobs) {
    if (j.status === 'Delivered' && j.balance > 0) alerts.push({ level: 'danger', kind: 'payment', title: `${j.customer} still owes $${j.balance.toFixed(2)} on a delivered job`, detail: j.id, jobId: j.id });
  }
  for (const j of jobs) {
    if (j.status !== 'Delivered' && j.targetDate && j.targetDate < today) alerts.push({ level: 'warn', kind: 'delivery', title: `${j.customer}: past target date (${j.targetDate})`, detail: `${j.id} · ${j.status}`, jobId: j.id });
  }
  for (const e of liveExpenses) {
    if (e.balance > 0) alerts.push({ level: e.overdue ? 'danger' : 'info', kind: 'payable', title: `${e.overdue ? 'Overdue payable' : 'Payable'}: $${e.balance.toFixed(2)} to ${e.recipient}`, detail: `${e.id} · ${e.particulars}${e.dueDate ? ` · due ${e.dueDate}` : ''}` });
  }
  for (const r of renewals) {
    if (r.status === 'Coming up') alerts.push({ level: 'info', kind: 'renewal', title: `${r.customer}: renewal in ${r.daysLeft} days`, detail: `Due ${r.dueDate} · $${r.fee.toFixed(2)}`, jobId: r.jobId });
  }
  const order = { danger: 0, warn: 1, info: 2 };
  alerts.sort((a, b) => order[a.level] - order[b.level]);

  const settings = { ...defaultSettings(), ...(state.settings || {}) };
  const analytics = buildAnalytics({ today, jobs, expenses: liveExpenses, renewals, state });
  return {
    today, totals, jobs: allJobs, renewals, expenses, byCategory, alerts, analytics, settings,
    options: { services: SERVICES, expenseCategories: EXPENSE_CATEGORIES, payMethods: PAY_METHODS, priorities: PRIORITIES, recurring: RECURRING },
    audit: (state.audit || []).slice(0, 60), version: state.version, updatedAt: state.updatedAt,
  };
}

function defaultSettings() {
  return {
    businessName: 'Cyberville Tech', tagline: 'Websites, software & IT solutions', address: 'Juba, South Sudan',
    email: 'enquires@cyberville.tech', phone: '', website: 'cyberville.tech', taxId: '',
    paymentInstructions: '', invoiceTerms: 'Payment is due within 14 days of the invoice date unless agreed otherwise.',
    footerNote: 'Thank you for your business.', currency: 'USD', renewalWindowDays: 30,
  };
}

// ---------- validation of records ----------
const STATUSES = ['Pending', 'In Progress', 'Delivered'];
const pick = (v, list, dflt) => (list.includes(v) ? v : dflt);

function cleanItems(input) {
  const raw = Array.isArray(input) ? input : [];
  const items = raw.map((it) => ({
    description: text(it.description, 200),
    qty: (() => { const q = Number(it.qty); if (!Number.isFinite(q) || q <= 0 || q > 1e6) throw new ValidationError('Item quantity must be above zero'); return round2(q); })(),
    unitPrice: money(it.unitPrice, 'Item price'),
  })).filter((it) => it.description || it.unitPrice > 0);
  if (items.length > 40) throw new ValidationError('Too many line items');
  items.forEach((it) => { if (!it.description) throw new ValidationError('Every line item needs a description'); });
  return items;
}

function cleanJob(input, existing) {
  const customer = text(input.customer, 120);
  if (!customer) throw new ValidationError('Customer name is required');
  const status = STATUSES.includes(input.status) ? input.status : 'Pending';
  const items = cleanItems(input.items);
  const discount = money(input.discount, 'Discount');
  let billed;
  if (items.length) {
    const gross = round2(items.reduce((s, it) => s + it.qty * it.unitPrice, 0));
    if (discount > gross) throw new ValidationError('Discount cannot be more than the items total');
    billed = round2(gross - discount);
  } else {
    billed = money(input.billed, 'Total billed', { required: true });
  }
  const orderDate = isoDate(input.orderDate, 'Order date', { required: true });
  const targetDate = isoDate(input.targetDate, 'Target date');
  const deliveryDate = isoDate(input.deliveryDate, 'Delivery date');
  if (targetDate && targetDate < orderDate) throw new ValidationError('Target date cannot be before the order date');
  if (status === 'Delivered' && !deliveryDate) { /* allowed: delivery date can be filled later */ }
  return {
    id: existing?.id,
    customer,
    contactPerson: text(input.contactPerson, 120),
    contact: text(input.contact, 60),
    altContact: text(input.altContact, 60),
    email: text(input.email, 120),
    address: text(input.address, 200),
    businessType: text(input.businessType, 80),
    source: text(input.source, 80),
    service: text(input.service, 80),
    details: text(input.details, 200),
    scope: text(input.scope, 1000),
    priority: pick(input.priority, PRIORITIES, 'Normal'),
    orderDate, targetDate, deliveryDate, status,
    items, discount: items.length ? discount : 0, billed,
    expenses: money(input.expenses, 'Project expenses'),
    renewable: pick(input.renewable, ['auto', 'yes', 'no'], 'auto'),
    renewalFee: money(input.renewalFee, 'Renewal fee'),
    domain: text(input.domain, 120),
    hosting: text(input.hosting, 120),
    renewalNote: text(input.renewalNote, 300),
    notes: text(input.notes, 1000),
    payments: existing?.payments || [],
    archived: Boolean(existing?.archived),
  };
}

function cleanPayment(input) {
  const amount = money(input.amount, 'Amount', { required: true });
  if (amount <= 0) throw new ValidationError('Amount must be above zero');
  return {
    amount, date: isoDate(input.date || todayISO(), 'Date', { required: true }),
    method: pick(input.method, PAY_METHODS, 'Cash'), reference: text(input.reference, 80), note: text(input.note, 120),
  };
}

function cleanSettings(input) {
  const d = defaultSettings();
  const out = {};
  for (const k of Object.keys(d)) {
    const max = ['paymentInstructions', 'invoiceTerms', 'footerNote'].includes(k) ? 600 : 120;
    out[k] = k === 'renewalWindowDays' ? Math.min(90, Math.max(7, Math.round(Number(input[k]) || d[k]))) : text(input[k] ?? d[k], max);
  }
  return out;
}

module.exports = {
  loadState, saveState, mutate, storageMode, emptyState, compute,
  cleanJob, cleanPayment, cleanSettings, ValidationError, nextId, text, money, isoDate, todayISO, round2, addYears,
  DOC_KEY, STATUSES, RENEWAL_RE, SERVICES, EXPENSE_CATEGORIES, PAY_METHODS, RECURRING, PRIORITIES, pick,
};
