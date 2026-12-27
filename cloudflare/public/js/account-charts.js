/* Small dependency-free SVG chart helpers for /account */
(() => {
  'use strict';
  const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const money0 = (n) => {
    const a = Math.abs(n);
    const s = a >= 10000 ? (a / 1000).toFixed(0) + 'k' : a >= 1000 ? (a / 1000).toFixed(1).replace(/\.0$/, '') + 'k' : String(Math.round(a));
    return (n < 0 ? '-$' : '$') + s;
  };
  const monthLabel = (m) => new Date(m + '-01T00:00:00Z').toLocaleDateString('en-GB', { month: 'short', year: '2-digit', timeZone: 'UTC' });

  /**
   * opts: { labels:[], futureLabels:[], series:[{type:'bar'|'line', name, color, values:[], dash?, negColor?}], height, label:fn }
   * values may be shorter than labels+future (missing = skip). Lines may extend into future labels.
   */
  function chart(opts) {
    const labels = (opts.labels || []).concat(opts.futureLabels || []);
    const n = labels.length;
    if (!n) return '<div class="empty">Not enough data yet.</div>';
    const W = 680, H = opts.height || 230, pl = 46, pr = 10, pt = 12, pb = 30;
    const all = [];
    opts.series.forEach((s) => s.values.forEach((v) => { if (v !== null && v !== undefined) all.push(v); }));
    let max = Math.max(0, ...all), min = Math.min(0, ...all);
    if (max === min) max = min + 1;
    const pad = (max - min) * 0.08; max += pad; if (min < 0) min -= pad;
    const y = (v) => pt + (H - pt - pb) * (1 - (v - min) / (max - min));
    const step = (W - pl - pr) / n;
    const x = (i) => pl + step * i + step / 2;
    const bars = opts.series.filter((s) => s.type === 'bar');
    const bw = Math.min(30, (step * 0.78) / Math.max(bars.length, 1));
    let out = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(opts.title || 'Chart')}" preserveAspectRatio="xMidYMid meet">`;
    for (let i = 0; i <= 4; i++) {
      const v = min + ((max - min) * i) / 4, yy = y(v);
      out += `<line x1="${pl}" x2="${W - pr}" y1="${yy}" y2="${yy}" stroke="#d5e5f5"/><text x="${pl - 6}" y="${yy + 4}" font-size="11" text-anchor="end" fill="#4a5c73">${money0(v)}</text>`;
    }
    if (min < 0) out += `<line x1="${pl}" x2="${W - pr}" y1="${y(0)}" y2="${y(0)}" stroke="#7a8da6"/>`;
    if ((opts.futureLabels || []).length) {
      const fx = pl + step * (opts.labels || []).length;
      out += `<rect x="${fx}" y="${pt}" width="${W - pr - fx}" height="${H - pt - pb}" fill="#eaf2fd" opacity=".6"/><text x="${fx + 6}" y="${pt + 12}" font-size="10" fill="#4a5c73">forecast</text>`;
    }
    const every = n > 14 ? Math.ceil(n / 12) : 1;
    labels.forEach((m, i) => { if (i % every === 0) out += `<text x="${x(i)}" y="${H - 10}" font-size="11" text-anchor="middle" fill="#4a5c73">${esc(opts.label ? opts.label(m) : monthLabel(m))}</text>`; });
    bars.forEach((s, bi) => {
      s.values.forEach((v, i) => {
        if (v === null || v === undefined) return;
        const cx = x(i) - (bars.length * bw) / 2 + bi * bw;
        const y0 = y(0), y1 = y(v);
        out += `<rect x="${cx + 1}" y="${Math.min(y0, y1)}" width="${bw - 2}" height="${Math.max(Math.abs(y0 - y1), v ? 1 : 0)}" rx="3" fill="${v < 0 && s.negColor ? s.negColor : s.color}"><title>${esc(s.name)} ${esc(labels[i])}: ${money0(v)}</title></rect>`;
      });
    });
    opts.series.filter((s) => s.type === 'line').forEach((s) => {
      const pts = [];
      s.values.forEach((v, i) => { if (v !== null && v !== undefined) pts.push([x(i), y(v)]); });
      if (pts.length > 1) out += `<polyline fill="none" stroke="${s.color}" stroke-width="2.4" ${s.dash ? 'stroke-dasharray="6 5"' : ''} stroke-linecap="round" stroke-linejoin="round" points="${pts.map((p) => p.join(',')).join(' ')}"/>`;
      if (!s.dash) pts.forEach((p) => { out += `<circle cx="${p[0]}" cy="${p[1]}" r="3" fill="${s.color}"/>`; });
    });
    return out + '</svg>';
  }

  function legend(items) {
    return `<div class="legend">${items.map((i) => `<span><i style="background:${i.color};${i.dash ? 'height:3px;border-radius:0;margin-bottom:3px' : ''}"></i>${esc(i.name)}</span>`).join('')}</div>`;
  }

  /** horizontal bars: rows [{label, sub, a, b?, text}] */
  function hbars(rows, { color = 'var(--blue)', color2 = 'var(--ok)' } = {}) {
    if (!rows.length) return '<div class="empty">Nothing to show yet.</div>';
    const max = Math.max(...rows.map((r) => Math.max(r.a, r.b || 0)), 1);
    return `<div class="bars">${rows.map((r) => `<div class="bar-line"><span>${esc(r.label)}${r.sub ? `<br><small class="muted">${esc(r.sub)}</small>` : ''}</span>
      <div class="bar-track"><div class="bar-fill" style="width:${(r.a / max) * 100}%;background:${color};${r.b !== undefined ? 'opacity:.35' : ''}"></div>${r.b !== undefined ? `<div class="bar-fill" style="width:${(r.b / max) * 100}%;background:${color2}"></div>` : ''}</div>
      <strong class="num">${esc(r.text)}</strong></div>`).join('')}</div>`;
  }

  window.CVA_CHARTS = { chart, legend, hbars, monthLabel, money0 };
})();
