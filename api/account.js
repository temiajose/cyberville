'use strict';

const crypto = require('crypto');
const store = require('./_lib/accountStore');

const COOKIE_NAME = 'cv_account_session';
const SESSION_TTL_SECONDS = 8 * 60 * 60;
const loginAttempts = new Map();

class HttpError extends Error {
  constructor(status, message, expose = status < 500) {
    super(message);
    this.status = status;
    this.expose = expose;
  }
}

function env(name, fallback = '') {
  const v = process.env[name];
  return typeof v === 'string' && v.trim() ? v.trim() : fallback;
}

function getConfig() {
  return {
    pin: env('ACCOUNT_PIN'),
    pinHash: env('ACCOUNT_PIN_HASH').toLowerCase(),
    sessionSecret: env('ACCOUNT_SESSION_SECRET'),
  };
}

const sha256 = (v) => crypto.createHash('sha256').update(String(v)).digest();
const safeEqual = (a, b) => crypto.timingSafeEqual(sha256(a), sha256(b));

function verifyPin(pin, cfg) {
  if (cfg.pinHash) return safeEqual(crypto.createHash('sha256').update(String(pin)).digest('hex'), cfg.pinHash);
  return Boolean(cfg.pin) && safeEqual(pin, cfg.pin);
}

const sign = (value, secret) => crypto.createHmac('sha256', secret).update(value).digest('base64url');

function createSession(secret) {
  const payload = Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + SESSION_TTL_SECONDS, n: crypto.randomBytes(12).toString('hex') })).toString('base64url');
  return `${payload}.${sign(payload, secret)}`;
}

function parseCookies(header) {
  const out = {};
  for (const part of String(header || '').split(';')) {
    const i = part.indexOf('=');
    if (i > -1) out[part.slice(0, i).trim()] = part.slice(i + 1).trim();
  }
  return out;
}

function verifySession(req, cfg) {
  if (!cfg.sessionSecret) return false;
  const token = parseCookies(req.headers.cookie)[COOKIE_NAME];
  if (!token) return false;
  const [payload, signature] = token.split('.');
  if (!payload || !signature) return false;
  const expected = sign(payload, cfg.sessionSecret);
  if (signature.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(signature), Buffer.from(expected))) return false;
  try {
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    return Number.isFinite(data.exp) && data.exp > Math.floor(Date.now() / 1000);
  } catch {
    return false;
  }
}

function isLocal(req) {
  const host = String(req.headers.host || '').split(':')[0].toLowerCase();
  return host === 'localhost' || host === '127.0.0.1' || host.endsWith('.local');
}

const sessionCookie = (req, value, maxAge) =>
  `${COOKIE_NAME}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${isLocal(req) ? '' : '; Secure'}`;

function clientIp(req) {
  const f = req.headers['x-forwarded-for'];
  return (typeof f === 'string' && f.trim() ? f.split(',')[0].trim() : req.socket?.remoteAddress) || 'unknown';
}

function loginAllowed(ip) {
  const r = loginAttempts.get(ip);
  if (!r) return true;
  if (Date.now() - r.first > 15 * 60 * 1000) { loginAttempts.delete(ip); return true; }
  return r.count < 8;
}

function loginFailed(ip) {
  const r = loginAttempts.get(ip);
  if (!r) loginAttempts.set(ip, { first: Date.now(), count: 1 }); else r.count += 1;
}

function parseBody(req) {
  const b = req.body;
  if (b && typeof b === 'object' && !Buffer.isBuffer(b)) return b;
  if (typeof b === 'string' && b.trim()) {
    try { return JSON.parse(b); } catch { throw new HttpError(400, 'Invalid request body'); }
  }
  return {};
}

// CSRF defence in depth: the cookie is SameSite=Strict, and writes must come from this site.
function sameOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return true;
  try { return new URL(origin).host === String(req.headers.host || ''); } catch { return false; }
}

// ---------- actions ----------
const { cleanJob, cleanPayment, text, money, isoDate, todayISO, nextId, ValidationError } = store;

function findJob(state, id) {
  const job = state.jobs.find((j) => j.id === id);
  if (!job) throw new HttpError(404, 'Job not found');
  return job;
}

