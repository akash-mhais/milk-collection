'use strict';
/* Milk Collection — offline web app. All data lives in this browser (localStorage). */

const APP_VERSION = '1.0.0';
const KEY = 'milkCollection.v2';
const SNAP_KEY = KEY + '.snapshot';       // copy of the data as it was at the start of the day
const SNAP_DATE_KEY = KEY + '.snapshotDate';

const $ = (s, r = document) => r.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pad = n => String(n).padStart(2, '0');
const ymd = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; // local date, not UTC
const today = () => ymd(new Date());
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const num = v => { const n = parseFloat(v); return isFinite(n) ? n : 0; };
const r2 = n => Math.round((n + Number.EPSILON) * 100) / 100;
const money = n => (r2(n) < 0 ? '−' : '') + '₹' + Math.abs(r2(n)).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const minus = n => money(-Math.abs(n) || 0);
const qtyf = n => r2(n).toFixed(2);
const sum = (arr, k) => r2(arr.reduce((s, x) => s + num(x[k]), 0));
const ic = (name, cls = '') => `<svg class="ic${cls ? ' ' + cls : ''}" viewBox="0 0 24 24" aria-hidden="true">${ICONS[name] || ''}</svg>`;

const EXP_CATS = ['transport', 'electricity', 'labour', 'equipment', 'feed', 'other'];
const blankRates = () => ({ mode: 'fixed', fixed: '', fatRate: '', snfRate: '' });
const blankDb = () => ({
  v: 2,
  settings: { dairyName: '', lang: 'en', billDays: 10, lastBackup: '', rates: { cow: blankRates(), buffalo: blankRates() } },
  farmers: [], milk: [], txns: [], expenses: [], sales: []
});

function normalize(obj) {
  const base = blankDb();
  const out = { ...base, ...obj, settings: { ...base.settings, ...(obj.settings || {}) } };
  out.settings.rates = {
    cow: { ...blankRates(), ...(obj.settings?.rates?.cow || {}) },
    buffalo: { ...blankRates(), ...(obj.settings?.rates?.buffalo || {}) }
  };
  if (!I18N[out.settings.lang]) out.settings.lang = 'en';
  for (const k of ['farmers', 'milk', 'txns', 'expenses', 'sales']) if (!Array.isArray(out[k])) out[k] = [];
  return out;
}

/* ---------- storage ---------- */
let db = blankDb();
let recovered = false;
(function load() {
  const read = k => { try { const raw = localStorage.getItem(k); return raw ? normalize(JSON.parse(raw)) : null; } catch (e) { console.error(e); return null; } };
  const main = read(KEY);
  if (main) { db = main; return; }
  const snap = read(SNAP_KEY);           // main copy missing or unreadable: fall back to the daily snapshot
  if (snap) { db = snap; recovered = true; }
})();

function persist() {
  try {
    if (localStorage.getItem(SNAP_DATE_KEY) !== today()) {
      const prev = localStorage.getItem(KEY);
      if (prev) localStorage.setItem(SNAP_KEY, prev);
      localStorage.setItem(SNAP_DATE_KEY, today());
    }
  } catch (e) { /* snapshot is best-effort */ }
  try { localStorage.setItem(KEY, JSON.stringify(db)); return true; }
  catch (e) {
    try { localStorage.removeItem(SNAP_KEY); localStorage.setItem(KEY, JSON.stringify(db)); return true; }
    catch (e2) { notify(t('storageFull'), 'error'); return false; }
  }
}
const save = () => { persist(); render(); };

const t = k => (I18N[db.settings.lang] || {})[k] ?? I18N.en[k] ?? k;
const locale = () => ({ en: 'en-IN', hi: 'hi-IN', mr: 'mr-IN', gu: 'gu-IN' }[db.settings.lang] || 'en-IN') + '-u-nu-latn';
const toDate = s => { const [y, m, d] = String(s).split('-').map(Number); return new Date(y, (m || 1) - 1, d || 1); };
const fdate = s => s ? new Intl.DateTimeFormat(locale(), { day: 'numeric', month: 'short', year: 'numeric' }).format(toDate(s)) : '';
const fday = s => s ? new Intl.DateTimeFormat(locale(), { day: 'numeric', month: 'short' }).format(toDate(s)) : '';

const ui = {
  tab: 'entry', date: today(), session: new Date().getHours() < 13 ? 'M' : 'E',
  editMilk: null, rateTouched: false, search: '', acct: 'txn',
  billFrom: '', billTo: '', repFrom: '', repTo: '', form: null, lastSlip: null,
  open: new Set(['report'])
};

/* ---------- domain ---------- */
const farmerById = id => db.farmers.find(f => f.id === id);
const farmerLabel = f => f ? `${f.code} · ${f.name}` : '—';
const sessName = s => t(s === 'M' ? 'morning' : 'evening');
const codeSort = (a, b) => (num(a.code) - num(b.code)) || String(a.code).localeCompare(String(b.code));
const SESSION_ORDER = { M: 0, E: 1 };
const byDate = (a, b) => a.date.localeCompare(b.date) || ((SESSION_ORDER[a.session] ?? 2) - (SESSION_ORDER[b.session] ?? 2));

function calcRate(type, fat, snf) {
  const rc = db.settings.rates[type] || db.settings.rates.cow;
  let r = 0;
  if (rc.mode === 'fixed') r = num(rc.fixed);
  else if (rc.mode === 'fat') r = num(fat) * num(rc.fatRate);
  else r = num(fat) * num(rc.fatRate) + num(snf) * num(rc.snfRate);
  return r > 0 ? r2(r) : 0;
}
const ratesConfigured = () => ['cow', 'buffalo'].some(k => calcRate(k, 4, 8.5) > 0);

/** Amount the dairy owes the farmer. Negative means the farmer owes the dairy. */
function balance(fid, before) {
  const ok = x => x.farmer === fid && (!before || x.date < before);
  return r2(sum(db.milk.filter(ok), 'amount') - sum(db.txns.filter(ok), 'amount'));
}

function cyclePeriod(d = new Date()) {
  const y = d.getFullYear(), m = d.getMonth(), day = d.getDate();
  const last = new Date(y, m + 1, 0).getDate(), c = +db.settings.billDays;
  let a = 1, b = last;
  if (c === 10) { if (day <= 10) b = 10; else if (day <= 20) { a = 11; b = 20; } else a = 21; }
  else if (c === 15) { if (day <= 15) b = 15; else a = 16; }
  return [ymd(new Date(y, m, a)), ymd(new Date(y, m, b))];
}

