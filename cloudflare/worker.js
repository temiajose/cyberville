// Cloudflare Worker for cyberville.tech/account
// - serves the account page + assets (ASSETS binding)
// - runs /api/account inside ONE Durable Object, so every write is serialised and strongly consistent
import accountHandler from '../api/account.js';

const NOINDEX = 'noindex, nofollow, noarchive, nosnippet';

export class AccountDO {
  constructor(ctx, env) {
    this.ctx = ctx;
    globalThis.__ACCOUNT_DO = ctx.storage;
    for (const [k, v] of Object.entries(env)) if (typeof v === 'string') process.env[k] = v;
  }

  async fetch(request) {
    const url = new URL(request.url);
    const headers = {};
    request.headers.forEach((v, k) => { headers[k.toLowerCase()] = v; });
    headers.host = url.host;
    const ip = headers['cf-connecting-ip'];
    if (ip) headers['x-forwarded-for'] = ip;
    let body;
    if (request.method !== 'GET' && request.method !== 'HEAD') body = await request.text();

    const out = { status: 200, headers: new Headers(), body: '' };
    const res = {
      setHeader(k, v) { if (k.toLowerCase() === 'set-cookie') out.headers.append(k, v); else out.headers.set(k, String(v)); },
      status(c) { out.status = c; return res; },
      json(o) { out.headers.set('Content-Type', 'application/json; charset=utf-8'); out.body = JSON.stringify(o); return res; },
      end(b) { out.body = b || ''; return res; },
    };
    await accountHandler({ method: request.method, url: url.pathname + url.search, headers, body, socket: {} }, res);
    return new Response(out.body, { status: out.status, headers: out.headers });
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === '/api/account') {
      const stub = env.ACCOUNT.get(env.ACCOUNT.idFromName('main'));
      return stub.fetch(request);
    }
    if (url.pathname === '/') return Response.redirect(new URL('/account', url).toString(), 302);
    if (url.pathname === '/account' || url.pathname === '/account/') {
      const page = await env.ASSETS.fetch(new Request(new URL('/account.html', url), request));
      const h = new Headers(page.headers);
      h.set('X-Robots-Tag', NOINDEX);
      h.set('Cache-Control', 'no-store');
      return new Response(page.body, { status: page.status, headers: h });
    }
    if (url.pathname === '/robots.txt') {
      return new Response('User-agent: *\nDisallow: /\n', { headers: { 'Content-Type': 'text/plain', 'X-Robots-Tag': NOINDEX } });
    }
    const res = await env.ASSETS.fetch(request);
    const h = new Headers(res.headers);
    h.set('X-Robots-Tag', NOINDEX);
    return new Response(res.body, { status: res.status, headers: h });
  },
};