function findExpense(state, id) {
  const e = state.expenses.find((x) => x.id === id);
  if (!e) throw new HttpError(404, 'Expense not found');
  return e;
}

function cleanExpense(input, existing, state) {
  const recipient = text(input.recipient, 120);
  if (!recipient) throw new ValidationError('Recipient is required');
  const jobId = text(input.jobId, 40);
  if (jobId && state && !state.jobs.some((j) => j.id === jobId)) throw new ValidationError('The linked job does not exist');
  const date = isoDate(input.date, 'Date', { required: true });
  const dueDate = isoDate(input.dueDate, 'Due date');
  if (dueDate && dueDate < date) throw new ValidationError('Due date cannot be before the expense date');
  return {
    id: existing?.id,
    date, dueDate,
    category: text(input.category, 80) || 'General',
    recipient,
    particulars: text(input.particulars, 200),
    reference: text(input.reference, 80),
    method: store.pick(input.method, store.PAY_METHODS, ''),
    jobId,
    recurring: store.pick(input.recurring, store.RECURRING, 'None'),
    total: money(input.total, 'Total cost', { required: true }),
    notes: text(input.notes, 1000),
    payments: existing?.payments || [],
    archived: Boolean(existing?.archived),
  };
}

async function jobSave(body) {
  return store.mutate('job saved', (state) => {
    const existing = body.id ? findJob(state, String(body.id)) : null;
    const clean = store.cleanJob(body, existing);
    if (existing) {
      Object.assign(existing, { ...clean, id: existing.id });
      return { id: existing.id };
    }
    clean.id = nextId(`CVT-${new Date().getUTCFullYear()}`, state.jobs.map((j) => j.id));
    const initial = body.initialPayment ? money(body.initialPayment, 'Initial payment') : 0;
    if (initial > clean.billed) throw new ValidationError('Initial payment cannot exceed the amount billed');
    if (initial > 0) clean.payments.push({ amount: initial, date: isoDate(body.initialDate || todayISO(), 'Payment date', { required: true }), method: store.pick(body.initialMethod, store.PAY_METHODS, 'Cash'), reference: text(body.initialReference, 80), note: 'Deposit / initial payment' });
    state.jobs.push(clean);
    return { id: clean.id };
  });
}

async function jobPayment(body) {
  const payment = cleanPayment(body);
  return store.mutate('job payment', (state) => {
    const job = findJob(state, String(body.id));
    const paid = (job.payments || []).reduce((s, p) => s + p.amount, 0);
    if (paid + payment.amount > job.billed + 0.0001) throw new ValidationError('That payment is more than the balance due');
    job.payments.push(payment);
    return { id: job.id };
  });
}

async function setArchived(kind, body) {
  return store.mutate(`${kind} ${body.archived ? 'archived' : 'restored'}`, (state) => {
    const item = kind === 'job' ? findJob(state, String(body.id)) : findExpense(state, String(body.id));
    item.archived = Boolean(body.archived);
    return { id: item.id };
  });
}

async function expenseSave(body) {
  return store.mutate('expense saved', (state) => {
    const existing = body.id ? findExpense(state, String(body.id)) : null;
    const clean = cleanExpense(body, existing, state);
    if (existing) { Object.assign(existing, { ...clean, id: existing.id }); return { id: existing.id }; }
    clean.id = nextId(`EXP-${new Date().getUTCFullYear()}`, state.expenses.map((e) => e.id));
    const initial = body.initialPayment ? money(body.initialPayment, 'Initial payment') : 0;
    if (initial > clean.total) throw new ValidationError('Initial payment cannot exceed the total cost');
    if (initial > 0) clean.payments.push({ amount: initial, date: clean.date, method: store.pick(body.initialMethod, store.PAY_METHODS, 'Cash'), reference: text(body.initialReference, 80), note: 'Initial payment' });
    state.expenses.push(clean);
    return { id: clean.id };
  });
}

async function expensePayment(body) {
  const payment = cleanPayment(body);
  return store.mutate('expense payment', (state) => {
    const e = findExpense(state, String(body.id));
    const paid = (e.payments || []).reduce((s, p) => s + p.amount, 0);
    if (paid + payment.amount > e.total + 0.0001) throw new ValidationError('That payment is more than the balance due');
    e.payments.push(payment);
    return { id: e.id };
  });
}