function billFor(f, from, to) {
  const inP = x => x.farmer === f.id && x.date >= from && x.date <= to;
  const pm = db.milk.filter(inP).sort(byDate), pt = db.txns.filter(inP).sort(byDate);
  const opening = balance(f.id, from);
  const litres = sum(pm, 'qty'), milkAmt = sum(pm, 'amount');
  const ded = sum(pt.filter(x => x.type !== 'payment'), 'amount');
  const paid = sum(pt.filter(x => x.type === 'payment'), 'amount');
  return { f, pm, pt, opening, litres, milkAmt, ded, paid, net: r2(opening + milkAmt - ded - paid) };
}
const billsFor = (from, to) => [...db.farmers].sort(codeSort).map(f => billFor(f, from, to))
  .filter(b => b.pm.length || b.pt.length || Math.abs(b.opening) > 0.004);
const filterFarmers = q => [...db.farmers].sort(codeSort)
  .filter(f => !q || [f.code, f.name, f.village, f.phone].some(v => String(v || '').toLowerCase().includes(q)));

/* ---------- feedback: toast, sheet, confirm ---------- */
let toastTimer;
function notify(msg, kind = 'ok', btnLabel, act) {
  const el = $('#toast');
  el.className = kind === 'error' ? 'error' : '';
  el.innerHTML = ic(kind === 'error' ? 'circle-alert' : 'circle-check') + `<span>${esc(msg)}</span>` +
    (btnLabel ? `<button class="btn" data-act="${act}">${ic('send')}${esc(btnLabel)}</button>` : '');
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, btnLabel ? 7000 : kind === 'error' ? 4000 : 2200);
}
const sheetHead = title => `<div class="sheet-h"><h2>${title}</h2><button class="btn btn-icon" data-act="closeDlg" aria-label="${esc(t('close'))}">${ic('x')}</button></div>`;
function openDlg(html) { $('#dlgBody').innerHTML = html; const d = $('#dlg'); if (!d.open) d.showModal(); d.scrollTop = 0; }
function closeDlg() { const d = $('#dlg'); if (d.open) d.close(); ui.form = null; }

/** In-app replacement for confirm()/prompt(). Resolves true only when the user confirms. */
function ask({ title, text = '', ok, danger = false, require = '' }) {
  return new Promise(resolve => {
    const d = $('#ask'); let done = false;
    const finish = v => { if (done) return; done = true; if (d.open) d.close(); resolve(v); };
    d.innerHTML = `<div class="modal-b"><h2>${esc(title)}</h2>${text ? `<p>${esc(text)}</p>` : ''}
      ${require ? `<input id="askInput" autocomplete="off" autocapitalize="characters" spellcheck="false" aria-label="${esc(require)}">` : ''}
      <div class="actions end"><button class="btn" data-ask="0">${esc(t('cancel'))}</button>
      <button class="btn ${danger ? 'btn-danger-solid' : 'btn-primary'}" data-ask="1">${esc(ok)}</button></div></div>`;
    d.onclick = e => {
      if (e.target === d) return finish(false);
      const b = e.target.closest('[data-ask]'); if (!b) return;
      if (b.dataset.ask !== '1') return finish(false);
      if (require && $('#askInput').value.trim() !== require) return $('#askInput').focus();
      finish(true);
    };
    d.onclose = () => finish(false);
    d.showModal();
  });
}
const confirmDelete = () => ask({ title: t('confirmDel'), ok: t('delete'), danger: true });

