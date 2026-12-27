/* Invoices, receipts, renewal invoices and payment vouchers as real PDFs (jsPDF, self-hosted) */
(() => {
  'use strict';
  const NAVY = [0, 31, 107], BLUE = [0, 105, 224], INK = [7, 20, 38], MUTED = [74, 92, 115], LINE = [213, 229, 245], SOFT = [237, 246, 253];
  const GREEN = [8, 116, 67], RED = [180, 35, 24], AMBER = [181, 71, 8];
  const M = 16, PW = 210, PH = 297, CW = PW - M * 2;

  let libPromise, logoPromise;
  const loadLib = () => {
    if (window.jspdf && window.jspdf.jsPDF) return Promise.resolve(window.jspdf.jsPDF);
    if (!libPromise) {
      libPromise = new Promise((resolve, reject) => {
        const s = document.createElement('script');
        s.src = '/js/vendor/jspdf.umd.min.js';
        s.onload = () => (window.jspdf && window.jspdf.jsPDF ? resolve(window.jspdf.jsPDF) : reject(new Error('PDF engine failed to start')));
        s.onerror = () => { libPromise = null; reject(new Error('Could not load the PDF engine')); };
        document.head.appendChild(s);
      });
    }
    return libPromise;
  };
  const loadLogo = () => {
    if (!logoPromise) {
      logoPromise = fetch('/assets/logo-mark.png').then((r) => r.blob()).then((b) => new Promise((res) => { const fr = new FileReader(); fr.onload = () => res(fr.result); fr.readAsDataURL(b); })).catch(() => null);
    }
    return logoPromise;
  };

  const usd = (n) => '$' + Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const fdate = (iso) => (iso ? new Date(iso + 'T00:00:00Z').toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }) : '-');
  const clean = (s) => String(s ?? '').replace(/[^\x20-\x7E\u00A0-\u00FF]/g, '');
  const slug = (s) => String(s || 'client').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40);

  function Doc(jsPDF, settings, logo) {
    const doc = new jsPDF({ unit: 'mm', format: 'a4', compress: true });
    let y = 0;
    const api = {
      doc,
      get y() { return y; }, set y(v) { y = v; },
      color(c) { doc.setTextColor(c[0], c[1], c[2]); },
      font(size, style = 'normal') { doc.setFont('helvetica', style); doc.setFontSize(size); },
      text(t, x, yy, o) { doc.text(clean(t), x, yy, o); },
      ensure(h) { if (y + h > PH - 22) { doc.addPage(); y = 20; } },
      wrap(t, w) { return doc.splitTextToSize(clean(t), w); },
    };

    api.header = (title, number, dateIso, subtitle) => {
      doc.setFillColor(...NAVY); doc.rect(0, 0, PW, 40, 'F');
      let tx = M;
      if (logo) { doc.setFillColor(255, 255, 255); doc.roundedRect(M, 9, 22, 22, 4, 4, 'F'); try { doc.addImage(logo, 'PNG', M + 2, 11, 18, 18); } catch (e) { /* logo optional */ } tx = M + 28; }
      api.color([255, 255, 255]); api.font(18, 'bold'); api.text(settings.businessName, tx, 19);
      api.font(9, 'normal'); api.color([159, 211, 255]); api.text(settings.tagline || '', tx, 25);
      api.font(9); api.text(settings.website || '', tx, 30);
      api.color([255, 255, 255]); api.font(22, 'bold'); api.text(title, PW - M, 19, { align: 'right' });
      api.font(10, 'normal'); api.text(number, PW - M, 26, { align: 'right' });
      api.color([159, 211, 255]); api.text(fdate(dateIso), PW - M, 32, { align: 'right' });
      if (subtitle) api.text(subtitle, PW - M, 37, { align: 'right' });
      y = 52;
    };

    api.parties = (toLabel, to) => {
      const colW = CW / 2 - 4;
      const from = [settings.businessName, settings.address, settings.email, settings.phone, settings.website, settings.taxId ? 'Tax ID: ' + settings.taxId : ''].filter(Boolean);
      const bill = [to.name, to.person ? 'Attn: ' + to.person : '', to.address, to.phone, to.email].filter(Boolean);
      const block = (label, lines, x) => {
        api.font(8, 'bold'); api.color(MUTED); api.text(label.toUpperCase(), x, y);
        let yy = y + 5; api.font(10, 'bold'); api.color(INK);
        lines.forEach((l, i) => { api.font(10, i === 0 ? 'bold' : 'normal'); api.color(i === 0 ? INK : MUTED); api.wrap(l, colW).forEach((w) => { api.text(w, x, yy); yy += 4.6; }); });
        return yy;
      };
      const a = block('From', from, M), b = block(toLabel, bill, M + CW / 2 + 4);
      y = Math.max(a, b) + 4;
    };

    api.meta = (pairs) => {
      const cw = CW / pairs.length;
      doc.setFillColor(...SOFT); doc.roundedRect(M, y, CW, 15, 2, 2, 'F');
      pairs.forEach(([k, v, col], i) => {
        const x = M + 4 + cw * i;
        api.font(7.5, 'bold'); api.color(MUTED); api.text(k.toUpperCase(), x, y + 5.5);
        api.font(10, 'bold'); api.color(col || INK); api.text(String(v), x, y + 11);
      });
      y += 22;
    };

    api.table = (cols, rows) => {
      // cols: [{label, w (mm), align}]
      const drawHead = () => {
        doc.setFillColor(...NAVY); doc.rect(M, y, CW, 8, 'F');
        let x = M + 3; api.font(8.5, 'bold'); api.color([255, 255, 255]);
        cols.forEach((c) => { api.text(c.label, c.align === 'right' ? x + c.w - 6 : x, y + 5.4, c.align === 'right' ? { align: 'right' } : undefined); x += c.w; });
        y += 8;
      };
      drawHead();
      rows.forEach((r, ri) => {
        const lines = cols.map((c, i) => (c.wrap ? api.wrap(String(r[i] ?? ''), c.w - 6) : [clean(String(r[i] ?? ''))]));
        const h = Math.max(...lines.map((l) => l.length)) * 4.6 + 3.6;
        if (y + h > PH - 22) { doc.addPage(); y = 20; drawHead(); }
        if (ri % 2) { doc.setFillColor(248, 251, 254); doc.rect(M, y, CW, h, 'F'); }
        let x = M + 3; api.font(9.5, 'normal'); api.color(INK);
        cols.forEach((c, i) => {
          lines[i].forEach((l, li) => api.text(l, c.align === 'right' ? x + c.w - 6 : x, y + 5 + li * 4.6, c.align === 'right' ? { align: 'right' } : undefined));
          x += c.w;
        });
        y += h;
      });
      doc.setDrawColor(...LINE); doc.line(M, y, M + CW, y);
      y += 4;
    };

    api.totals = (rows) => {
      const w = 78, x = PW - M - w;
      rows.forEach(([k, v, o = {}]) => {
        api.ensure(12);
        if (o.big) { y += 2; doc.setFillColor(...(o.fill || NAVY)); doc.roundedRect(x, y - 1, w, 10, 2, 2, 'F'); }
        api.font(o.big ? 11 : 9.5, o.big || o.bold ? 'bold' : 'normal');
        api.color(o.big ? [255, 255, 255] : o.color || MUTED); api.text(k, x + 3, y + 5.6);
        api.color(o.big ? [255, 255, 255] : o.color || INK); api.text(v, x + w - 3, y + 5.6, { align: 'right' });
        y += o.big ? 12 : 7;
      });
      y += 3;
    };

    api.note = (title, body) => {
      if (!body) return;
      const lines = api.wrap(body, CW);
      api.ensure(8 + lines.length * 4.4);
      api.font(8, 'bold'); api.color(MUTED); api.text(title.toUpperCase(), M, y); y += 4.6;
      api.font(9.5, 'normal'); api.color(INK); lines.forEach((l) => { api.text(l, M, y); y += 4.4; });
      y += 4;
    };

    api.stamp = (label, col) => {
      doc.saveGraphicsState && doc.saveGraphicsState();
      try { doc.setGState(new doc.GState({ opacity: 0.12 })); } catch (e) { /* older engines ignore opacity */ }
      doc.setDrawColor(...col); doc.setLineWidth(1.4); api.color(col); api.font(46, 'bold');
      doc.text(label, 112, 225, { angle: 25, align: 'center' });
      doc.restoreGraphicsState && doc.restoreGraphicsState();
      doc.setLineWidth(0.2);
    };

    api.footer = () => {
      const pages = doc.getNumberOfPages();
      for (let i = 1; i <= pages; i++) {
        doc.setPage(i);
        doc.setDrawColor(...LINE); doc.line(M, PH - 16, PW - M, PH - 16);
        api.font(8.5, 'normal'); api.color(MUTED);
        api.text(settings.footerNote || '', M, PH - 10.5);
        api.text(`${settings.businessName}  |  ${settings.email}${settings.phone ? '  |  ' + settings.phone : ''}`, M, PH - 6.5);
        api.text(`Page ${i} of ${pages}`, PW - M, PH - 6.5, { align: 'right' });
      }
    };
    return api;
  }

  const clientOf = (job) => ({ name: job.customer, person: job.contactPerson, address: job.address, phone: job.contact, email: job.email });

  function statusColor(s) { return s === 'Paid' ? GREEN : s === 'Partial' ? AMBER : RED; }

  function invoice(d, job, settings) {
    const subtotal = job.items.reduce((s, it) => s + it.qty * it.unitPrice, 0);
    d.header('INVOICE', job.invoiceNo, job.orderDate, job.id);
    d.parties('Bill to', clientOf(job));
    d.meta([['Invoice date', fdate(job.orderDate)], ['Project', job.service || '-'], ['Delivery', job.status], ['Payment status', job.paymentStatus.toUpperCase(), statusColor(job.paymentStatus)]]);
    d.table([{ label: 'DESCRIPTION', w: 90, wrap: true }, { label: 'QTY', w: 20, align: 'right' }, { label: 'UNIT PRICE', w: 34, align: 'right' }, { label: 'AMOUNT', w: 34, align: 'right' }],
      job.items.map((it) => [it.description, String(it.qty), usd(it.unitPrice), usd(it.qty * it.unitPrice)]));
    const rows = [['Subtotal', usd(subtotal)]];
    if (job.discount > 0) rows.push(['Discount', '-' + usd(job.discount), { color: GREEN }]);
    rows.push(['Total', usd(job.billed), { bold: true }], ['Paid to date', usd(job.paid), { color: GREEN }]);
    rows.push(['Balance due', usd(job.balance), { big: true, fill: job.balance > 0 ? RED : GREEN }]);
    d.totals(rows);
    if (job.payments.length) {
      d.ensure(30); d.font(8, 'bold'); d.color(MUTED); d.text('PAYMENTS RECEIVED', M, d.y); d.y += 3;
      d.table([{ label: 'DATE', w: 26 }, { label: 'RECEIPT', w: 36 }, { label: 'METHOD', w: 32 }, { label: 'REFERENCE', w: 48, wrap: true }, { label: 'AMOUNT', w: 36, align: 'right' }],
        job.payments.map((p) => [fdate(p.date), p.receiptNo, p.method || '-', p.reference || '-', usd(p.amount)]));
    }
    d.note('Scope of work', job.scope);
    d.note('Payment instructions', settings.paymentInstructions);
    d.note('Terms', settings.invoiceTerms);
    if (job.paymentStatus === 'Paid') d.stamp('PAID', GREEN);
  }

  function receipt(d, job, payment, settings) {
    d.header('RECEIPT', payment.receiptNo, payment.date, job.invoiceNo);
    d.parties('Received from', clientOf(job));
    const idx = job.payments.indexOf(payment);
    const paidThrough = job.payments.slice(0, idx + 1).reduce((s, p) => s + p.amount, 0);
    const balanceAfter = Math.max(job.billed - paidThrough, 0);
    d.meta([['Receipt date', fdate(payment.date)], ['Method', payment.method || '-'], ['Reference', payment.reference || '-'], ['Invoice', job.invoiceNo]]);
    d.doc.setFillColor(...SOFT); d.doc.roundedRect(M, d.y, CW, 26, 3, 3, 'F');
    d.font(9, 'bold'); d.color(MUTED); d.text('AMOUNT RECEIVED', M + 6, d.y + 8);
    d.font(26, 'bold'); d.color(GREEN); d.text(usd(payment.amount), M + 6, d.y + 20);
    d.font(9.5, 'normal'); d.color(INK); d.text(`Payment ${idx + 1} of ${job.payments.length} for ${job.service || 'services'}`, PW - M - 6, d.y + 12, { align: 'right' });
    d.y += 34;
    d.table([{ label: 'FOR', w: 96, wrap: true }, { label: 'INVOICE TOTAL', w: 38, align: 'right' }, { label: 'PAID TO DATE', w: 44, align: 'right' }],
      [[job.details || job.service || 'Services', usd(job.billed), usd(paidThrough)]]);
    d.totals([['Balance after this payment', usd(balanceAfter), { big: true, fill: balanceAfter > 0 ? AMBER : GREEN }]]);
    if (payment.note) d.note('Note', payment.note);
    d.note('Thank you', 'This receipt confirms the payment above. Please keep it for your records.');
    d.stamp(balanceAfter === 0 ? 'PAID IN FULL' : 'RECEIVED', GREEN);
  }

  function renewalInvoice(d, r, job, settings) {
    d.header('RENEWAL INVOICE', r.invoiceNo, r.dueDate, job.id);
    d.parties('Bill to', clientOf(job));
    d.meta([['Due date', fdate(r.dueDate)], ['Service', r.service || '-'], ['Renewal no.', String(r.renewedCount + 1)], ['Amount due', usd(r.fee), RED]]);
    const desc = [`Yearly renewal: ${r.details || r.service || 'website / app'}`, r.domain ? `Domain: ${r.domain}` : '', r.hosting ? `Hosting: ${r.hosting}` : '', r.renewalNote].filter(Boolean).join('\n');
    d.table([{ label: 'DESCRIPTION', w: 110, wrap: true }, { label: 'PERIOD', w: 34 }, { label: 'AMOUNT', w: 34, align: 'right' }],
      [[desc, 'Next 12 months', usd(r.fee)]]);
    d.totals([['Amount due', usd(r.fee), { big: true, fill: RED }]]);
    d.note('Payment instructions', settings.paymentInstructions);
    d.note('Terms', 'Renewal keeps your service active for another year from the due date. Please pay on or before the due date to avoid interruption.');
  }

  function renewalReceipt(d, r, job, cycle, settings) {
    d.header('RENEWAL RECEIPT', cycle.receiptNo, cycle.paidOn, job.id);
    d.parties('Received from', clientOf(job));
    d.meta([['Paid on', fdate(cycle.paidOn)], ['Method', cycle.method || '-'], ['Reference', cycle.reference || '-'], ['Renewal covered', 'Due ' + fdate(cycle.dueDate)]]);
    d.doc.setFillColor(...SOFT); d.doc.roundedRect(M, d.y, CW, 26, 3, 3, 'F');
    d.font(9, 'bold'); d.color(MUTED); d.text('AMOUNT RECEIVED', M + 6, d.y + 8);
    d.font(26, 'bold'); d.color(GREEN); d.text(usd(cycle.amount), M + 6, d.y + 20);
    d.font(9.5); d.color(INK); d.text(`Yearly renewal: ${r.details || r.service || 'service'}`, PW - M - 6, d.y + 12, { align: 'right' });
    d.y += 34;
    if (cycle.note) d.note('Note', cycle.note);
    d.note('Thank you', 'Your service is renewed for another year. Please keep this receipt for your records.');
    d.stamp('PAID', GREEN);
  }

  function voucher(d, e, p, settings) {
    d.header('PAYMENT VOUCHER', p.voucherNo, p.date, e.id);
    d.parties('Paid to', { name: e.recipient });
    d.meta([['Date', fdate(p.date)], ['Category', e.category], ['Method', p.method || '-'], ['Reference', p.reference || e.reference || '-']]);
    d.table([{ label: 'PARTICULARS', w: 96, wrap: true }, { label: 'EXPENSE TOTAL', w: 40, align: 'right' }, { label: 'THIS PAYMENT', w: 42, align: 'right' }],
      [[e.particulars || e.category, usd(e.total), usd(p.amount)]]);
    const paidThrough = e.payments.slice(0, e.payments.indexOf(p) + 1).reduce((s, x) => s + x.amount, 0);
    d.totals([['Paid to date', usd(paidThrough)], ['Balance remaining', usd(Math.max(e.total - paidThrough, 0)), { big: true, fill: e.total - paidThrough > 0 ? AMBER : GREEN }]]);
    if (p.note) d.note('Note', p.note);
    d.font(9); d.color(MUTED); d.y += 12;
    d.doc.setDrawColor(...MUTED); d.doc.line(M, d.y, M + 60, d.y); d.doc.line(PW - M - 60, d.y, PW - M, d.y);
    d.text('Authorised by', M, d.y + 5); d.text('Received by', PW - M - 60, d.y + 5);
  }

  async function build(kind, data, settings) {
    const [jsPDF, logo] = await Promise.all([loadLib(), loadLogo()]);
    const d = Doc(jsPDF, settings, logo);
    let name;
    if (kind === 'invoice') { invoice(d, data.job, settings); name = `${data.job.invoiceNo}-${slug(data.job.customer)}`; }
    else if (kind === 'receipt') { receipt(d, data.job, data.payment, settings); name = `${data.payment.receiptNo}-${slug(data.job.customer)}`; }
    else if (kind === 'renewal-invoice') { renewalInvoice(d, data.renewal, data.job, settings); name = `${data.renewal.invoiceNo}-${slug(data.job.customer)}`; }
    else if (kind === 'renewal-receipt') { renewalReceipt(d, data.renewal, data.job, data.cycle, settings); name = `${data.cycle.receiptNo}-${slug(data.job.customer)}`; }
    else if (kind === 'voucher') { voucher(d, data.expense, data.payment, settings); name = `${data.payment.voucherNo}-${slug(data.expense.recipient)}`; }
    else throw new Error('Unknown document');
    d.footer();
    return { doc: d.doc, filename: name + '.pdf' };
  }

  async function download(kind, data, settings) {
    const { doc, filename } = await build(kind, data, settings);
    doc.save(filename);
  }

  async function print(kind, data, settings) {
    const { doc } = await build(kind, data, settings);
    const url = URL.createObjectURL(doc.output('blob'));
    const frame = document.createElement('iframe');
    frame.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0';
    frame.src = url;
    frame.onload = () => {
      try { frame.contentWindow.focus(); frame.contentWindow.print(); }
      catch (e) { window.open(url, '_blank'); }
      setTimeout(() => { frame.remove(); URL.revokeObjectURL(url); }, 120000);
    };
    document.body.appendChild(frame);
  }

  window.CVA_PDF = { download, print };
})();