async function renewalPay(body) {
  const paidOn = isoDate(body.date || todayISO(), 'Date', { required: true });
  const amount = money(body.amount, 'Amount', { required: true });
  return store.mutate('renewal recorded', (state) => {
    const job = findJob(state, String(body.id));
    state.renewals = state.renewals || {};
    const dueDate = store.addYears(job.orderDate, (state.renewals[job.id] || []).length + 1);
    state.renewals[job.id] = [...(state.renewals[job.id] || []), { dueDate, paidOn, amount, method: store.pick(body.method, store.PAY_METHODS, 'Cash'), reference: text(body.reference, 80), note: text(body.note, 120) }];
    if (state.reminders) delete state.reminders[job.id];
    return { id: job.id, renewedThrough: dueDate };
  });
}

async function renewalUndo(body) {
  return store.mutate('renewal undone', (state) => {
    const list = (state.renewals || {})[String(body.id)] || [];
    if (!list.length) throw new HttpError(400, 'No renewal to undo');
    state.renewals[String(body.id)] = list.slice(0, -1);
    return { id: String(body.id) };
  });
}

async function renewalRemind(body) {
  const date = isoDate(body.date || todayISO(), 'Date', { required: true });
  return store.mutate('renewal reminder logged', (state) => {
    const job = findJob(state, String(body.id));
    state.reminders = state.reminders || {};
    const cur = state.reminders[job.id] || { count: 0 };
    state.reminders[job.id] = { date, count: cur.count + 1 };
    return { id: job.id };
  });
}

async function settingsSave(body) {
  const clean = store.cleanSettings(body || {});
  return store.mutate('settings saved', (state) => { state.settings = clean; return {}; });
}

function sanitizeImport(data) {
  if (!data || typeof data !== 'object' || !Array.isArray(data.jobs) || !Array.isArray(data.expenses)) {
    throw new ValidationError('That file is not a Cyberville account export');
  }
  if (data.jobs.length > 5000 || data.expenses.length > 5000) throw new ValidationError('File is too large');
  const jobs = data.jobs.map((j) => {
    const clean = cleanJob(j, { id: text(j.id, 40) });
    clean.id = text(j.id, 40);
    if (!clean.id) throw new ValidationError('Every job needs an ID');
    clean.payments = (Array.isArray(j.payments) ? j.payments : []).map((p) => ({ amount: money(p.amount, 'Payment', { required: true }), date: isoDate(p.date, 'Payment date', { required: true }), method: store.pick(p.method, store.PAY_METHODS, 'Cash'), reference: text(p.reference, 80), note: text(p.note, 120) }));
    clean.archived = Boolean(j.archived);
    return clean;
  });
  const expenses = data.expenses.map((e) => {
    const clean = cleanExpense(e, { id: text(e.id, 40) }, null);
    clean.id = text(e.id, 40);
    if (!clean.id) throw new ValidationError('Every expense needs an ID');
    clean.payments = (Array.isArray(e.payments) ? e.payments : []).map((p) => ({ amount: money(p.amount, 'Payment', { required: true }), date: isoDate(p.date, 'Payment date', { required: true }), method: store.pick(p.method, store.PAY_METHODS, 'Cash'), reference: text(p.reference, 80), note: text(p.note, 120) }));
    clean.archived = Boolean(e.archived);
    return clean;
  });
  const renewals = {};
  for (const [id, list] of Object.entries(data.renewals || {})) {
    if (Array.isArray(list)) renewals[text(id, 40)] = list.map((r) => ({ dueDate: isoDate(r.dueDate, 'Renewal due', { required: true }), paidOn: isoDate(r.paidOn, 'Renewal paid', { required: true }), amount: money(r.amount, 'Renewal amount'), method: store.pick(r.method, store.PAY_METHODS, 'Cash'), reference: text(r.reference, 80), note: text(r.note, 120) }));
  }
  const reminders = {};
  for (const [id, r] of Object.entries(data.reminders || {})) if (r && typeof r === 'object') reminders[text(id, 40)] = { date: isoDate(r.date, 'Reminder date', { required: true }), count: Math.max(0, Math.min(999, Math.round(Number(r.count) || 1))) };
  const settings = data.settings && typeof data.settings === 'object' ? store.cleanSettings(data.settings) : null;
  return { jobs, expenses, renewals, reminders, settings };
}

