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
  return { version: 0, updatedAt: null, jobs: [], expenses: [], renewals: {}, audit: [] };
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
function jobView(job) {
  const paid = round2((job.payments || []).reduce((s, p) => s + p.amount, 0));
  const billed = round2(job.billed || 0);
  const balance = round2(Math.max(billed - paid, 0));
  const expenses = round2(job.expenses || 0);
  const projectedProfit = round2(billed - expenses);
  const realizedProfit = billed > 0 ? round2(projectedProfit * Math.min(paid / billed, 1)) : 0;
  const paymentStatus = billed > 0 && balance === 0 ? 'Paid' : paid > 0 ? 'Partial' : 'Unpaid';
  return { ...job, paid, billed, balance, expenses, projectedProfit, realizedProfit, paymentStatus };
}

function renewalView(job, renewals, today) {
  if (!job.orderDate || !RENEWAL_RE.test(`${job.service} ${job.details}`)) return null;
  const cycles = renewals[job.id] || [];
  const dueDate = addYears(job.orderDate, cycles.length + 1);
  const tellFrom = addDays(dueDate, -30);
  const daysLeft = daysBetween(today, dueDate);
  let status = 'Upcoming';
  if (daysLeft < 0) status = 'Overdue';
  else if (today >= tellFrom) status = 'Contact now';
  else if (daysLeft <= 60) status = 'Coming up';
  const fee = round2(job.renewalFee > 0 ? job.renewalFee : job.expenses || 0);
  return {
    jobId: job.id, customer: job.customer, service: job.service, details: job.details,
    contact: job.contact, orderDate: job.orderDate, deliveryStatus: job.status,
    fee, dueDate, tellFrom, daysLeft, status, renewedCount: cycles.length, history: cycles,
  };
}

function expenseView(e) {
  const paid = round2((e.payments || []).reduce((s, p) => s + p.amount, 0));
  const total = round2(e.total || 0);
  const balance = round2(Math.max(total - paid, 0));
  const status = total > 0 && balance === 0 ? 'Settled' : paid > 0 ? 'Partial' : 'Unpaid';
  return { ...e, total, paid, balance, status };
}

function compute(state) {
  const today = todayISO();
  const allJobs = (state.jobs || []).map(jobView);
  const jobs = allJobs.filter((j) => !j.archived);
  const expenses = (state.expenses || []).map(expenseView);
  const liveExpenses = expenses.filter((e) => !e.archived);
  const renewals = jobs
    .map((j) => renewalView(j, state.renewals || {}, today))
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

  // by service category
  const cat = {};
  for (const j of jobs) {
    const k = j.service || 'Other';
    cat[k] = cat[k] || { service: k, jobs: 0, invoiced: 0, collected: 0 };
    cat[k].jobs += 1;
    cat[k].invoiced = round2(cat[k].invoiced + j.billed);
    cat[k].collected = round2(cat[k].collected + j.paid);
  }
  const byCategory = Object.values(cat).sort((a, b) => b.invoiced - a.invoiced);

  // by month of order
  const mon = {};
  for (const j of jobs) {
    if (!j.orderDate) continue;
    const k = j.orderDate.slice(0, 7);
    mon[k] = mon[k] || { month: k, invoiced: 0, collected: 0 };
    mon[k].invoiced = round2(mon[k].invoiced + j.billed);
    mon[k].collected = round2(mon[k].collected + j.paid);
  }
  const byMonth = Object.values(mon).sort((a, b) => a.month.localeCompare(b.month));

  // alerts, most urgent first
  const alerts = [];
  for (const r of renewals) {
    if (r.status === 'Overdue') alerts.push({ level: 'danger', kind: 'renewal', title: `${r.customer}: renewal overdue by ${-r.daysLeft} day${r.daysLeft === -1 ? '' : 's'}`, detail: `Due ${r.dueDate} · $${r.fee.toFixed(2)}`, jobId: r.jobId });
  }
  for (const r of renewals) {
    if (r.status === 'Contact now') alerts.push({ level: 'warn', kind: 'renewal', title: `Contact ${r.customer} about renewal`, detail: `Due ${r.dueDate} (${r.daysLeft} days) · $${r.fee.toFixed(2)}`, jobId: r.jobId });
  }
  for (const j of jobs) {
    if (j.status === 'Delivered' && j.balance > 0) alerts.push({ level: 'danger', kind: 'payment', title: `${j.customer} still owes $${j.balance.toFixed(2)} on a delivered job`, detail: j.id, jobId: j.id });
  }
  for (const j of jobs) {
    if (j.status !== 'Delivered' && j.targetDate && j.targetDate < today) alerts.push({ level: 'warn', kind: 'delivery', title: `${j.customer}: past target date (${j.targetDate})`, detail: `${j.id} · ${j.status}`, jobId: j.id });
  }
  for (const e of liveExpenses) {
    if (e.balance > 0) alerts.push({ level: 'info', kind: 'payable', title: `Payable: $${e.balance.toFixed(2)} to ${e.recipient}`, detail: `${e.id} · ${e.particulars}` });
  }
  for (const r of renewals) {
    if (r.status === 'Coming up') alerts.push({ level: 'info', kind: 'renewal', title: `${r.customer}: renewal in ${r.daysLeft} days`, detail: `Due ${r.dueDate} · $${r.fee.toFixed(2)}`, jobId: r.jobId });
  }

  return { today, totals, jobs: allJobs, renewals, expenses, byCategory, byMonth, alerts, audit: (state.audit || []).slice(0, 40), version: state.version, updatedAt: state.updatedAt };
}

// ---------- validation of records ----------
const STATUSES = ['Pending', 'In Progress', 'Delivered'];

function cleanJob(input, existing) {
  const customer = text(input.customer, 120);
  if (!customer) throw new ValidationError('Customer name is required');
  const status = STATUSES.includes(input.status) ? input.status : 'Pending';
  return {
    id: existing?.id,
    customer,
    service: text(input.service, 80),
    details: text(input.details, 200),
    orderDate: isoDate(input.orderDate, 'Order date', { required: true }),
    targetDate: isoDate(input.targetDate, 'Target date'),
    deliveryDate: isoDate(input.deliveryDate, 'Delivery date'),
    contact: text(input.contact, 60),
    status,
    billed: money(input.billed, 'Total billed', { required: true }),
    expenses: money(input.expenses, 'Project expenses'),
    renewalFee: money(input.renewalFee, 'Renewal fee'),
    notes: text(input.notes, 500),
    payments: existing?.payments || [],
    archived: Boolean(existing?.archived),
  };
}

function cleanPayment(input) {
  const amount = money(input.amount, 'Amount', { required: true });
  if (amount <= 0) throw new ValidationError('Amount must be above zero');
  return { amount, date: isoDate(input.date || todayISO(), 'Date', { required: true }), note: text(input.note, 120) };
}

module.exports = {
  loadState, saveState, mutate, storageMode, emptyState, compute,
  cleanJob, cleanPayment, ValidationError, nextId, text, money, isoDate, todayISO, round2, addYears,
  DOC_KEY, STATUSES, RENEWAL_RE,
};