function download(name, text, type) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
function csv(rows, name) {
  const text = rows.map(r => r.map(v => '"' + String(v ?? '').replace(/"/g, '""') + '"').join(',')).join('\r\n');
  download(name, '﻿' + text, 'text/csv;charset=utf-8;');
}
function whatsapp(phone, text) {
  let p = String(phone || '').replace(/\D/g, '');
  if (p.length === 10) p = '91' + p;
  window.open('https://wa.me/' + p + '?text=' + encodeURIComponent(text), '_blank', 'noopener');
}
function printHtml(html) { $('#print').innerHTML = html; window.print(); }

const farmerOptions = sel => `<option value="">${esc(t('selectFarmer'))}</option>` +
  [...db.farmers].sort(codeSort).map(f => `<option value="${f.id}"${f.id === sel ? ' selected' : ''}>${esc(farmerLabel(f))}</option>`).join('');
const balHtml = b => `<span class="num${b < 0 ? ' neg' : ''}">${money(Math.abs(b))}</span><small>${esc(t(b < 0 ? 'farmerOwes' : 'payable'))}</small>`;
const empty = (icon, text, extra = '') => `<div class="empty"><span class="bubble">${ic(icon)}</span><span>${esc(text)}</span>${extra}</div>`;
const metric = (label, value) => `<div><span class="lbl">${esc(label)}</span><b class="num">${value}</b></div>`;

/* ---------- views ---------- */
const TABS = [['entry', 'milk'], ['farmers', 'users'], ['bills', 'receipt-text'], ['accounts', 'wallet'], ['more', 'settings']];
const VIEWS = {};

VIEWS.entry = () => {
  if (!db.farmers.length) {
    return `<div class="narrow"><div class="card">${empty('users', t('noFarmers'),
      `<button class="btn btn-primary" data-act="addFarmer">${ic('user-plus')}${esc(t('addFarmer'))}</button>`)}</div></div>`;
  }
  const list = db.milk.filter(m => m.date === ui.date && m.session === ui.session);
  const tl = db.milk.filter(m => m.date === today());
  const stale = db.milk.length > 20 && (!db.settings.lastBackup || (Date.now() - new Date(db.settings.lastBackup).getTime()) > 7 * 864e5);
  return `
  ${stale ? `<div class="notice">${ic('triangle-alert')}<span>${esc(t('backupHint'))}</span><button class="btn btn-sm" data-act="backup">${esc(t('backupNow'))}</button></div>` : ''}
  <div class="split"><div>
    <div class="card metrics">${metric(`${t('today')} · ${t('litres')}`, qtyf(sum(tl, 'qty')) + ' L')}${metric(`${t('today')} · ${t('amount')}`, money(sum(tl, 'amount')))}</div>
    <div class="card">
      <div class="seg" role="group">
        <button data-act="session" data-v="M" class="${ui.session === 'M' ? 'on' : ''}" aria-pressed="${ui.session === 'M'}">${ic('sun')}${esc(t('morning'))}</button>
        <button data-act="session" data-v="E" class="${ui.session === 'E' ? 'on' : ''}" aria-pressed="${ui.session === 'E'}">${ic('moon')}${esc(t('evening'))}</button>
      </div>
      <label class="field">${esc(t('date'))}<input type="date" id="eDate" value="${ui.date}" max="${today()}"></label>
      <div class="row2 pick">
        <label>${esc(t('code'))}<input id="eCode" inputmode="numeric" autocomplete="off" enterkeyhint="next"></label>
        <label>${esc(t('farmer'))}<select id="eFarmer">${farmerOptions('')}</select></label>
      </div>
      <div class="row3">
        <label>${esc(t('litres'))}<input id="eQty" type="number" inputmode="decimal" min="0" step="0.01" enterkeyhint="next" placeholder="0.00"></label>
        <label>${esc(t('fat'))}<input id="eFat" type="number" inputmode="decimal" min="0" step="0.1" enterkeyhint="next" placeholder="0.0"></label>
        <label>${esc(t('snf'))}<input id="eSnf" type="number" inputmode="decimal" min="0" step="0.1" enterkeyhint="next" placeholder="0.0"></label>
      </div>
      <label class="field">${esc(t('rate'))} (₹)<input id="eRate" type="number" inputmode="decimal" min="0" step="0.01" enterkeyhint="done" placeholder="0.00"></label>
      <div class="total"><span>${esc(t('amount'))}</span><strong id="eAmt" class="num">₹0.00</strong></div>
      <div class="notice" id="eWarn" hidden>${ic('triangle-alert')}<span>${esc(t('dupWarn'))}</span></div>
      <button class="btn btn-primary btn-lg" data-act="saveMilk" id="eSave">${ic('check')}${esc(t(ui.editMilk ? 'update' : 'save'))}</button>
      ${ui.editMilk ? `<div class="actions fill"><button class="btn" data-act="cancelEdit">${esc(t('cancel'))}</button><button class="btn btn-danger" data-act="delMilk" data-id="${ui.editMilk}">${ic('trash-2')}${esc(t('delete'))}</button></div>` : ''}
      ${ratesConfigured() ? '' : `<p class="hint">${ic('info')}<span>${esc(t('setRateHint'))}</span></p>`}
    </div>
  </div>
  <div class="card">
    <div class="card-h"><h2>${esc(sessName(ui.session))} · ${esc(fday(ui.date))}</h2>
      <span class="num">${list.length} ${esc(t('entriesCount'))} · ${qtyf(sum(list, 'qty'))} L · ${money(sum(list, 'amount'))}</span></div>
    ${list.length ? `<ul class="list">${[...list].reverse().map(m => { const f = farmerById(m.farmer); return `
      <li class="tap${m.id === ui.editMilk ? ' sel' : ''}" data-act="editMilk" data-id="${m.id}"><span class="code num">${esc(f?.code ?? '?')}</span>
        <div class="grow"><b>${esc(f?.name ?? '—')}</b><small class="num">${qtyf(m.qty)} L${m.fat ? ' · ' + esc(t('fat')) + ' ' + esc(m.fat) : ''}${m.snf ? ' · ' + esc(t('snf')) + ' ' + esc(m.snf) : ''} · ${money(m.rate)}</small></div>
        <div class="amt num">${money(m.amount)}</div></li>`; }).join('')}</ul>`
      : empty('milk', t('noEntries'))}
  </div></div>`;
};

VIEWS.farmers = () => {
  const total = r2(db.farmers.reduce((s, f) => s + Math.max(0, balance(f.id)), 0));
  return `<div class="narrow">
    <div class="card metrics">${metric(t('farmers'), db.farmers.length)}${metric(t('totalPayable'), money(total))}</div>
    <div class="toolbar"><div class="search">${ic('search')}<input id="fSearch" type="search" placeholder="${esc(t('search'))}" value="${esc(ui.search)}" aria-label="${esc(t('search'))}"></div>
      <button class="btn btn-primary" data-act="addFarmer" aria-label="${esc(t('addFarmer'))}">${ic('user-plus')}<span>${esc(t('addFarmer'))}</span></button></div>
    <div class="card flush" id="fList">${farmerListHtml(filterFarmers(ui.search.trim().toLowerCase()))}</div></div>`;
};
function farmerListHtml(list) {
  if (!list.length) return empty(db.farmers.length ? 'search' : 'users', t(db.farmers.length ? 'noEntries' : 'noFarmers'));
  return `<ul class="list">${list.map(f => `
    <li class="tap" data-act="passbook" data-id="${f.id}"><span class="code num">${esc(f.code)}</span>
      <div class="grow"><b>${esc(f.name)}</b><small>${esc([f.village, t(f.type || 'cow')].filter(Boolean).join(' · '))}</small></div>
      <div class="amt">${balHtml(balance(f.id))}</div>${ic('chevron-right', 'chev')}</li>`).join('')}</ul>`;
}

VIEWS.bills = () => {
  if (!ui.billFrom) [ui.billFrom, ui.billTo] = cyclePeriod();
  const bills = billsFor(ui.billFrom, ui.billTo);
  return `<div class="narrow">
  <div class="card">
    <div class="row2" style="margin-bottom:0"><label>${esc(t('from'))}<input type="date" id="bFrom" value="${ui.billFrom}"></label>
      <label>${esc(t('to'))}<input type="date" id="bTo" value="${ui.billTo}"></label></div>
  </div>
  <div class="card metrics three">${metric(t('litres'), qtyf(sum(bills, 'litres')) + ' L')}${metric(t('milkAmt'), money(sum(bills, 'milkAmt')))}${metric(t('netPayable'), money(bills.reduce((s, b) => s + Math.max(0, b.net), 0)))}</div>
  ${bills.length ? `<div class="toolbar"><span class="grow muted" style="font-size:13px">${bills.length} ${esc(t('farmers'))}</span><button class="btn btn-sm" data-act="printAll">${ic('printer')}${esc(t('printAll'))}</button></div>` : ''}
  <div class="card flush">${bills.length ? `<ul class="list">${bills.map(b => `
    <li class="tap" data-act="viewBill" data-id="${b.f.id}"><span class="code num">${esc(b.f.code)}</span>
      <div class="grow"><b>${esc(b.f.name)}</b><small class="num">${qtyf(b.litres)} L · ${money(b.milkAmt)}</small></div>
      <div class="amt"><span class="num${b.net < 0 ? ' neg' : ''}">${money(Math.abs(b.net))}</span><small>${esc(t(b.net > 0 ? 'netPayable' : b.net < 0 ? 'farmerOwes' : 'paid'))}</small></div>
      ${b.net > 0 ? `<button class="btn btn-sm btn-primary" data-act="payBill" data-id="${b.f.id}">${esc(t('pay'))}</button>` : ic('chevron-right', 'chev')}</li>`).join('')}</ul>`
    : empty('receipt-text', t('noBills'))}</div></div>`;
};

VIEWS.accounts = () => {
  const seg = [['txn', 'farmerAcct'], ['expense', 'expenses'], ['sale', 'sales']];
  const F = FORMS[ui.acct];
  const rows = [...db[F.store]].sort((a, b) => b.date.localeCompare(a.date)).slice(0, 150);
  const line = {
    txn: x => [farmerLabel(farmerById(x.farmer)), [t('s_' + x.type), x.note].filter(Boolean).join(' · ')],
    expense: x => [t('cat_' + x.category), x.note],
    sale: x => [x.buyer || t('sales'), `${qtyf(x.qty)} L × ${money(x.rate)}`]
  }[ui.acct];
  return `<div class="narrow"><div class="seg" role="group">${seg.map(([k, l]) => `<button data-act="acct" data-v="${k}" class="${ui.acct === k ? 'on' : ''}">${esc(t(l))}</button>`).join('')}</div>
  <div class="toolbar"><span class="grow muted num" style="font-size:13px">${rows.length ? money(sum(rows, 'amount')) : ''}</span>
    <button class="btn btn-primary" data-act="addRec" data-kind="${ui.acct}">${ic('plus')}${esc(t(F.title))}</button></div>
  <div class="card flush">${rows.length ? `<ul class="list">${rows.map(x => { const [a, b] = line(x); return `
      <li class="tap" data-act="editRec" data-kind="${ui.acct}" data-id="${x.id}">
        <div class="grow"><b>${esc(a)}</b><small>${esc(fday(x.date))}${b ? ' · ' + esc(b) : ''}</small></div>
        <div class="amt num">${money(x.amount)}</div>${ic('chevron-right', 'chev')}</li>`; }).join('')}</ul>`
      : empty({ txn: 'hand-coins', expense: 'truck', sale: 'indian-rupee' }[ui.acct], t('noEntries'))}</div></div>`;
};

VIEWS.more = () => {
  if (!ui.repFrom) { const d = new Date(); ui.repFrom = ymd(new Date(d.getFullYear(), d.getMonth(), 1)); ui.repTo = today(); }
  const inP = x => x.date >= ui.repFrom && x.date <= ui.repTo;
  const ms = db.milk.filter(inP), ss = db.sales.filter(inP), es = db.expenses.filter(inP);
  const bought = sum(ms, 'amount'), sold = sum(ss, 'amount'), exp = sum(es, 'amount'), profit = r2(sold - bought - exp);
  const s = db.settings;
  const rateCard = k => { const rc = s.rates[k]; return `
    <h3>${esc(t(k))}</h3>
    <label class="field">${esc(t('rateMode'))}<select id="rm_${k}" data-rate>
      ${[['fixed', 'modeFixed'], ['fat', 'modeFat'], ['fatsnf', 'modeFatSnf']].map(([v, l]) => `<option value="${v}"${rc.mode === v ? ' selected' : ''}>${esc(t(l))}</option>`).join('')}</select></label>
    <div class="row3" style="margin-bottom:6px">
      <label>${esc(t('fixedRate'))}<input id="rf_${k}" data-rate type="number" inputmode="decimal" step="0.01" min="0" value="${esc(rc.fixed)}"></label>
      <label>${esc(t('fatRate'))}<input id="ra_${k}" data-rate type="number" inputmode="decimal" step="0.01" min="0" value="${esc(rc.fatRate)}"></label>
      <label>${esc(t('snfRate'))}<input id="rs_${k}" data-rate type="number" inputmode="decimal" step="0.01" min="0" value="${esc(rc.snfRate)}"></label>
    </div><p class="note num" id="rx_${k}"></p>`; };
  const sec = (key, icon, title, body) => `<details class="card" data-sec="${key}"${ui.open.has(key) ? ' open' : ''}>
    <summary>${ic(icon)}<span>${esc(t(title))}</span>${ic('chevron-down', 'chev')}</summary><div class="body">${body}</div></details>`;
  const exportBtn = (v, l) => `<button class="btn btn-sm" data-act="csv" data-v="${v}">${ic('file-spreadsheet')}${esc(t(l))}</button>`;
  return `<div class="narrow">` + sec('report', 'chart-column', 'report', `
    <div class="row2"><label>${esc(t('from'))}<input type="date" id="rFrom" value="${ui.repFrom}"></label>
      <label>${esc(t('to'))}<input type="date" id="rTo" value="${ui.repTo}"></label></div>
    <dl class="kv"><dt>${esc(t('milkBought'))}</dt><dd>${qtyf(sum(ms, 'qty'))} L · ${money(bought)}</dd>
      <dt>${esc(t('milkSold'))}</dt><dd>${qtyf(sum(ss, 'qty'))} L · ${money(sold)}</dd>
      <dt>${esc(t('expenses'))}</dt><dd>${money(exp)}</dd>
      <dt class="tot">${esc(t('profit'))}</dt><dd class="tot${profit < 0 ? ' neg' : ''}">${money(profit)}</dd></dl>
    <div class="actions">${exportBtn('milk', 'exportMilk')}${exportBtn('bal', 'exportBal')}${exportBtn('exp', 'exportExp')}${exportBtn('sales', 'exportSales')}</div>`)
  + sec('rates', 'sliders-horizontal', 'rateChart', `${rateCard('cow')}${rateCard('buffalo')}
    <div class="actions"><button class="btn btn-primary" data-act="saveSettings">${esc(t('save'))}</button></div>`)
  + sec('backup', 'database-backup', 'backup', `
    <p class="note">${esc(t('dataNote'))}</p>
    <p class="note">${esc(t('lastBackup'))}: <b style="color:var(--ink)">${s.lastBackup ? esc(fdate(s.lastBackup.slice(0, 10))) : esc(t('never'))}</b></p>
    <div class="actions"><button class="btn btn-primary" data-act="backup">${ic('download')}${esc(t('downloadBackup'))}</button><button class="btn" data-act="restore">${ic('upload')}${esc(t('restoreBackup'))}</button></div>`)
  + sec('settings', 'settings', 'settings', `
    <label class="field">${esc(t('dairyName'))}<input id="sName" value="${esc(s.dairyName)}" maxlength="60" autocomplete="organization"></label>
    <div class="row2">
      <label>${esc(t('language'))}<select id="sLang">${Object.keys(I18N).map(k => `<option value="${k}"${s.lang === k ? ' selected' : ''}>${esc(I18N[k]._name)}</option>`).join('')}</select></label>
      <label>${esc(t('billCycle'))}<select id="sCycle">${[[10, 'days10'], [15, 'days15'], [30, 'monthly']].map(([v, l]) => `<option value="${v}"${+s.billDays === v ? ' selected' : ''}>${esc(t(l))}</option>`).join('')}</select></label>
    </div>
    <div class="actions"><button class="btn btn-primary" data-act="saveSettings">${esc(t('save'))}</button>
      <button class="btn btn-danger push" style="order:-1" data-act="deleteAll">${ic('trash-2')}${esc(t('deleteAll'))}</button></div>`)
  + `<p class="foot">${esc(t('app'))} ${APP_VERSION}</p></div>`;
};

/* ---------- entry form ---------- */
function entryVals() {
  return { farmer: $('#eFarmer')?.value || '', qty: num($('#eQty')?.value), fat: $('#eFat')?.value || '', snf: $('#eSnf')?.value || '', rate: num($('#eRate')?.value) };
}
function updateEntry(autoRate = true) {
  if (!$('#eFarmer')) return;
  const v = entryVals(), f = farmerById(v.farmer);
  if (autoRate && !ui.rateTouched && f) {
    const r = calcRate(f.type || 'cow', v.fat, v.snf);
    $('#eRate').value = r ? r.toFixed(2) : '';
    v.rate = r;
  }
  $('#eAmt').textContent = money(v.qty * v.rate);
  $('#eWarn').hidden = !(f && db.milk.some(m => m.farmer === f.id && m.date === ui.date && m.session === ui.session && m.id !== ui.editMilk));
}
const head = () => db.settings.dairyName ? `*${db.settings.dairyName}*` : '';
function slipText(m) {
  const f = farmerById(m.farmer);
  return [head(), `${fdate(m.date)} · ${sessName(m.session)}`, f ? `${f.name} (${f.code})` : '',
    `${t('litres')}: ${qtyf(m.qty)}`, [m.fat ? `${t('fat')}: ${m.fat}` : '', m.snf ? `${t('snf')}: ${m.snf}` : ''].filter(Boolean).join('  '),
    `${t('rate')}: ${money(m.rate)}`, `*${t('amount')}: ${money(m.amount)}*`].filter(Boolean).join('\n');
}
function billText(b, from, to) {
  return [head(), `${t('bill')}: ${b.f.name} (${b.f.code})`, `${t('period')}: ${fdate(from)} – ${fdate(to)}`,
    `${t('litres')}: ${qtyf(b.litres)}`, `${t('milkAmt')}: ${money(b.milkAmt)}`, `${t('opening')}: ${money(b.opening)}`,
    `${t('deductions')}: ${money(b.ded)}`, `${t('paid')}: ${money(b.paid)}`, `*${t('netPayable')}: ${money(b.net)}*`].filter(Boolean).join('\n');
}
function billHtml(b, from, to) {
  return `<div class="billdoc"><h3>${esc(db.settings.dairyName || t('app'))}</h3>
    <div class="meta"><span><b style="color:var(--ink)">${esc(b.f.name)}</b> (${esc(b.f.code)})${b.f.village ? ' · ' + esc(b.f.village) : ''}</span><span>${esc(fday(from))} – ${esc(fdate(to))}</span></div>
    ${b.pm.length ? `<div class="tablewrap"><table><thead><tr><th>${esc(t('date'))}</th><th></th><th class="r">${esc(t('litres'))}</th><th class="r">${esc(t('fat'))}</th><th class="r">${esc(t('snf'))}</th><th class="r">${esc(t('rate'))}</th><th class="r">${esc(t('amount'))}</th></tr></thead>
      <tbody>${b.pm.map(m => `<tr><td>${esc(fday(m.date))}</td><td>${esc(sessName(m.session))}</td><td class="r">${qtyf(m.qty)}</td><td class="r">${esc(m.fat || '–')}</td><td class="r">${esc(m.snf || '–')}</td><td class="r">${r2(m.rate).toFixed(2)}</td><td class="r">${r2(m.amount).toFixed(2)}</td></tr>`).join('')}
      <tr class="sum"><td>${esc(t('total'))}</td><td></td><td class="r">${qtyf(b.litres)}</td><td></td><td></td><td></td><td class="r">${r2(b.milkAmt).toFixed(2)}</td></tr></tbody></table></div>` : ''}
    ${b.pt.length ? `<table style="margin-top:8px"><tbody>${b.pt.map(x => `<tr><td>${esc(fday(x.date))}</td><td>${esc([t('s_' + x.type), x.note].filter(Boolean).join(' · '))}</td><td class="r">−${r2(x.amount).toFixed(2)}</td></tr>`).join('')}</tbody></table>` : ''}
    <dl class="kv"><dt>${esc(t('opening'))}</dt><dd>${money(b.opening)}</dd><dt>${esc(t('milkAmt'))}</dt><dd>${money(b.milkAmt)}</dd>
      <dt>${esc(t('deductions'))}</dt><dd>${minus(b.ded)}</dd><dt>${esc(t('paid'))}</dt><dd>${minus(b.paid)}</dd>
      <dt class="tot">${esc(t('netPayable'))}</dt><dd class="tot">${money(b.net)}</dd></dl></div>`;
}

/* ---------- record forms (farmer, txn, expense, sale) ---------- */
// field: [key, input type, label key, select options, option label prefix]
const FORMS = {
  farmer: { store: 'farmers', title: 'addFarmer', fields: [['code', 'text', 'code'], ['name', 'text', 'name'], ['phone', 'tel', 'phone'], ['village', 'text', 'village'], ['type', 'select', 'milkType', ['cow', 'buffalo'], '']] },
  txn: { store: 'txns', title: 'addTxn', fields: [['date', 'date', 'date'], ['farmer', 'farmer', 'farmer'], ['type', 'select', 'type', ['advance', 'deduction', 'payment'], ''], ['amount', 'number', 'amount'], ['note', 'text', 'note']] },
  expense: { store: 'expenses', title: 'addExpense', fields: [['date', 'date', 'date'], ['category', 'select', 'category', EXP_CATS, 'cat_'], ['amount', 'number', 'amount'], ['note', 'text', 'note']] },
  sale: { store: 'sales', title: 'addSale', fields: [['date', 'date', 'date'], ['buyer', 'text', 'buyer'], ['qty', 'number', 'litres'], ['rate', 'number', 'rate'], ['note', 'text', 'note']] }
};
function nextCode() { return String(db.farmers.reduce((mx, f) => Math.max(mx, Math.floor(num(f.code))), 0) + 1); }
function openForm(kind, rec = {}) {
  const F = FORMS[kind];
  ui.form = { kind, id: rec.id || null };
  const d = { date: today(), ...(kind === 'farmer' && !rec.id ? { code: nextCode(), type: 'cow' } : {}), ...rec };
  const field = ([k, ty, lab, opts, pre]) => {
    const v = d[k] ?? '';
    if (ty === 'select') return `<label>${esc(t(lab))}<select name="${k}">${opts.map(o => `<option value="${o}"${o === v ? ' selected' : ''}>${esc(t(pre + o))}</option>`).join('')}</select></label>`;
    if (ty === 'farmer') return `<label>${esc(t(lab))}<select name="${k}">${farmerOptions(v)}</select></label>`;
    const extra = ty === 'number' ? ' inputmode="decimal" step="0.01" min="0" placeholder="0.00"' : ty === 'tel' ? ' inputmode="tel" maxlength="15" autocomplete="off"' : ty === 'date' ? ` max="${today()}"` : ' maxlength="80" autocomplete="off"';
    return `<label>${esc(t(lab))}<input name="${k}" type="${ty}" value="${esc(v)}"${extra}></label>`;
  };
  openDlg(sheetHead(esc(t(rec.id ? 'edit' : F.title))) + `<form id="recForm" novalidate>${F.fields.map(field).join('')}
    <div class="actions end">${rec.id ? `<button type="button" class="btn btn-danger push" data-act="delRec">${ic('trash-2')}${esc(t('delete'))}</button>` : ''}
      <button type="button" class="btn" data-act="closeDlg">${esc(t('cancel'))}</button><button class="btn btn-primary">${esc(t('save'))}</button></div></form>`);
}
function submitForm(form) {
  if (!ui.form) return;
  const { kind, id } = ui.form, F = FORMS[kind];
  const v = Object.fromEntries([...new FormData(form)].map(([k, x]) => [k, String(x).trim()]));
  const fail = (msg, field) => { notify(t(msg), 'error'); form.elements[field]?.focus(); };
  for (const [k, ty] of F.fields) if (ty === 'number') v[k] = r2(num(v[k]));
  if (F.fields.some(f => f[0] === 'date') && !v.date) v.date = today();
  if (kind === 'farmer') {
    if (!v.name) return fail('nameReq', 'name');
    if (!v.code) v.code = nextCode();
    if (db.farmers.some(f => f.id !== id && String(f.code) === v.code)) return fail('codeUsed', 'code');
  }
  if (kind === 'txn' && !v.farmer) return fail('farmerReq', 'farmer');
  if ((kind === 'txn' || kind === 'expense') && !(v.amount > 0)) return fail('amountReq', 'amount');
  if (kind === 'sale') { if (!(v.qty > 0 && v.rate > 0)) return fail('qtyRateReq', v.qty > 0 ? 'rate' : 'qty'); v.amount = r2(v.qty * v.rate); }
  const store = db[F.store];
  if (id) Object.assign(store.find(x => x.id === id), v); else store.push({ id: uid(), ...v });
  closeDlg(); save(); notify(t('saved'));
}

function openPassbook(id) {
  const f = farmerById(id); if (!f) return;
  const rows = [
    ...db.milk.filter(m => m.farmer === id).map(m => ({ date: m.date, session: m.session, desc: `${sessName(m.session)} · ${qtyf(m.qty)} L × ${r2(m.rate).toFixed(2)}`, amt: num(m.amount) })),
    ...db.txns.filter(x => x.farmer === id).map(x => ({ date: x.date, session: 'Z', desc: [t('s_' + x.type), x.note].filter(Boolean).join(' · '), amt: -num(x.amount) }))
  ].sort(byDate);
  let run = 0; rows.forEach(r => { run = r2(run + r.amt); r.bal = run; });
  const shown = rows.slice(-80).reverse();
  openDlg(sheetHead(`${esc(f.name)} <small>· ${esc(f.code)}</small>`) + `
    <div class="balance"><span class="lbl">${esc(t(run < 0 ? 'farmerOwes' : 'payable'))}</span><b class="num${run < 0 ? ' neg' : ''}">${money(Math.abs(run))}</b>
      <span class="muted" style="font-size:13px">${esc([f.phone, f.village, t(f.type || 'cow')].filter(Boolean).join(' · '))}</span></div>
    <div class="actions" style="margin-top:0"><button class="btn btn-sm btn-primary" data-act="addRec" data-kind="txn" data-farmer="${id}">${ic('plus')}${esc(t('addTxn'))}</button>
      <button class="btn btn-sm" data-act="waStatement" data-id="${id}">${ic('send')}${esc(t('statement'))}</button>
      <button class="btn btn-sm" data-act="editFarmer" data-id="${id}">${ic('pencil')}${esc(t('edit'))}</button></div>
    ${shown.length ? `<div class="tablewrap" style="margin-top:14px"><table><thead><tr><th>${esc(t('date'))}</th><th></th><th class="r">${esc(t('amount'))}</th><th class="r">${esc(t('balance'))}</th></tr></thead>
      <tbody>${shown.map(r => `<tr><td style="white-space:nowrap">${esc(fday(r.date))}</td><td>${esc(r.desc)}</td><td class="r${r.amt < 0 ? ' neg' : ''}">${money(r.amt).replace('₹', '')}</td><td class="r">${money(r.bal).replace('₹', '')}</td></tr>`).join('')}</tbody></table></div>`
      : empty('receipt-text', t('noEntries'))}`);
}

/* ---------- actions ---------- */
const ACT = {
  tab: d => { ui.tab = d.v; ui.editMilk = null; render(); window.scrollTo(0, 0); },
  session: d => { ui.session = d.v; ui.editMilk = null; render(); },
  acct: d => { ui.acct = d.v; render(); },
  closeDlg,
  addFarmer: () => openForm('farmer'),
  editFarmer: d => openForm('farmer', farmerById(d.id)),
  passbook: d => openPassbook(d.id),
  addRec: d => openForm(d.kind, d.farmer ? { farmer: d.farmer } : {}),
  editRec: d => openForm(d.kind, db[FORMS[d.kind].store].find(x => x.id === d.id)),
  delRec: async () => {
    const { kind, id } = ui.form;
    if (kind === 'farmer' && (db.milk.some(m => m.farmer === id) || db.txns.some(x => x.farmer === id))) return notify(t('hasRecords'), 'error');
    if (!await confirmDelete()) return;
    const s = FORMS[kind].store; db[s] = db[s].filter(x => x.id !== id);
    closeDlg(); save();
  },
  saveMilk: () => {
    const v = entryVals();
    if (!v.farmer) { notify(t('farmerReq'), 'error'); return $('#eCode').focus(); }
    if (!(v.qty > 0) || !(v.rate > 0)) { notify(t('qtyRateReq'), 'error'); return $(v.qty > 0 ? '#eRate' : '#eQty').focus(); }
    const rec = { date: ui.date, session: ui.session, farmer: v.farmer, qty: r2(v.qty), fat: v.fat, snf: v.snf, rate: r2(v.rate), amount: r2(v.qty * v.rate) };
    let m;
    if (ui.editMilk) { m = db.milk.find(x => x.id === ui.editMilk); Object.assign(m, rec); }
    else { m = { id: uid(), ...rec }; db.milk.push(m); }
    ui.editMilk = null; ui.rateTouched = false; ui.lastSlip = m.id;
    save();
    notify(`${farmerById(m.farmer)?.name} · ${qtyf(m.qty)} L · ${money(m.amount)}`, 'ok', t('sendSlip'), 'waSlip');
  },
  editMilk: d => {
    const m = db.milk.find(x => x.id === d.id); if (!m) return;
    ui.editMilk = m.id; ui.rateTouched = true; render();
    const f = farmerById(m.farmer);
    $('#eCode').value = f?.code ?? ''; $('#eFarmer').value = m.farmer; $('#eQty').value = m.qty; $('#eFat').value = m.fat; $('#eSnf').value = m.snf; $('#eRate').value = m.rate;
    updateEntry(false); window.scrollTo(0, 0); $('#eQty').focus();
  },
  cancelEdit: () => { ui.editMilk = null; ui.rateTouched = false; render(); },
  delMilk: async d => {
    if (!await confirmDelete()) return;
    db.milk = db.milk.filter(x => x.id !== d.id); ui.editMilk = null; ui.rateTouched = false; save();
  },
  waSlip: () => { const m = db.milk.find(x => x.id === ui.lastSlip); if (m) whatsapp(farmerById(m.farmer)?.phone, slipText(m)); },
  viewBill: d => {
    const b = billFor(farmerById(d.id), ui.billFrom, ui.billTo);
    openDlg(sheetHead(esc(t('bill'))) + billHtml(b, ui.billFrom, ui.billTo) + `<div class="actions end">
      <button class="btn" data-act="printBill" data-id="${d.id}">${ic('printer')}${esc(t('print'))}</button>
      <button class="btn btn-primary" data-act="waBill" data-id="${d.id}">${ic('send')}${esc(t('sendBill'))}</button></div>`);
  },
  printBill: d => printHtml(billHtml(billFor(farmerById(d.id), ui.billFrom, ui.billTo), ui.billFrom, ui.billTo)),
  printAll: () => printHtml(billsFor(ui.billFrom, ui.billTo).map(b => billHtml(b, ui.billFrom, ui.billTo)).join('')),
  waBill: d => { const f = farmerById(d.id); whatsapp(f.phone, billText(billFor(f, ui.billFrom, ui.billTo), ui.billFrom, ui.billTo)); },
  waStatement: d => { const f = farmerById(d.id), [from, to] = cyclePeriod(); whatsapp(f.phone, billText(billFor(f, from, to), from, to)); },
  payBill: d => { const b = billFor(farmerById(d.id), ui.billFrom, ui.billTo); openForm('txn', { farmer: d.id, type: 'payment', amount: b.net > 0 ? b.net : '' }); },
  csv: d => {
    const name = id => farmerById(id)?.name ?? '', code = id => farmerById(id)?.code ?? '';
    if (d.v === 'milk') csv([['Date', 'Session', 'Code', 'Farmer', 'Litres', 'Fat', 'SNF', 'Rate', 'Amount'], ...[...db.milk].sort(byDate).map(m => [m.date, m.session === 'M' ? 'Morning' : 'Evening', code(m.farmer), name(m.farmer), m.qty, m.fat, m.snf, m.rate, m.amount])], 'milk-entries.csv');
    if (d.v === 'bal') csv([['Code', 'Name', 'Phone', 'Village', 'Milk type', 'Total litres', 'Milk amount', 'Advances+deductions', 'Paid', 'Balance payable'], ...[...db.farmers].sort(codeSort).map(f => { const ms = db.milk.filter(m => m.farmer === f.id), ts = db.txns.filter(x => x.farmer === f.id); return [f.code, f.name, f.phone, f.village, f.type, sum(ms, 'qty'), sum(ms, 'amount'), sum(ts.filter(x => x.type !== 'payment'), 'amount'), sum(ts.filter(x => x.type === 'payment'), 'amount'), balance(f.id)]; })], 'farmer-balances.csv');
    if (d.v === 'exp') csv([['Date', 'Category', 'Note', 'Amount'], ...db.expenses.map(e => [e.date, e.category, e.note, e.amount])], 'expenses.csv');
    if (d.v === 'sales') csv([['Date', 'Buyer', 'Litres', 'Rate', 'Amount', 'Note'], ...db.sales.map(s => [s.date, s.buyer, s.qty, s.rate, s.amount, s.note])], 'milk-sales.csv');
  },
  backup: () => {
    db.settings.lastBackup = new Date().toISOString();
    persist();
    download(`milk-backup-${today()}.json`, JSON.stringify(db, null, 2), 'application/json');
    render();
  },
  restore: () => $('#restoreFile').click(),
  saveSettings: () => {
    const s = db.settings;
    s.dairyName = $('#sName').value.trim(); s.lang = $('#sLang').value; s.billDays = +$('#sCycle').value;
    for (const k of ['cow', 'buffalo']) s.rates[k] = { mode: $('#rm_' + k).value, fixed: $('#rf_' + k).value, fatRate: $('#ra_' + k).value, snfRate: $('#rs_' + k).value };
    ui.billFrom = ''; save(); notify(t('settingsSaved'));
  },
  deleteAll: async () => {
    if (!await ask({ title: t('deleteAll'), text: t('deleteAllPrompt'), ok: t('delete'), danger: true, require: 'DELETE' })) return;
    const lang = db.settings.lang; db = blankDb(); db.settings.lang = lang; save();
  }
};

function rateExamples() {
  for (const k of ['cow', 'buffalo']) {
    const el = $('#rx_' + k); if (!el) continue;
    const mode = $('#rm_' + k).value, fx = num($('#rf_' + k).value), fa = num($('#ra_' + k).value), sn = num($('#rs_' + k).value);
    const fat = k === 'cow' ? 4 : 6.5, snf = k === 'cow' ? 8.5 : 9;
    const r = mode === 'fixed' ? fx : mode === 'fat' ? fat * fa : fat * fa + snf * sn;
    el.textContent = `${t('example')}: ${t('fat')} ${fat}, ${t('snf')} ${snf} = ${money(r)} / L`;
  }
}

/* ---------- events ---------- */
document.addEventListener('click', e => {
  const el = e.target.closest('[data-act]');
  if (!el) return;
  e.preventDefault();
  const fn = ACT[el.dataset.act];
  if (fn) Promise.resolve(fn(el.dataset, el)).catch(err => { console.error(err); notify(t('errorGeneric'), 'error'); });
});
document.addEventListener('submit', e => { e.preventDefault(); if (e.target.id === 'recForm') submitForm(e.target); });
document.addEventListener('input', e => {
  const id = e.target.id;
  if (id === 'eCode') {
    const f = db.farmers.find(x => String(x.code) === e.target.value.trim());
    $('#eFarmer').value = f ? f.id : ''; updateEntry();
  } else if (id === 'eRate') { ui.rateTouched = e.target.value !== ''; updateEntry(false); }
  else if (['eQty', 'eFat', 'eSnf'].includes(id)) updateEntry();
  else if (id === 'fSearch') { ui.search = e.target.value; $('#fList').innerHTML = farmerListHtml(filterFarmers(ui.search.trim().toLowerCase())); }
  else if (e.target.matches('[data-rate]')) rateExamples();
});
document.addEventListener('change', e => {
  const id = e.target.id, v = e.target.value;
  if (id === 'eFarmer') { $('#eCode').value = farmerById(v)?.code ?? ''; updateEntry(); if (v) $('#eQty').focus(); }
  else if (id === 'eDate') { ui.date = v || today(); ui.editMilk = null; render(); }
  else if (id === 'bFrom' || id === 'bTo') { if (v) { ui[id === 'bFrom' ? 'billFrom' : 'billTo'] = v; render(); } }
  else if (id === 'rFrom' || id === 'rTo') { if (v) { ui[id === 'rFrom' ? 'repFrom' : 'repTo'] = v; render(); } }
  else if (e.target.matches('[data-rate]')) rateExamples();
  else if (id === 'restoreFile') restoreFrom(e.target);
});
// On the entry form, Enter moves to the next field and saves from the rate field.
document.addEventListener('keydown', e => {
  if (e.key !== 'Enter') return;
  const order = ['eCode', 'eQty', 'eFat', 'eSnf', 'eRate'], i = order.indexOf(e.target.id);
  if (i < 0) return;
  e.preventDefault();
  if (i === order.length - 1) ACT.saveMilk(); else $('#' + order[i + 1]).focus();
});
$('#dlg').addEventListener('close', () => { ui.form = null; });
$('#dlg').addEventListener('click', e => { if (e.target === e.currentTarget) closeDlg(); }); // tap outside the sheet
// Remember which sections of the More screen are open ("toggle" does not bubble, so capture it).
document.addEventListener('toggle', e => {
  const k = e.target.dataset?.sec; if (!k) return;
  if (e.target.open) ui.open.add(k); else ui.open.delete(k);
}, true);
window.addEventListener('afterprint', () => { $('#print').innerHTML = ''; });
window.addEventListener('error', e => console.error(e.error || e.message));

async function restoreFrom(input) {
  const file = input.files[0]; input.value = '';
  if (!file) return;
  let obj;
  try {
    obj = JSON.parse(await file.text());
    if (!obj || !Array.isArray(obj.farmers) || !Array.isArray(obj.milk)) throw new Error('shape');
  } catch (err) { return notify(t('badFile'), 'error'); }
  if (!await ask({ title: t('restoreBackup'), text: t('restoreConfirm'), ok: t('restoreBackup'), danger: true })) return;
  db = normalize(obj); save(); notify(t('restored'));
}

/* ---------- render ---------- */
function render() {
  document.documentElement.lang = db.settings.lang;
  const name = db.settings.dairyName || t('app');
  document.title = name;
  $('#logo').innerHTML = ic('droplet');
  $('#title').textContent = ui.tab === 'entry' ? name : t(ui.tab);
  $('#sub').textContent = fdate(today());
  $('#nav').innerHTML = `<div class="brand"><span class="logo">${ic('droplet')}</span><b>${esc(name)}</b></div>` +
    TABS.map(([k, icon]) => `<button data-act="tab" data-v="${k}" class="${ui.tab === k ? 'on' : ''}"${ui.tab === k ? ' aria-current="page"' : ''}>${ic(icon)}<span>${esc(t(k))}</span></button>`).join('');
  $('#view').innerHTML = VIEWS[ui.tab]();
  if (ui.tab === 'entry' && $('#eCode')) { updateEntry(); if (!$('#dlg').open && matchMedia('(pointer:fine)').matches) $('#eCode').focus(); }
  if (ui.tab === 'more') rateExamples();
}

render();
if (recovered) notify(t('recovered'), 'error');
if (navigator.storage?.persist) navigator.storage.persist().catch(() => {});
if ('serviceWorker' in navigator && location.protocol.startsWith('http')) navigator.serviceWorker.register('sw.js').catch(() => {});