async function importData(body) {
  const clean = sanitizeImport(body.data);
  return store.mutate('data imported', (state) => {
    const hasData = state.jobs.length || state.expenses.length;
    if (hasData && body.replace !== true) throw new HttpError(409, 'The account already has data. Confirm replacing it (a backup is kept).');
    state.jobs = clean.jobs;
    state.expenses = clean.expenses;
    state.renewals = clean.renewals;
    state.reminders = clean.reminders;
    if (clean.settings) state.settings = clean.settings;
    return { jobs: clean.jobs.length, expenses: clean.expenses.length };
  });
}

module.exports = async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Robots-Tag', 'noindex, nofollow, noarchive');
  const cfg = getConfig();
  const url = new URL(req.url, `https://${req.headers.host || 'localhost'}`);
  const action = (url.searchParams.get('action') || '').trim();
  const method = req.method || 'GET';

  try {
    if (method === 'GET' && action === 'session') {
      return res.status(200).json({ authenticated: verifySession(req, cfg), storage: store.storageMode() });
    }
    if (method === 'POST' && action === 'logout') {
      res.setHeader('Set-Cookie', sessionCookie(req, '', 0));
      return res.status(200).json({ ok: true });
    }
    if (method === 'POST' && action === 'login') {
      if (!cfg.sessionSecret || (!cfg.pin && !cfg.pinHash)) throw new HttpError(503, 'Account authentication is not configured');
      if (!sameOrigin(req)) throw new HttpError(403, 'Forbidden');
      const ip = clientIp(req);
      if (!loginAllowed(ip)) throw new HttpError(429, 'Too many attempts. Try again in 15 minutes.');
      const pin = String(parseBody(req).pin ?? '').trim();
      if (!pin || !verifyPin(pin, cfg)) { loginFailed(ip); throw new HttpError(401, 'Incorrect PIN'); }
      loginAttempts.delete(ip);
      res.setHeader('Set-Cookie', sessionCookie(req, createSession(cfg.sessionSecret), SESSION_TTL_SECONDS));
      return res.status(200).json({ ok: true });
    }

    if (!verifySession(req, cfg)) throw new HttpError(401, 'Not authenticated');
    if (method !== 'GET' && !sameOrigin(req)) throw new HttpError(403, 'Forbidden');

    if (method === 'GET' && action === 'state') {
      return res.status(200).json(store.compute(await store.loadState()));
    }
    if (method === 'GET' && action === 'export') {
      const state = await store.loadState();
      res.setHeader('Content-Disposition', `attachment; filename="cyberville-account-${todayISO()}.json"`);
      return res.status(200).json({ exportedAt: new Date().toISOString(), jobs: state.jobs, expenses: state.expenses, renewals: state.renewals, reminders: state.reminders || {}, settings: state.settings || {} });
    }

    if (method === 'POST') {
      const body = parseBody(req);
      const table = {
        'job-save': jobSave, 'job-payment': jobPayment, 'job-archive': (b) => setArchived('job', b),
        'expense-save': expenseSave, 'expense-payment': expensePayment, 'expense-archive': (b) => setArchived('expense', b),
        'renewal-pay': renewalPay, 'renewal-undo': renewalUndo, 'renewal-remind': renewalRemind, 'settings-save': settingsSave, import: importData,
      };
      if (table[action]) return res.status(200).json({ ok: true, ...(await table[action](body)) });
    }
    throw new HttpError(404, 'Unknown action');
  } catch (err) {
    const status = err.status || 500;
    const expose = err instanceof HttpError ? err.expose : Boolean(err.expose);
    if (status >= 500) console.error(`[account] ${action} failed:`, err instanceof Error ? err.message : String(err));
    return res.status(status).json({ error: expose || status < 500 ? err.message : 'Server error' });
  }
};
