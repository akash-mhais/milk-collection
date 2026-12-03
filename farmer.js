'use strict';
/* Farmer page: read-only view of one farmer's own milk, payments and bills.
   The dairy sends a private link (the part after # is a long secret) and a PIN. Both are needed to read the data. */
(() => {
  const cfg = typeof SYNC_CONFIG === 'object' && SYNC_CONFIG ? SYNC_CONFIG : {};
  const LS = 'milkFarmer.v1';
  const $ = s => document.querySelector(s);
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const num = v => { const n = parseFloat(v); return isFinite(n) ? n : 0; };
  const r2 = n => Math.round((n + Number.EPSILON) * 100) / 100;
  const money = n => (r2(n) < 0 ? '−' : '') + '₹' + Math.abs(r2(n)).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const qtyf = n => r2(n).toFixed(2);
  const sum = (arr, k) => r2(arr.reduce((s, x) => s + num(x[k]), 0));
  const ic = (name, cls = '') => `<svg class="ic${cls ? ' ' + cls : ''}" viewBox="0 0 256 256" aria-hidden="true">${ICONS[name] || ''}</svg>`;
  const pad = n => String(n).padStart(2, '0');
  const ymd = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const today = () => ymd(new Date());
  const toDate = s => { const [y, m, d] = String(s).split('-').map(Number); return new Date(y, (m || 1) - 1, d || 1); };
  const addDays = (s, n) => { const d = toDate(s); d.setDate(d.getDate() + n); return ymd(d); };

  let st = {};
  try { st = JSON.parse(localStorage.getItem(LS) || '{}') || {}; } catch (e) { st = {}; }
  const keep = () => { try { localStorage.setItem(LS, JSON.stringify(st)); } catch (e) { /* ignore */ } };
  const m = location.hash.match(/^#([A-Za-z0-9_-]{16,80})$/);
  if (m && m[1] !== st.token) st = { token: m[1], lang: st.lang };
  if (m) { keep(); history.replaceState(null, '', location.pathname); }   // keep the secret out of the address bar

  let data = null, offline = false;
  const ui = { fp: 'thisCycle', tab: 'milk', err: '', busy: false };
  const lang = () => (I18N[st.lang] ? st.lang : I18N[data?.lang] ? data.lang : 'en');
  const t = k => (I18N[lang()] || {})[k] ?? I18N.en[k] ?? k;
  const locale = () => ({ en: 'en-IN', hi: 'hi-IN', mr: 'mr-IN', gu: 'gu-IN' }[lang()] || 'en-IN') + '-u-nu-latn';
  const fdate = s => s ? new Intl.DateTimeFormat(locale(), { day: 'numeric', month: 'short', year: 'numeric' }).format(toDate(s)) : '';
  const fday = s => s ? new Intl.DateTimeFormat(locale(), { day: 'numeric', month: 'short' }).format(toDate(s)) : '';
  const sess = s => t(s === 'M' ? 'morning' : 'evening');

  async function sha(s) {
    const b = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
    return [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, '0')).join('');
  }
  async function load(pin) {
    ui.busy = true; ui.err = ''; render();
    try {
      const key = (await sha(st.token + ':' + pin)).slice(0, 40);
      const q = cfg.dbQuery ? '?' + cfg.dbQuery.replace(/&$/, '') : '';
      const res = await fetch(`${String(cfg.databaseURL || '').replace(/\/$/, '')}/portal/${st.token}/${key}.json${q}`, { cache: 'no-store' });
      const j = res.ok ? await res.json() : null;
      if (j && j.farmer) { data = j; offline = false; st.pin = pin; st.cache = j; }
      else { data = null; st.pin = ''; st.cache = null; ui.err = 'wrongPin'; }
    } catch (e) {
      if (st.cache && st.pin === pin) { data = st.cache; offline = true; } else ui.err = 'syncOffline';
    }
    ui.busy = false; keep(); render();
  }

  function cyclePeriod(d = new Date()) {
    const y = d.getFullYear(), mo = d.getMonth(), day = d.getDate(), last = new Date(y, mo + 1, 0).getDate(), c = +data.cycle || 10;
    let a = 1, b = last;
    if (c === 10) { if (day <= 10) b = 10; else if (day <= 20) { a = 11; b = 20; } else a = 21; }
    else if (c === 15) { if (day <= 15) b = 15; else a = 16; }
    return [ymd(new Date(y, mo, a)), ymd(new Date(y, mo, b))];
  }
  function periods() {
    const cur = cyclePeriod(), d = new Date();
    return { thisCycle: cur, lastCycle: cyclePeriod(toDate(addDays(cur[0], -1))), thisMonth: [ymd(new Date(d.getFullYear(), d.getMonth(), 1)), today()], last90: [addDays(today(), -92), today()] };
  }
  const wavg = (list, k, dp = 1) => { const r = list.filter(x => num(x[k]) > 0), w = sum(r, 'q'); return w ? (r.reduce((a, x) => a + num(x[k]) * num(x.q), 0) / w).toFixed(dp) : ''; };
  const metric = (label, value) => `<div><span class="lbl">${esc(label)}</span><b class="num">${value}</b></div>`;
  const empty = (icon, text) => `<div class="empty"><span class="bubble">${ic(icon)}</span><span>${esc(text)}</span></div>`;
  const avatar = f => /^data:image\//.test(f.photo || '') ? `<img class="avatar" src="${esc(f.photo)}" alt="">`
    : `<span class="avatar">${esc(String(f.name || '?').trim().split(/\s+/).slice(0, 2).map(w => [...w][0] || '').join('').toUpperCase())}</span>`;

  function chart(milk) {
    const days = []; for (let i = 13; i >= 0; i--) days.push(addDays(today(), -i));
    const tot = {}; for (const x of milk) tot[x.d + x.s] = (tot[x.d + x.s] || 0) + num(x.q);
    const items = days.map(d => ({ d, m: tot[d + 'M'] || 0, e: tot[d + 'E'] || 0 })), max = Math.max(1, ...items.map(x => x.m + x.e));
    return `<div class="chart dense">${items.map(x => `<div class="col${x.d === today() ? ' on' : ''}"><span class="val"></span>
      <div class="bars"><i class="e" style="height:${(x.e / max * 100).toFixed(1)}%"></i><i class="m" style="height:${(x.m / max * 100).toFixed(1)}%"></i></div>
      <small>${toDate(x.d).getDate()}</small></div>`).join('')}</div>
      <div class="legend"><span><i class="m"></i>${esc(t('morning'))}</span><span><i class="e"></i>${esc(t('evening'))}</span></div>`;
  }

  function billHtml(c) {
    const f = data.farmer, pm = (data.milk || []).filter(x => x.d >= c.from && x.d <= c.to), pt = (data.txns || []).filter(x => x.d >= c.from && x.d <= c.to && x.t !== 'advance' && x.t !== 'feed');
    const days = {}; for (const x of pm) { const d = (days[x.d] = days[x.d] || {}); (d[x.s] = d[x.s] || []).push(x); }
    const span = Math.round((toDate(c.to) - toDate(c.from)) / 864e5) + 1;
    const dates = Array.from({ length: Math.min(31, Math.max(0, span)) }, (_, i) => addDays(c.from, i));
    const cells = list => {
      if (!list || !list.length) return '<td></td><td></td><td></td><td></td><td class="e"></td>';
      const q = sum(list, 'q'), a = sum(list, 'a');
      return `<td>${qtyf(q)}</td><td>${wavg(list, 'f')}</td><td>${wavg(list, 'n')}</td><td>${q ? r2(a / q).toFixed(2) : ''}</td><td class="e">${r2(a).toFixed(2)}</td>`;
    };
    const head = `<th>${esc(t('litres'))}</th><th>${esc(t('fat'))}</th><th>${esc(t('snf'))}</th><th>${esc(t('rate'))}</th><th class="e">${esc(t('amount'))}</th>`;
    return `<div class="billdoc bill">
      <div class="bill-head"><div><h3>${esc(data.dairy || t('app'))}</h3><span>${esc(t('milkBill'))}</span></div><div class="r"><b>${esc(fday(c.from))} – ${esc(fdate(c.to))}</b></div></div>
      <div class="bill-party"><span class="lbl">${esc(t('farmer'))}</span><b>${esc(f.code)} · ${esc(f.name)}</b><span>${esc([f.village, t(f.type || 'cow')].filter(Boolean).join(' · '))}</span></div>
      <div class="tablewrap"><table class="muster"><thead><tr><th rowspan="2" class="d">${esc(t('date'))}</th><th colspan="5">${esc(t('morning'))}</th><th colspan="5">${esc(t('evening'))}</th></tr><tr>${head}${head}</tr></thead>
        <tbody>${dates.map(d => `<tr><td class="d">${esc(fday(d))}</td>${cells(days[d]?.M)}${cells(days[d]?.E)}</tr>`).join('')}</tbody>
        <tfoot><tr><td class="d">${esc(t('total'))}</td>${cells(pm.filter(x => x.s === 'M'))}${cells(pm.filter(x => x.s === 'E'))}</tr></tfoot></table></div>
      <div class="bill-foot"><div>${pt.length ? `<table class="ded"><tbody>${pt.map(x => `<tr><td class="nw">${esc(fday(x.d))}</td><td>${esc([t('s_' + x.t), x.n].filter(Boolean).join(' · '))}</td><td class="r">${x.t === 'bonus' ? '+' : '−'}${r2(x.a).toFixed(2)}</td></tr>`).join('')}</tbody></table>` : ''}</div>
        <dl class="kv"><dt>${esc(t('totalLitres'))}</dt><dd>${qtyf(c.litres)} L</dd><dt>${esc(t('milkAmt'))}</dt><dd>${money(c.milk)}</dd>
          ${num(c.bonus) ? `<dt>${esc(t('bonus'))}</dt><dd>${money(c.bonus)}</dd>` : ''}<dt>${esc(t('opening'))}</dt><dd>${money(c.opening)}</dd>
          <dt>${esc(t('deductions'))}</dt><dd>${money(-Math.abs(num(c.ded)) || 0)}</dd><dt>${esc(t('paid'))}</dt><dd>${money(-Math.abs(num(c.paid)) || 0)}</dd>
          <dt class="tot">${esc(t(c.net < 0 ? 'farmerOwes' : 'netPayable'))}</dt><dd class="tot">${money(Math.abs(c.net))}</dd></dl></div></div>`;
  }

  function view() {
    const f = data.farmer, P = periods(), [from, to] = P[ui.fp] || P.thisCycle, bal = num(data.balance);
    const ms = (data.milk || []).filter(x => x.d >= from && x.d <= to).slice().reverse(), ts = (data.txns || []).filter(x => x.d >= from && x.d <= to).slice().reverse();
    const litres = sum(ms, 'q'), amt = sum(ms, 'a');
    let body;
    if (ui.tab === 'milk') body = `<div class="card flush">${ms.length ? `<ul class="list">${ms.map(x => `<li><span class="code">${ic(x.s === 'M' ? 'sun' : 'moon')}</span>
        <div class="grow"><b>${esc(fday(x.d))} · ${esc(sess(x.s))}</b><small class="num">${esc(t('fat'))} ${esc(x.f || '–')} · ${esc(t('snf'))} ${esc(x.n || '–')} · ${money(x.r)}</small></div>
        <div class="amt"><span class="num">${qtyf(x.q)} L</span><small class="num">${money(x.a)}</small></div></li>`).join('')}</ul>` : empty('milk', t('noEntries'))}</div>`;
    else if (ui.tab === 'account') body = `<div class="card flush">${ts.length ? `<ul class="list">${ts.map(x => `<li><div class="grow"><b>${esc(t('s_' + x.t))}</b><small>${esc(fday(x.d))}${x.n ? ' · ' + esc(x.n) : ''}</small></div>
        <div class="amt num${x.t === 'bonus' || x.t === 'advance' || x.t === 'feed' ? '' : ' neg'}">${x.t === 'bonus' ? '+' : x.t === 'advance' || x.t === 'feed' ? '' : '−'}${money(x.a)}</div></li>`).join('')}</ul>` : empty('hand-coins', t('noEntries'))}</div>`;
    else body = `<div class="card flush">${(data.cycles || []).length ? `<ul class="list">${data.cycles.map((c, i) => `<li class="tap" data-act="bill" data-v="${i}"><span class="stat-ic">${ic('receipt-text')}</span>
        <div class="grow"><b>${esc(fday(c.from))} – ${esc(fdate(c.to))}</b><small class="num">${qtyf(c.litres)} L · ${money(c.milk)}</small></div>
        <div class="amt"><span class="num${c.net < 0 ? ' neg' : ''}">${money(Math.abs(c.net))}</span><span class="pill ${c.net > 0 ? 'due' : c.net < 0 ? 'neg' : 'ok'}">${esc(t(c.net > 0 ? 'due' : c.net < 0 ? 'farmerOwes' : 'paid'))}</span></div>${ic('chevron-right', 'chev')}</li>`).join('')}</ul>` : empty('receipt-text', t('noBills'))}</div>`;
    const chip = k => `<button class="chip${ui.fp === k ? ' on' : ''}" data-act="fp" data-v="${k}">${esc(t(k))}</button>`;
    const tab = (k, l) => `<button data-act="tab" data-v="${k}" class="${ui.tab === k ? 'on' : ''}">${esc(t(l))}</button>`;
    return `${offline ? `<div class="notice">${ic('cloud-off')}<span>${esc(t('syncOffline'))}</span></div>` : ''}
      <div class="card"><div class="prof-h">${avatar(f)}<div class="grow"><h2>${esc(f.name)}</h2><small><span class="num">#${esc(f.code)}</span>${esc([t(f.type || 'cow'), f.village].filter(Boolean).map(x => ' · ' + x).join(''))}</small></div></div>
        <div class="balance"><span class="lbl">${esc(t(bal < 0 ? 'youOwe' : 'toReceive'))}</span><b class="num${bal < 0 ? ' neg' : ''}">${money(Math.abs(bal))}</b>
          ${num(data.advance) > 0 ? `<span class="small">${esc(t('advLeft'))}: <b class="num">${money(data.advance)}</b></span>` : ''}
          ${num(data.feedDue) > 0 ? `<span class="small">${esc(t('feedLeft'))}: <b class="num">${money(data.feedDue)}</b></span>` : ''}
          <span class="muted small">${esc(t('updatedAt'))}: ${esc(new Intl.DateTimeFormat(locale(), { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }).format(new Date(num(data.updated))))}</span></div>
        <div class="actions top0"><button class="btn btn-sm btn-primary" data-act="refresh">${ic('refresh-cw')}${esc(t('refresh'))}</button><button class="btn btn-sm" data-act="logout">${ic('log-out')}${esc(t('logout'))}</button></div></div>
      <div class="chips">${chip('thisCycle')}${chip('lastCycle')}${chip('thisMonth')}${chip('last90')}</div>
      <div class="card metrics three">${metric(t('litres'), qtyf(litres) + ' L')}${metric(t('milkAmt'), money(amt))}${metric(t('daysPoured'), new Set(ms.map(x => x.d)).size)}</div>
      <div class="card metrics three">${metric(t('avgFat'), wavg(ms, 'f') || '–')}${metric(t('avgSnf'), wavg(ms, 'n') || '–')}${metric(t('avgRate'), litres ? money(amt / litres) : '–')}</div>
      <div class="card"><div class="card-h"><h2>${esc(t('last14'))}</h2></div>${chart(data.milk || [])}</div>
      <div class="seg" role="group">${tab('milk', 'milkEntries')}${tab('account', 'accountTab')}${tab('bills', 'bills')}</div>${body}`;
  }

  function render() {
    document.documentElement.lang = lang();
    $('#logo').innerHTML = ic('droplet');
    $('#title').textContent = data?.dairy || t('app');
    document.title = data ? `${data.farmer.name} · ${data.dairy || t('app')}` : t('farmerLogin');
    $('#fLang').innerHTML = Object.keys(I18N).map(k => `<option value="${k}"${lang() === k ? ' selected' : ''}>${esc(I18N[k]._name)}</option>`).join('');
    let html;
    if (!st.token) html = `<div class="card auth"><div class="empty"><span class="bubble">${ic('users')}</span><span>${esc(t('noLink'))}</span></div>
        <form id="linkForm" novalidate><label class="field">${esc(t('pasteLink'))}<input id="link" autocomplete="off" autocapitalize="none" spellcheck="false" placeholder="https://…/farmer.html#…"></label>
        ${ui.err ? `<div class="notice">${ic('triangle-alert')}<span>${esc(t(ui.err))}</span></div>` : ''}
        <button class="btn btn-primary btn-lg">${esc(t('continue'))}</button></form></div>`;
    else if (!data) html = `<div class="card auth"><div class="empty"><span class="bubble">${ic('users')}</span><span>${esc(t('enterPin'))}</span></div>
        <form id="pinForm" novalidate><label class="field">${esc(t('pin'))}<input id="pin" class="big" type="password" inputmode="numeric" autocomplete="off" maxlength="8"></label>
        ${ui.err ? `<div class="notice">${ic('triangle-alert')}<span>${esc(t(ui.err))}</span></div>` : ''}
        <button class="btn btn-primary btn-lg"${ui.busy ? ' disabled' : ''}>${esc(t(ui.busy ? 'syncing' : 'open'))}</button>
        <div class="actions fill"><button type="button" class="btn" data-act="forget">${esc(t('otherLink'))}</button></div></form></div>`;
    else html = view();
    $('#view').innerHTML = `<div class="narrow">${html}</div>`;
  }

  document.addEventListener('submit', e => {
    e.preventDefault();
    if (e.target.id === 'linkForm') {
      const mm = $('#link').value.trim().match(/([A-Fa-f0-9]{16,80})\s*$/);
      if (mm) { st = { token: mm[1].toLowerCase(), lang: st.lang }; ui.err = ''; keep(); } else ui.err = 'badLink';
      return render();
    }
    const p = $('#pin')?.value.trim(); if (p) load(p);
  });
  document.addEventListener('change', e => { if (e.target.id === 'fLang') { st.lang = e.target.value; keep(); render(); } });
  document.addEventListener('click', e => {
    const el = e.target.closest('[data-act]'); if (!el) return;
    const a = el.dataset.act, v = el.dataset.v, d = $('#dlg');
    if (a === 'fp') { ui.fp = v; render(); }
    else if (a === 'tab') { ui.tab = v; render(); }
    else if (a === 'refresh') load(st.pin);
    else if (a === 'logout') { st.pin = ''; st.cache = null; data = null; keep(); render(); }
    else if (a === 'forget') { st = { lang: st.lang }; data = null; ui.err = ''; keep(); render(); }
    else if (a === 'bill') {
      const html = billHtml(data.cycles[+v]);
      $('#dlgBody').innerHTML = `<div class="sheet-h"><h2>${esc(t('bill'))}</h2><button class="btn btn-icon" data-act="close" aria-label="${esc(t('close'))}">${ic('x')}</button></div>${html}
        <div class="actions end"><button class="btn btn-primary" data-act="print">${ic('printer')}${esc(t('print'))}</button></div>`;
      $('#print').innerHTML = html; d.showModal(); d.scrollTop = 0;
    }
    else if (a === 'close') d.close();
    else if (a === 'print') window.print();
  });
  $('#dlg').addEventListener('click', e => { if (e.target === e.currentTarget) e.currentTarget.close(); });

  render();
  if (st.token && st.pin) load(st.pin);
  if ('serviceWorker' in navigator && location.protocol.startsWith('http')) navigator.serviceWorker.register('sw.js').catch(() => {});
})();
