'use strict';
// If one of the app's files did not arrive (a dropped connection), say so and try once more instead of showing a broken screen.
if ([typeof ICONS, typeof I18N, typeof Store, typeof Sync, typeof Pub].includes('undefined')) {
  const tried = sessionStorage.getItem('milk.reload') === '1';
  sessionStorage.setItem('milk.reload', tried ? '2' : '1');
  const v = document.getElementById('view');
  if (v) { v.textContent = ''; const p = document.createElement('p'); p.style.cssText = 'padding:32px 20px;text-align:center;font:16px system-ui'; p.textContent = 'My Dairy could not load fully. Check the internet connection. '; const b = document.createElement('button'); b.textContent = 'Try again'; b.style.cssText = 'display:block;margin:16px auto;padding:10px 22px;font:inherit'; b.onclick = () => location.reload(); p.appendChild(b); v.appendChild(p); }
  if (!tried) setTimeout(() => location.reload(), 1200);
  throw new Error('app files missing');
}
try { sessionStorage.removeItem('milk.reload'); } catch (e) { /* ignore */ }
/* Milk Collection — offline-first web app. Data lives on this device (see store.js) and syncs when signed in (sync.js). */

const APP_VERSION = '10.4.0';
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
const r2 = n => { if (typeof n !== 'number' || !isFinite(n)) n = num(n); return Math.round((n + Number.EPSILON) * 100) / 100; };   // text or a damaged value counts as its number, or 0
// Formatters are built once: making a new one for every amount and date was the slowest part of long lists.
const NF2 = new Intl.NumberFormat('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }), NF0 = new Intl.NumberFormat('en-IN');
const money = n => (r2(n) < 0 ? '−' : '') + '₹' + NF2.format(Math.abs(r2(n)));
/** Big totals in narrow summary cards drop the paise so they fit: ₹61,140 instead of ₹61,140.14. */
const rs0 = n => (r2(n) < 0 ? '−' : '') + '₹' + NF0.format(Math.round(Math.abs(r2(n))));   // whole rupees, for big numbers
const moneyShort = n => Math.abs(r2(n)) >= 10000 ? money(Math.round(r2(n))).replace(/\.00$/, '') : money(n);
const minus = n => money(-Math.abs(r2(n)) || 0);
const qtyf = n => r2(n).toFixed(2);
/** Litres x rate, worked in whole paise from the rounded figures the slip shows, so 1.05 L x 31.90 is 33.50 and never 33.49. */
const amt2 = (qty, rate) => Math.round(Math.round(r2(qty) * 100) * Math.round(r2(rate) * 100) / 100) / 100;
const sum = (arr, k) => r2(arr.reduce((s, x) => s + num(x[k]), 0));
const ic = (name, cls = '') => `<svg class="ic${cls ? ' ' + cls : ''}" viewBox="0 0 256 256" aria-hidden="true">${ICONS[name] || ''}</svg>`;

const EXP_CATS = ['transport', 'electricity', 'labour', 'equipment', 'feed', 'other'];
const blankRates = () => ({ mode: 'fixed', fixed: '', fatRate: '', snfRate: '', table: '' });
const blankDb = () => ({
  v: 2,
  settings: { dairyName: '', lang: 'en', theme: 'auto', slipVia: 'wa', quality: 'snf', billDays: 10, lastBackup: '', rates: { cow: blankRates(), buffalo: blankRates() } },
  farmers: [], milk: [], txns: [], expenses: [], sales: [], ptx: [], oadv: [], loans: [], stock: [], log: []
});

function normalize(obj) {
  const base = blankDb();
  const out = { ...base, ...obj, settings: { ...base.settings, ...(obj.settings || {}) } };
  out.settings.rates = {
    cow: { ...blankRates(), ...(obj.settings?.rates?.cow || {}) },
    buffalo: { ...blankRates(), ...(obj.settings?.rates?.buffalo || {}) }
  };
  if (!I18N[out.settings.lang]) out.settings.lang = 'en';
  if (!['auto', 'light', 'dark'].includes(out.settings.theme)) out.settings.theme = 'auto';
  // Every list holds records only. Anything else (a damaged file, a half-written copy) is dropped here, once, on the
  // way in, so that no screen ever has to cope with it.
  for (const k of ['farmers', 'milk', 'txns', 'expenses', 'sales', 'ptx', 'oadv', 'loans', 'stock', 'log']) {
    if (!Array.isArray(out[k])) out[k] = [];
    else if (out[k].some(x => !x || typeof x !== 'object' || Array.isArray(x))) out[k] = out[k].filter(x => x && typeof x === 'object' && !Array.isArray(x));
  }
  tidyRecords(out);
  return out;
}

/** Brings records to the types the screens rely on. A healthy register passes through untouched; a damaged value
    (from an old version, a hand-edited backup, a half-written copy) is repaired instead of breaking a screen.
    Nothing is dropped and no amount is changed. */
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/, ID_OK = /^[\w-]{1,120}$/;
const plainId = v => String(v).replace(/[^\w-]/g, '_').slice(0, 120) || 'fix';   // ids are letters, digits, dash and underscore only
const TEXT_FIELDS = { farmers: ['name', 'code', 'village', 'phone', 'note'], milk: ['farmer'], txns: ['farmer', 'type', 'note'], expenses: ['category', 'note'], sales: ['buyer', 'note'], ptx: ['buyer', 'type', 'note'], oadv: ['person', 'type', 'note'], loans: ['farmer', 'note'], stock: ['item', 'note'] };
function tidyRecords(o) {
  const str = v => v == null ? '' : typeof v === 'object' ? '' : String(v);
  let n = 0;
  for (const k in TEXT_FIELDS) {
    const fields = TEXT_FIELDS[k], dated = k !== 'farmers';
    for (const r of o[k]) {
      if (typeof r.id !== 'string' || !r.id) { r.id = r.id == null || typeof r.id === 'object' ? 'fix' + Date.now().toString(36) + (n++).toString(36) : String(r.id); }
      if (!ID_OK.test(r.id)) r.id = plainId(r.id);
      if (typeof r.farmer === 'string' && r.farmer && !ID_OK.test(r.farmer)) r.farmer = plainId(r.farmer);
      if (dated && (typeof r.date !== 'string' || !DAY_RE.test(r.date))) r.date = ymd(new Date());
      for (const f of fields) if (typeof r[f] !== 'string' && (r[f] !== undefined || f === 'farmer' || f === 'name' || f === 'code')) r[f] = str(r[f]);
    }
  }
  for (const m of o.milk) if (m.session !== 'M' && m.session !== 'E') m.session = 'M';
  for (const f of o.farmers) { if (f.type !== 'buffalo' && f.type !== 'cow') f.type = 'cow'; if (f.photo && !/^data:image\//.test(String(f.photo))) f.photo = ''; }
  for (const e of o.log) { if (typeof e.t !== 'number' || !isFinite(e.t)) e.t = 0; if (typeof e.text !== 'string') e.text = str(e.text); }
  if (![10, 15, 30].includes(+o.settings.billDays)) o.settings.billDays = 10;
  for (const f of ['dairyName', 'receiptLine']) if (o.settings[f] != null && typeof o.settings[f] !== 'string') o.settings[f] = str(o.settings[f]);
}

/* ---------- storage ---------- */
let db = blankDb();
let recovered = false;
function loadDb() {
  idxGen++;
  const read = k => { try { const raw = Store.get(k); return raw ? normalize(JSON.parse(raw)) : null; } catch (e) { console.error(e); return null; } };
  const main = read(KEY);
  if (main) { db = main; promoteRates(); if (migrateAdvances()) persist(); lastSaved = JSON.stringify(db); return; }
  const snap = read(SNAP_KEY);           // main copy missing or unreadable: fall back to the daily snapshot
  if (snap) { db = snap; recovered = true; }
  migrateAdvances();                     // a new, empty register simply gets marked as using the current model
}

function persist() {
  idxGen++;
  if (window.milkStale) return false;   // another window of the app has taken over: this one no longer writes
  if (Store.get(SNAP_DATE_KEY) !== today()) {     // once a day keep the register as it was before the first change
    const prev = Store.get(KEY);
    if (prev) { Store.set(SNAP_KEY, prev); keepCopy('day'); }
    Store.set(SNAP_DATE_KEY, today());
  }
  lastSaved = JSON.stringify(db);
  return Store.set(KEY, lastSaved);
}
let lastSaved = '';
// Theme, language and the backup date may change on a view-only register; nothing else may.
const sansLocal = o => JSON.stringify({ ...o, settings: { ...o.settings, theme: undefined, lang: undefined, lastBackup: undefined } });
const save = () => {
  idxGen++;
  if (!Sync.plan().active && lastSaved && sansLocal(JSON.parse(lastSaved)) !== sansLocal(db)) { planBlocked(); return false; }
  logSettings(); persist(); render(); Sync.touch();
  return true;
};
let blockedAt = 0;
/** A change was tried after the plan ended: put the register back as saved and say how to continue. */
function planBlocked() {
  blockedAt = Date.now();
  loadDb(); markSettings(); closeDlg(); ui.editMilk = null; render();
  ask({ title: t('viewOnly'), text: t('viewOnlyNote'), ok: t('enterCode') }).then(go => { if (go) { ui.tab = 'more'; ui.sub = 'plan'; render(); } });
}

/* ---------- saved copies: never lose the register ----------
   Kept on this device (compressed): one per day for 7 days, plus the 3 latest taken before a restore and before
   "delete all". The cloud keeps one per day for 30 days (sync.js). Restoring only adds back what is missing. */
const COPIES_KEY = KEY + '.copies';
const COLLS = ['farmers', 'milk', 'txns', 'expenses', 'sales', 'ptx', 'oadv', 'loans', 'stock', 'log'];
const counts = o => ({ f: (o.farmers || []).length, m: (o.milk || []).length, x: (o.txns || []).length });
async function pack(s) {
  if (typeof CompressionStream === 'undefined') return 'j:' + s;
  const u = new Uint8Array(await new Response(new Blob([s]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer());
  let b = ''; for (let i = 0; i < u.length; i += 0x8000) b += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000));
  return 'z:' + btoa(b);
}
async function unpack(z) {
  z = String(z || '');
  if (z.startsWith('j:')) return z.slice(2);
  const bin = atob(z.slice(2)), u = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
  return new Response(new Blob([u]).stream().pipeThrough(new DecompressionStream('gzip'))).text();
}
const copyList = () => { try { return JSON.parse(Store.get(COPIES_KEY) || '[]') || []; } catch (e) { return []; } };
async function keepCopy(why) {
  const raw = Store.get(KEY); if (!raw) return;          // read now, before anything changes it
  try {
    const n = counts(JSON.parse(raw)); if (!n.f && !n.m) return;
    const k = `${KEY}.copy.${why}.${Date.now()}`;
    Store.set(k, await pack(raw));
    let list = [...copyList(), { k, t: Date.now(), why, n }];
    const keep = new Set(), by = w => list.filter(c => c.why === w).sort((p, q) => q.t - p.t);
    by('day').slice(0, 7).forEach(c => keep.add(c.k));
    for (const w of new Set(list.map(c => c.why))) if (w !== 'day') by(w).slice(0, 3).forEach(c => keep.add(c.k));
    for (const c of list) if (!keep.has(c.k)) Store.remove(c.k);
    list = list.filter(c => keep.has(c.k));
    Store.set(COPIES_KEY, JSON.stringify(list));
  } catch (e) { console.error(e); }
}
/** Put back every record of a saved copy that is missing here. Nothing here is changed or removed. */
async function mergeRestore(obj, source) {
  await keepCopy('restore');
  const src = normalize(obj), wasEmpty = !db.farmers.length && !db.milk.length;
  migrateAdvances(src);   // a backup from an older version is brought to today's way of keeping advances first
  let added = 0;
  for (const c of COLLS) {
    const have = new Set(db[c].map(x => x.id));
    for (const x of src[c]) if (x && x.id && !have.has(x.id)) { db[c].push(x); have.add(x.id); if (c !== 'log') added++; }
  }
  db.log.sort((p, q) => (p.t || 0) - (q.t || 0));
  if (wasEmpty) { const { theme, lang } = db.settings; db.settings = { ...src.settings, theme, lang }; markSettings(); }
  logChange('restore', 'system', `${source} · ${t('putBackN')}: ${added}`);
  save();
  notify(`${t('putBackN')}: ${added}`, 'ok');
}

const t = k => (I18N[db.settings.lang] || {})[k] ?? I18N.en[k] ?? k;
const locale = () => ({ en: 'en-IN', hi: 'hi-IN', mr: 'mr-IN', gu: 'gu-IN' }[db.settings.lang] || 'en-IN') + '-u-nu-latn';
const toDate = s => { const [y, m, d] = String(s).split('-').map(Number); return new Date(y, (m || 1) - 1, d || 1); };
const DFS = new Map();
const dfmt = (loc, year) => { const k = loc + (year ? '|y' : ''); let f = DFS.get(k); if (!f) DFS.set(k, f = new Intl.DateTimeFormat(loc, year ? { day: 'numeric', month: 'short', year: 'numeric' } : { day: 'numeric', month: 'short' })); return f; };
const dshow = (s, year) => { if (!s) return ''; const d = toDate(s); return isNaN(d) ? String(s) : dfmt(locale(), year).format(d); };   // a damaged date is shown as written, never an error
const fdate = s => dshow(s, true);
const fday = s => dshow(s, false);

const ui = {
  tab: 'home', sub: '', fFilter: 'all', bFilter: 'all', date: today(), session: new Date().getHours() < 13 ? 'M' : 'E',
  autoDay: true,   // the entry screen follows today's date and shift until the user picks another
  editMilk: null, rateTouched: false, search: '', acct: 'txn',
  billFrom: '', billTo: '', repFrom: '', repTo: '', form: null, lastSlip: null,
  bonFrom: '', bonTo: '', bonRate: '', rateType: 'cow', authTab: 'phone', otpFor: '', farmer: '', fTab: 'milk', fp: 'thisCycle', role: 'owner', rateEdit: 'now'
};

/* ---------- domain ---------- */
/* ---------- entries grouped by farmer ----------
   Home, Farmers, Bills and the reports need each farmer's milk and account entries. Reading the whole register once per
   farmer made those screens slow on a big register, so the entries are grouped once and regrouped after any change. */
let idxGen = 0;
const IDX = { g: -1 }, NONE = Object.freeze([]);
function idx() {
  const m = db.milk, x = db.txns, f = db.farmers;
  if (IDX.g === idxGen && IDX.m === m && IDX.x === x && IDX.f === f && IDX.ml === m.length && IDX.xl === x.length && IDX.fl === f.length) return IDX;
  const fm = new Map(), ft = new Map(), fi = new Map(), dm = new Map();
  for (const r of m) { const a = fm.get(r.farmer); if (a) a.push(r); else fm.set(r.farmer, [r]); const b = dm.get(r.date); if (b) b.push(r); else dm.set(r.date, [r]); }
  for (const r of x) { const a = ft.get(r.farmer); if (a) a.push(r); else ft.set(r.farmer, [r]); }
  for (const r of f) if (!fi.has(r.id)) fi.set(r.id, r);
  return Object.assign(IDX, { g: idxGen, m, x, f, ml: m.length, xl: x.length, fl: f.length, fm, ft, fi, dm });
}
const milkOf = fid => idx().fm.get(fid) || NONE;
const txnsOf = fid => idx().ft.get(fid) || NONE;
/** Milk entries of one day, in the order they were written. Read only: copy before sorting. */
const milkOn = date => idx().dm.get(date) || NONE;
const farmerById = id => idx().fi.get(id);
const farmerLabel = f => f ? `${f.code} · ${f.name}` : '—';
const sessName = s => t(s === 'M' ? 'morning' : 'evening');
const codeSort = (a, b) => (num(a.code) - num(b.code)) || String(a.code).localeCompare(String(b.code));
const SESSION_ORDER = { M: 0, E: 1 };
const byDate = (a, b) => String(a.date || '').localeCompare(String(b.date || '')) || ((SESSION_ORDER[a.session] ?? 2) - (SESSION_ORDER[b.session] ?? 2));

/** Rate table text: one "fat rate" pair per line, separated by space, tab, = or : */
function parseTable(text) {
  return String(text || '').split(/\r?\n/).map(l => l.trim().split(/[\s=:;]+/).map(Number))
    .filter(a => a.length >= 2 && a[0] > 0 && a[1] > 0).map(a => [a[0], a[1]]).sort((a, b) => a[0] - b[0]);
}
function tableRate(text, fat) {
  const rows = parseTable(text), f = num(fat);
  if (!rows.length || !f) return 0;
  let r = rows[0][1];
  for (const [k, v] of rows) if (f + 1e-9 >= k) r = v;
  return r;
}
/** Transactions reduce what the dairy owes, except a bonus, which adds to it. */
/* Farmer account entries and what they do to the amount payable:
   payment, deduction, feed, advcut (advance recovered from a bill) reduce it; bonus adds to it;
   advance (cash given) does not touch it. An advance is tracked on its own and recovered by advcut entries, bill by bill. */
// "Given" entries (cash advance, feed) do not touch the payable amount. They build up a due that the owner
// recovers bill by bill with the matching "cut" entry (advcut, feedcut), which does reduce the payable amount.
const GIVEN = new Set(['advance', 'feed']);
const DUES = { adv: ['advance', 'advcut', 'cut-'], feed: ['feed', 'feedcut', 'fcut-'] };
const tsum = arr => r2(arr.reduce((a, x) => a + (x.type === 'bonus' ? -1 : GIVEN.has(x.type) ? 0 : 1) * num(x.amount), 0));
/** What a farmer still has to return of an advance ('adv') or of feed taken ('feed'), optionally as at a date. */
function dueLeft(kind, fid, upto) {
  const [given, cutT] = DUES[kind]; let g = 0, c = 0;
  for (const x of txnsOf(fid)) if (!upto || x.date <= upto) { if (x.type === given) g += num(x.amount); else if (x.type === cutT) c += num(x.amount); }
  return r2(r2(g) - r2(c));
}
const advLeft = (fid, upto) => dueLeft('adv', fid, upto);
const feedLeft = (fid, upto) => dueLeft('feed', fid, upto);
/** One-time conversions from older versions. Every farmer's payable balance stays exactly the same. */
function migrateAdvances(d = db) {
  const v = +d.settings.advModel || 1;
  if (v >= 3) return false;
  const add = [], has = id => d.txns.some(y => y.id === id);
  if (v < 2) {   // advances used to come off the balance at once
    for (const x of d.txns) {
      if (x.loan) x.type = 'advcut';
      else if (x.type === 'deduction' && x.item) x.type = 'feed';
      else if (x.type === 'advance' && !has('cut-old-' + x.id)) add.push({ id: 'cut-old-' + x.id, date: x.date, farmer: x.farmer, type: 'advcut', amount: x.amount, note: '' });
    }
    for (const l of d.loans) if (!has('adv-' + l.id)) add.push({ id: 'adv-' + l.id, date: l.date, farmer: l.farmer, type: 'advance', amount: l.amount, note: l.note || '' });
    d.loans = [];
  }
  // feed used to come off the balance at once: record it as already recovered in full
  for (const x of d.txns) if (x.type === 'feed' && !has('fcut-old-' + x.id)) add.push({ id: 'fcut-old-' + x.id, date: x.date, farmer: x.farmer, type: 'feedcut', amount: x.amount, note: '' });
  d.txns.push(...add); d.settings.advModel = 3;
  return true;
}
/* Fat x SNF rate chart: rc.grid = { f0, s0, cells } with fat and SNF counted in tenths (3.5 -> 35). */
const GRID_DEF = {
  cow: { f0: 2.5, f1: 6, s0: 7.5, s1: 9.5, bf: 3.5, bs: 8.5, rate: '', fUp: 0.3, fDn: 0.5, sUp: 0.3, sDn: 0.5 },
  buffalo: { f0: 5, f1: 10, s0: 8, s1: 10, bf: 6, bs: 9, rate: '', fUp: 0.6, fDn: 0.6, sUp: 0.3, sDn: 0.5 }
};
const tenths = v => Math.round(num(v) * 10);
function buildGrid(g) {
  const f0 = tenths(g.f0), f1 = tenths(g.f1), s0 = tenths(g.s0), s1 = tenths(g.s1), bf = tenths(g.bf), bs = tenths(g.bs);
  const cells = [];
  for (let f = f0; f <= f1; f++) {
    const row = [];
    for (let sn = s0; sn <= s1; sn++) {
      const r = num(g.rate) + (f - bf) * num(f >= bf ? g.fUp : g.fDn) + (sn - bs) * num(sn >= bs ? g.sUp : g.sDn);
      row.push(Math.max(0, r2(r)));
    }
    cells.push(row);
  }
  return { f0, s0, cells };
}
function gridRate(rc, fat, snf) {
  const g = rc.grid;
  if (!g || !Array.isArray(g.cells) || !g.cells.length || !num(fat)) return 0;
  const clamp = (v, n) => Math.min(n - 1, Math.max(0, v));
  const row = g.cells[clamp(tenths(fat) - g.f0, g.cells.length)] || [];
  const sn = num(snf) ? tenths(snf) : tenths(rc.gen?.bs ?? 0) || g.s0;   // no SNF typed: use the base SNF column
  return num(row[clamp(sn - g.s0, row.length)]);
}
function rateOf(rc, fat, snf) {
  let r = 0;
  if (rc.mode === 'grid') r = gridRate(rc, fat, snf);
  else if (rc.mode === 'table') r = tableRate(rc.table, fat);
  else if (rc.mode === 'fixed') r = num(rc.fixed);
  else if (rc.mode === 'fat') r = num(fat) * num(rc.fatRate);
  else r = num(fat) * num(rc.fatRate) + num(snf) * num(rc.snfRate);
  return r > 0 ? r2(r) : 0;
}
/** The rates that apply on a date: an upcoming chart takes over from its start date. */
const ratesOn = (type, date) => {
  const rc = db.settings.rates[type] || db.settings.rates.cow, up = rc.upcoming;
  if (up && up.cfg && (date || today()) >= up.from) return up.cfg;
  if (rc.prev && rc.prev.cfg && date && date < rc.prev.until) return rc.prev.cfg;   // a missed entry for a day before the change
  return rc;
};
const calcRate = (type, fat, snf, date) => rateOf(ratesOn(type, date), fat, snf);
/** The chart the rate screen is editing: the current one, or the scheduled one. */
const rcCur = () => { const rc = db.settings.rates[ui.rateType]; return ui.rateEdit === 'next' && rc.upcoming ? rc.upcoming.cfg : rc; };
function promoteRates() {   // once a scheduled chart's date arrives it becomes the current chart
  for (const k of ['cow', 'buffalo']) { const up = db.settings.rates[k].upcoming; if (up && up.cfg && today() >= up.from) { const { upcoming, prev, ...was } = db.settings.rates[k]; db.settings.rates[k] = { ...blankRates(), ...up.cfg, prev: { until: up.from, cfg: was } }; } }
}
const clrMode = () => db.settings.quality === 'clr';
/** SNF from a lactometer reading: CLR / 4 + 0.25 x fat + 0.44. */
const snfFromClr = (clr, fat) => num(clr) > 0 && num(fat) > 0 ? (num(clr) / 4 + 0.25 * num(fat) + 0.44).toFixed(1) : '';
const ratesConfigured = () => ['cow', 'buffalo'].some(k => calcRate(k, 4, 8.5) > 0);

/** Amount the dairy owes the farmer. Negative means the farmer owes the dairy. */
function balance(fid, before) {
  const ok = x => !before || x.date < before;
  return r2(sum(milkOf(fid).filter(ok), 'amount') - tsum(txnsOf(fid).filter(ok)));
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
  const inP = x => x.date >= from && x.date <= to;
  const pm = milkOf(f.id).filter(inP).sort(byDate), pt = txnsOf(f.id).filter(inP).sort(byDate);
  const opening = balance(f.id, from);
  const litres = sum(pm, 'qty'), milkAmt = sum(pm, 'amount');
  const of = k => sum(pt.filter(x => x.type === k), 'amount');
  const ded = of('deduction'), feed = of('feed'), fcut = of('feedcut'), cut = of('advcut'), adv = of('advance'), paid = of('payment'), bonus = of('bonus');
  return { f, pm, pt, opening, litres, milkAmt, ded, feed, fcut, cut, adv, paid, bonus, advLeft: advLeft(f.id, to), feedLeft: feedLeft(f.id, to), net: r2(opening + milkAmt + bonus - ded - fcut - cut - paid) };
}
/** Read-only copy of one farmer's last three months, published for the farmer page. */
function portalPayload(f) {
  const since = addDays(today(), -92), mine = x => x.date >= since;
  const cycles = []; let p = cyclePeriod();
  for (let i = 0; i < 9; i++) {
    const b = billFor(f, p[0], p[1]);
    if (p[1] >= since && (b.pm.length || b.pt.length)) cycles.push({ from: p[0], to: p[1], litres: b.litres, milk: b.milkAmt, bonus: b.bonus, ded: r2(b.ded + b.fcut + b.cut), cut: b.cut, fcut: b.fcut, oded: b.ded, paid: b.paid, opening: b.opening, net: b.net });
    p = cyclePeriod(toDate(addDays(p[0], -1)));
  }
  return {
    v: 1, dairy: db.settings.dairyName || '', lang: db.settings.lang, cycle: +db.settings.billDays,
    farmer: { code: f.code, name: f.name, village: f.village || '', type: f.type || 'cow', photo: f.photo || '' },
    balance: balance(f.id), advance: advLeft(f.id), feedDue: feedLeft(f.id),
    milk: milkOf(f.id).filter(mine).sort(byDate).map(m => ({ d: m.date, s: m.session, q: num(m.qty), f: m.fat || '', n: m.snf || '', r: num(m.rate), a: num(m.amount) })),
    txns: txnsOf(f.id).filter(mine).sort(byDate).map(x => ({ d: x.date, t: x.type, a: num(x.amount), n: x.note || '' })),
    cycles
  };
}
const randHex = n => [...crypto.getRandomValues(new Uint8Array(n))].map(b => b.toString(16).padStart(2, '0')).join('');
const randPin = () => String(1000 + crypto.getRandomValues(new Uint32Array(1))[0] % 9000);
const portalLink = f => new URL('farmer.html#' + f.portal.token, location.href).href;
function portalCard(f) {
  if (!Sync.configured()) return '';
  const gm = f.gmail ? `<div class="notice ${Sync.signedIn() ? 'info' : ''}">${ic('users')}<span>${esc(t('gmailOn'))} <b>${esc(f.gmail)}</b></span></div>` : `<p class="note">${esc(t('gmailHow'))}</p>`;
  return `<div class="card"><div class="card-h"><h2>${esc(t('farmerApp'))}</h2>${f.gmail && Sync.signedIn() ? `<span class="pill ok">${esc(t('st_active'))}</span>` : ''}</div>${gm}</div>` + portalLinkCard(f);
}
function portalLinkCard(f) {
  const h = `<div class="card-h"><h2>${esc(t('farmerLogin'))}</h2>${f.portal?.token ? `<span class="pill ok">${esc(t('st_active'))}</span>` : ''}</div><p class="note">${esc(t('farmerLoginNote'))}</p>`;
  if (!Sync.signedIn()) return `<div class="card">${h}<div class="notice info">${ic('cloud')}<span>${esc(t('signInFirst'))}</span><button class="btn btn-sm" data-act="goSub" data-v="sync">${esc(t('signIn'))}</button></div></div>`;
  if (!f.portal?.token) return `<div class="card">${h}<button class="btn btn-primary" data-act="portalOn" data-id="${f.id}">${ic('user-plus')}${esc(t('createFarmerLogin'))}</button></div>`;
  return `<div class="card">${h}<div class="balance"><span class="lbl">${esc(t('pin'))}</span><b class="num pinv">${esc(f.portal.pin)}</b></div>
    <div class="actions top0"><button class="btn btn-sm btn-primary" data-act="portalSend" data-id="${f.id}">${ic('send')}${esc(t('sendLink'))}</button>
      <button class="btn btn-sm" data-act="portalCopy" data-id="${f.id}">${esc(t('copyLink'))}</button>
      <button class="btn btn-sm" data-act="portalPin" data-id="${f.id}">${ic('refresh-cw')}${esc(t('newPin'))}</button>
      <button class="btn btn-sm btn-danger" data-act="portalOff" data-id="${f.id}">${esc(t('turnOff'))}</button></div></div>`;
}
async function logoFrom(input) {
  const file = input.files[0]; input.value = '';
  if (!file) return;
  try {
    const bmp = await createImageBitmap(file), S = 256, c = document.createElement('canvas'), k = Math.min(S / bmp.width, S / bmp.height);
    c.width = c.height = S;
    const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, S, S);   // whole logo, centred on white
    x.drawImage(bmp, (S - bmp.width * k) / 2, (S - bmp.height * k) / 2, bmp.width * k, bmp.height * k);
    db.settings.logo = c.toDataURL('image/jpeg', 0.86); save(); notify(t('saved'));
  } catch (e) { console.error(e); notify(t('errorGeneric'), 'error'); }
}
async function photoFrom(input) {
  const file = input.files[0]; input.value = '';
  const hidden = $('#recForm input[name=photo]');
  if (!file || !hidden) return;
  try {
    const bmp = await createImageBitmap(file), S = 112, c = document.createElement('canvas'), k = Math.min(bmp.width, bmp.height);
    c.width = c.height = S;
    c.getContext('2d').drawImage(bmp, (bmp.width - k) / 2, (bmp.height - k) / 2, k, k, 0, 0, S, S);   // centre square, small enough to store
    hidden.value = c.toDataURL('image/jpeg', 0.72);
    $('#phPrev').innerHTML = avatar({ photo: hidden.value });
  } catch (e) { console.error(e); notify(t('errorGeneric'), 'error'); }
}
const billsFor = (from, to) => [...db.farmers].sort(codeSort).map(f => billFor(f, from, to))
  .filter(b => b.pm.length || b.pt.length || Math.abs(b.opening) > 0.004 || b.advLeft > 0 || b.feedLeft > 0);
function filterFarmers(q) {
  const toks = String(q || '').toLowerCase().split(/\s+/).filter(Boolean);
  const list = [...db.farmers].sort(codeSort).filter(f => {
    const hay = [f.code, f.name, f.village, f.phone, String(f.phone || '').replace(/\D/g, ''), f.upi].join(' ').toLowerCase();
    return toks.every(k => hay.includes(k));
  });
  const exact = toks.length === 1 ? list.findIndex(f => String(f.code).toLowerCase() === toks[0]) : -1;
  if (exact > 0) list.unshift(list.splice(exact, 1)[0]);   // an exact ID match goes first
  return list;
}

/* ---------- first screen: dairy or farmer ---------- */
const ROLE_KEY = KEY + '.role', SKIP_KEY = KEY + '.noAccount';
/** Decide what opens first. Existing registers go straight to the dairy app; farmers go to their own page. */
function pickStart() {
  if (location.hash === '#choose') { Store.set(ROLE_KEY, 'none'); history.replaceState(null, '', location.pathname); }
  let role = Store.get(ROLE_KEY);
  if (!role) { role = db.farmers.length || db.milk.length || Store.get(KEY + '.auth') ? 'dairy' : 'none'; if (role === 'dairy') Store.set(ROLE_KEY, role); }
  if (role === 'farmer') { location.replace('farmer.html'); return; }
  ui.start = role === 'none' ? 'choose' : !Store.get(KEY + '.auth') && !Store.get(SKIP_KEY) && !db.farmers.length && Sync.configured() ? 'signin' : '';
}
const langChips = () => `<div class="chips center">${Object.keys(I18N).map(k => chipBtn('startLang', k, I18N[k]._name, db.settings.lang === k)).join('')}</div>`;
function startHtml() {
  const trust = `<div class="trust"><span>${ic('cloud-off')}${esc(t('trustOffline'))}</span><span>${ic('lock')}${esc(t('trustSafe'))}</span><span>${ic('cow')}${esc(t('trustFarmer'))}</span></div>`;
  if (ui.start === 'choose') return `<div class="start">${langChips()}<div class="start-card">
    <div class="brandrow"><span><b>${esc(t('app'))}</b><small>${esc(t('startTag'))}</small></span></div>
    <img class="hero-pic" src="icons/icon-512.png" alt="">
    <h1 class="start-title">${esc(t('welcome'))}</h1>
    <p class="start-q">${esc(t('whoAreYou'))}</p>
    <button class="role" data-act="roleDairy"><span class="stat-ic">${ic('storefront')}</span><span class="grow"><b>${esc(t('roleDairy'))}</b><small>${esc(t('roleDairyNote'))}</small></span>${ic('chevron-right', 'chev')}</button>
    <button class="role" data-act="roleFarmer"><span class="stat-ic alt">${ic('cow')}</span><span class="grow"><b>${esc(t('roleFarmer'))}</b><small>${esc(t('roleFarmerNote'))}</small></span>${ic('chevron-right', 'chev')}</button>
    ${trust}</div></div>`;
  return `<div class="start"><div class="start-card">
    <div class="brandrow"><img src="icons/logo.png" alt=""><span><b>${esc(t('app'))}</b><small>${esc(t('startTag'))}</small></span></div>
    <h1 class="start-title">${esc(t('welcomeBack'))}</h1>
    <p class="start-sub">${esc(t('signInSub'))}</p>
    <button class="btn btn-lg gbtn" data-act="authGoogle">${G_LOGO}${esc(t('withGoogle'))}</button>
    <details class="more-ways"><summary>${esc(t('useEmail'))}</summary>
      <form id="authForm" novalidate>
        <label class="field">${esc(t('email'))}<input id="aEmail" type="email" inputmode="email" autocomplete="username" autocapitalize="none" spellcheck="false" maxlength="120"></label>
        <label class="field">${esc(t('password'))}<input id="aPass" type="password" autocomplete="current-password" maxlength="100"></label>
        <button class="btn btn-primary btn-lg" data-act="signIn">${esc(t('signIn'))}</button>
        <div class="actions fill"><button type="button" class="btn" data-act="signUp">${esc(t('createAccount'))}</button><button type="button" class="btn" data-act="forgot">${esc(t('forgot'))}</button></div></form></details>
    <p class="note center">${esc(t(typeof SYNC_CONFIG === 'object' && SYNC_CONFIG && SYNC_CONFIG.phone ? 'sameMethod' : 'sameMethodNoPhone'))}</p>
    <p class="note center legal">${esc(t('agreeNote'))} <a href="privacy.html">${esc(t('privacy'))}</a></p>
    <div class="start-links"><button class="linkbtn" data-act="noAccount">${esc(t('noAccount'))}</button><button class="linkbtn" data-act="roleBack">${ic('arrow-left')}${esc(t('back'))}</button></div>
    ${trust}</div></div>`;
}

/* ---------- app lock and staff mode (per device) ---------- */
const LOCK_KEY = KEY + '.lock';
const lockCfg = () => { try { return JSON.parse(Store.get(LOCK_KEY) || 'null') || {}; } catch (e) { return {}; } };
const pinHash = async p => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode('milk-lock:' + p)))].map(x => x.toString(16).padStart(2, '0')).join('');
const isStaff = () => ui.role === 'staff';
const STAFF_TABS = ['home', 'entry', 'farmers'];
// What a staff PIN may do: take milk entries and look up farmers. Everything about money and settings stays with the owner.
const STAFF_OK = new Set(['homePend', 'remind', 'showMore', 'tab', 'session', 'day', 'picker', 'pick', 'saveMilk', 'editMilk', 'openMilk', 'cancelEdit', 'addFarmer', 'closeDlg', 'passbook', 'farmerBack',
  'fp', 'toggleTheme', 'waSlip', 'shiftPrint', 'shiftShare', 'lockNow', 'photoPick', 'photoClear', 'fFilter', 'btPrint', 'kp', 'homeShift', 'btShift', 'btUse', 'btChoose', 'btOpenSettings']);
let hiddenAt = 0;
/** Today's date and the current shift, for the entry screen. An app left open since the morning must not
    write the evening's milk under "Morning", or tomorrow's milk under today's date. */
function freshDay() {
  if (!ui.autoDay || ui.editMilk) return false;
  const d = today(), s = new Date().getHours() < 13 ? 'M' : 'E';
  if (ui.date === d && ui.session === s) return false;
  ui.date = d; ui.session = s; return true;
}
/** While locked, nothing behind the lock can be reached with the keyboard either. */
const lockInert = on => { for (const id of ['nav', 'top', 'view']) { const e = $('#' + id); if (e) e.inert = on; } };
function showLock(msg = '') {
  for (const d of [$('#dlg'), $('#ask')]) if (d.open) d.close();
  lockInert(true);
  const el = $('#lock'); el.hidden = false;
  el.innerHTML = `<form id="lockForm" class="lockbox" novalidate><span class="logo">${ic('lock')}</span><h2>${esc(db.settings.dairyName || t('app'))}</h2><p>${esc(t('enterAppPin'))}</p>
    <input id="lockPin" class="big" type="password" inputmode="numeric" autocomplete="off" maxlength="8" aria-label="PIN">
    ${msg ? `<div class="notice">${ic('triangle-alert')}<span>${esc(msg)}</span></div>` : ''}<button class="btn btn-primary btn-lg">${esc(t('unlock'))}</button></form>`;
  $('#lockPin').focus();
}
async function tryUnlock() {
  const c = lockCfg(), h = await pinHash($('#lockPin').value.trim());
  if (h === c.owner) ui.role = 'owner'; else if (c.staff && h === c.staff) ui.role = 'staff'; else return showLock(t('wrongAppPin'));
  $('#lock').hidden = true; $('#lock').innerHTML = ''; lockInert(false);
  NAV.length = 0;   // Back must not lead a staff member to a screen the owner had open
  if (isStaff() && !STAFF_TABS.includes(ui.tab)) ui.tab = 'home';
  ui.sub = ''; ui.farmer = ''; render();
}
/* ---------- edit history ----------
   Every add of money, every correction and deletion, every settings change, restore and PIN change is recorded
   with who (owner/staff), which device, and the record as it was, so a wrong change can be found and undone.
   The cloud keeps the full history and the app never deletes it there (sync.js). */
const DEV_KEY = 'milk.device', LOG_MAX = 3000;
function device() {
  let d = null; try { d = JSON.parse(localStorage.getItem(DEV_KEY) || 'null'); } catch (e) { d = null; }
  if (!d || !d.id) {
    const ua = navigator.userAgent;
    d = { id: uid(), name: window.MilkDesktop ? 'Windows app' : window.MilkNative ? 'Android app' : /Android/i.test(ua) ? 'Android phone' : /iPhone|iPad/i.test(ua) ? 'iPhone' : /Windows/i.test(ua) ? 'Windows computer' : /Mac/i.test(ua) ? 'Mac' : 'Browser' };
    try { localStorage.setItem(DEV_KEY, JSON.stringify(d)); } catch (e) { /* private mode */ }
  }
  return d;
}
/** A record as kept in history: a copy, without the photo (too big). */
const slim = x => { if (!x) return x; const o = JSON.parse(JSON.stringify(x)); if (o.photo) o.photo = '[photo]'; return o; };
function logChange(act, kind, text, extra = {}) {
  idxGen++;
  const e = { id: uid(), t: Date.now(), who: ui.role || 'owner', dev: device().name, act, kind, text: String(text).slice(0, 400) };
  for (const k of ['coll', 'ref', 'refs', 'before', 'after']) if (extra[k] != null) e[k] = extra[k];
  db.log.push(e);
  if (db.log.length > LOG_MAX) db.log = db.log.slice(-LOG_MAX);
}
/** Which fields changed, in words: "Phone: 98… → 97…". */
function diffText(kind, a, b) {
  const F = FORMS[kind === 'product' ? 'txn' : kind], lbl = F ? Object.fromEntries(F.fields.map(f => [f[0], f[2]])) : {}, out = [];
  const show = v => { const s = String(v ?? '').trim(); return s ? s.slice(0, 40) : '–'; };
  for (const k of new Set([...Object.keys(a || {}), ...Object.keys(b || {})])) {
    if (k === 'id') continue;
    const x = a ? a[k] : undefined, y = b ? b[k] : undefined;
    if (JSON.stringify(x ?? '') === JSON.stringify(y ?? '')) continue;
    if (k === 'photo') out.push(t('photo'));
    else if (k === 'portal') out.push(t('farmerLogin'));
    else out.push(`${t(lbl[k] || k)}: ${show(k === 'farmer' ? farmerLabel(farmerById(x)) : x)} → ${show(k === 'farmer' ? farmerLabel(farmerById(y)) : y)}`);
  }
  return out.join(' · ');
}
const lineOf = (kind, x) => kind === 'milk' ? milkLine(x) : recLine(kind, x);
// Settings: compared on every save, so any change (rates, bill cycle, logo, name…) is recorded wherever it is made.
const SET_SKIP = ['theme', 'lastBackup', 'lang'];
let setBase = '';
const setSnap = () => { const o = { ...db.settings }; for (const k of SET_SKIP) delete o[k]; return o; };
function markSettings() { setBase = JSON.stringify(setSnap()); }
function logSettings() {
  const cur = setSnap(), s = JSON.stringify(cur);
  if (!setBase) { setBase = s; return; }
  if (s === setBase) return;
  const old = JSON.parse(setBase), parts = [], before = {}, after = {};
  setBase = s;
  for (const k of new Set([...Object.keys(old), ...Object.keys(cur)])) {
    const p = JSON.stringify(old[k] ?? null), q = JSON.stringify(cur[k] ?? null);
    if (p === q) continue;
    if (k === 'rates') {   // only the chart that changed is kept (both together were too big, so nothing was kept before)
      for (const ty of ['cow', 'buffalo']) {
        const a = JSON.stringify(old.rates?.[ty] ?? null), b = JSON.stringify(cur.rates?.[ty] ?? null);
        if (a === b) continue;
        parts.push(`${t('rateChart')} (${t(ty)})`);
        if (a.length + b.length < 60000) { (before.rates ||= {})[ty] = JSON.parse(a); (after.rates ||= {})[ty] = JSON.parse(b); }
      }
      continue;
    }
    else if (k === 'logo') parts.push(t('dairyLogo'));
    else { const lb = { dairyName: 'dairyName', receiptLine: 'receiptLine', billDays: 'billCycle', slipVia: 'slipVia', quality: 'qualityBy' }[k]; parts.push(`${t(lb || k)}: ${String(old[k] ?? '–').slice(0, 30) || '–'} → ${String(cur[k] ?? '–').slice(0, 30) || '–'}`); }
    if (k !== 'logo' && p.length + q.length < 12000) { before[k] = JSON.parse(p); after[k] = JSON.parse(q); }   // copies, so later changes cannot rewrite history
  }
  logChange('settings', 'settings', parts.join(' · '), Object.keys(before).length ? { before, after } : {});
}
const milkLine = m => `${farmerLabel(farmerById(m.farmer))} · ${fday(m.date)} ${sessName(m.session)} · ${qtyf(m.qty)} L · ${t('fat')} ${m.fat || '–'} · ${money(m.amount)}`;
const recLine = (kind, x) => kind === 'farmer' ? `${x.code} · ${x.name}`
  : kind === 'txn' ? `${farmerLabel(farmerById(x.farmer))} · ${fday(x.date)} · ${t('s_' + x.type)} ${money(x.amount)}`
    : kind === 'expense' ? `${fday(x.date)} · ${t('cat_' + x.category)} ${money(x.amount)}`
      : kind === 'sale' ? `${fday(x.date)} · ${x.buyer || ''} ${qtyf(x.qty)} L ${money(x.amount)}`
        : kind === 'oadv' ? `${x.person || ''} · ${fday(x.date)} · ${t('s_' + x.type)} ${money(x.amount)}`
        : `${fday(x.date)} · ${x.item || x.note || ''} ${money(x.amount || 0)}`;

/* ---------- receipt pictures for WhatsApp (drawn on a canvas, no outside library) ---------- */
const PIC = { ink: '#14302a', muted: '#748680', line: '#dfe6dc', soft: '#eef6ef', navy: '#14302a', accent: '#2f855f', pos: '#1e8a4c', posSoft: '#ddf1e3', warn: '#93620a' };
const picFont = (px, w = 500) => `${w} ${px}px Poppins, "Hind Vadodara", Hind, "Noto Sans", "Noto Sans Devanagari", "Noto Sans Gujarati", system-ui, sans-serif`;
/** Small helper bound to one canvas: text(str, xPos, yPos, size, options). */
function picPen(x) {
  return (str, xp, yp, px, { w = 500, color = PIC.ink, align = 'left', max } = {}) => {
    x.font = picFont(px, w); x.fillStyle = color; x.textAlign = align; x.textBaseline = 'middle';
    let s = String(str ?? '');
    if (max) while (s.length > 1 && x.measureText(s).width > max) s = s.slice(0, -2) + '…';
    x.fillText(s, xp, yp);
  };
}
const hasLogo = () => /^data:image\//.test(db.settings.logo || '');
const brandMark = () => `<img src="${hasLogo() ? esc(db.settings.logo) : 'icons/logo.png'}" alt="">`;   // the dairy's own logo, else the app's
let logoImg = null, logoSrc = '';
/** The dairy's logo as a loaded picture, or null when none is set. */
function loadLogo() {
  const src = db.settings.logo || '';
  if (!hasLogo()) return Promise.resolve(null);
  if (logoImg && logoSrc === src) return Promise.resolve(logoImg);
  return new Promise(res => { const im = new Image(); im.onload = () => { logoImg = im; logoSrc = src; res(im); }; im.onerror = () => res(null); im.src = src; });
}
/** Dark band across the top of a receipt: logo, dairy name, what the receipt is, and the date on the right. */
function picHeader(x, pen, W, title, right, rightSub, logo) {
  x.fillStyle = PIC.navy; x.fillRect(0, 0, W, 132);
  let left = 40;
  if (logo) {
    x.save(); x.beginPath(); x.roundRect(40, 22, 88, 88, 18); x.fillStyle = '#fff'; x.fill(); x.clip();
    x.drawImage(logo, 40, 22, 88, 88); x.restore();
    left = 146;
  }
  const rightW = right ? 330 : 0;
  pen(db.settings.dairyName || t('app'), left, 54, W < 800 ? 34 : 40, { w: 700, color: '#fff', max: W - left - rightW - 30 });
  pen(title, left, 98, 22, { color: 'rgba(255,255,255,.75)', max: W - left - rightW - 30 });
  if (right) pen(right, W - 40, 54, 26, { w: 650, color: '#fff', align: 'right' });
  if (rightSub) pen(rightSub, W - 40, 98, 20, { color: 'rgba(255,255,255,.75)', align: 'right' });
}
/** Farmer bill as a picture: dates down the side, morning and evening side by side, then the money summary. */
function billCanvas(b, from, to, logo) {
  const W = 1080, P = 40, f = b.f, days = {};
  for (const m of b.pm) { const d = (days[m.date] = days[m.date] || {}); (d[m.session] = d[m.session] || []).push(m); }
  const span = Math.round((toDate(to) - toDate(from)) / 864e5) + 1;
  const dates = span > 0 && span <= 31 ? Array.from({ length: span }, (_, i) => addDays(from, i)) : Object.keys(days).sort();
  const wavg = (list, k) => { const r = list.filter(m => num(m[k]) > 0), w = sum(r, 'qty'); return w ? (r.reduce((a, m) => a + num(m[k]) * num(m.qty), 0) / w).toFixed(1) : ''; };
  const cells = list => { if (!list || !list.length) return ['', '', '', '', '']; const q = sum(list, 'qty'), a = sum(list, 'amount'); return [qtyf(q), wavg(list, 'fat'), wavg(list, 'snf'), q ? r2(a / q).toFixed(2) : '', r2(a).toFixed(2)]; };
  const sumRows = [[t('totalLitres'), qtyf(b.litres) + ' L'], [t('milkAmt'), money(b.milkAmt)], b.bonus ? [t('bonus'), money(b.bonus)] : null, [t('opening'), money(b.opening)],
    b.ded ? [t('s_deduction'), minus(b.ded)] : null, b.cut ? [t('s_advcut'), minus(b.cut)] : null, b.fcut ? [t('s_feedcut'), minus(b.fcut)] : null, [t('paid'), minus(b.paid)]].filter(Boolean);
  const dueRows = [b.advLeft > 0 ? [t('advLeft'), money(b.advLeft)] : null, b.feedLeft > 0 ? [t('feedLeft'), money(b.feedLeft)] : null].filter(Boolean);
  const RH = 38, tableTop = 252, tableH = (dates.length + 3) * RH, sumTop = tableTop + tableH + 30;
  const H = sumTop + sumRows.length * 40 + 96 + (dueRows.length ? dueRows.length * 40 + 34 : 0) + 70;
  const c = document.createElement('canvas'); c.width = W; c.height = H;
  const x = c.getContext('2d'), pen = picPen(x);
  x.fillStyle = '#fff'; x.fillRect(0, 0, W, H);
  picHeader(x, pen, W, t('milkBill'), `${fday(from)} – ${fdate(to)}`, `${t('billDate')}: ${fdate(today())}`, logo);
  pen(`${f.code} · ${f.name}`, P, 178, 32, { w: 700, max: W - 2 * P });
  pen([f.village, f.phone, t(f.type || 'cow')].filter(Boolean).join(' · '), P, 216, 21, { color: PIC.muted });
  // table
  const dateW = 132, colW = (W - 2 * P - dateW) / 10, colX = i => P + dateW + i * colW;
  x.fillStyle = PIC.soft; x.fillRect(P, tableTop, W - 2 * P, RH * 2);
  pen(t('date'), P + 12, tableTop + RH, 19, { w: 700 });
  pen(t('morning'), colX(0) + colW * 2.5, tableTop + RH / 2, 20, { w: 700, align: 'center' });
  pen(t('evening'), colX(5) + colW * 2.5, tableTop + RH / 2, 20, { w: 700, align: 'center' });
  const heads = [t('litres'), t('fat'), t('snf'), t('rate'), t('amount')];
  for (let i = 0; i < 10; i++) pen(heads[i % 5], colX(i) + colW - 10, tableTop + RH * 1.5, 17, { w: 600, color: PIC.muted, align: 'right', max: colW - 12 });
  const drawRow = (label, m, e, y, bold) => {
    pen(label, P + 12, y, 20, { w: bold ? 700 : 500 });
    [...m, ...e].forEach((v, i) => pen(v, colX(i) + colW - 10, y, 20, { w: bold || i % 5 === 4 ? 700 : 500, align: 'right' }));
  };
  dates.forEach((d, i) => { const y = tableTop + RH * (2 + i); if (i % 2) { x.fillStyle = '#fafbfd'; x.fillRect(P, y, W - 2 * P, RH); } drawRow(fday(d), cells(days[d]?.M), cells(days[d]?.E), y + RH / 2); });
  const ty = tableTop + RH * (2 + dates.length);
  x.fillStyle = PIC.soft; x.fillRect(P, ty, W - 2 * P, RH);
  drawRow(t('total'), cells(b.pm.filter(m => m.session === 'M')), cells(b.pm.filter(m => m.session === 'E')), ty + RH / 2, true);
  x.strokeStyle = PIC.line; x.lineWidth = 1.5; x.strokeRect(P, tableTop, W - 2 * P, tableH);
  x.beginPath(); for (const xx of [P + dateW, colX(5)]) { x.moveTo(xx, tableTop); x.lineTo(xx, tableTop + tableH); } x.stroke();
  // summary
  let y = sumTop;
  for (const [k, v] of sumRows) { pen(k, P + 8, y + 20, 23, { color: PIC.muted }); pen(v, W - P - 8, y + 20, 23, { w: 650, align: 'right' }); y += 40; }
  y += 8; x.fillStyle = b.net < 0 ? '#fdebe9' : PIC.posSoft; x.beginPath(); x.roundRect(P, y, W - 2 * P, 76, 16); x.fill();
  pen(t(b.net < 0 ? 'farmerOwes' : 'netPayable'), P + 24, y + 38, 26, { w: 700, color: b.net < 0 ? '#c5362c' : PIC.pos });
  pen(money(Math.abs(b.net)), W - P - 24, y + 38, 38, { w: 800, color: b.net < 0 ? '#c5362c' : PIC.pos, align: 'right' });
  y += 76 + 22;
  if (dueRows.length) {
    x.strokeStyle = PIC.line; x.beginPath(); x.roundRect(P, y, W - 2 * P, dueRows.length * 40 + 20, 14); x.stroke(); y += 10;
    for (const [k, v] of dueRows) { pen(k, P + 24, y + 20, 22, { color: PIC.warn, w: 600 }); pen(v, W - P - 24, y + 20, 24, { w: 700, color: PIC.warn, align: 'right' }); y += 40; }
    y += 24;
  }
  pen(db.settings.receiptLine || db.settings.dairyName || t('app'), W / 2, H - 34, 18, { color: PIC.muted, align: 'center', max: W - 2 * P });
  return c;
}
/** One milk entry as a small receipt picture. */
function slipCanvas(m, logo) {
  const W = 720, P = 40, f = farmerById(m.farmer), rows = [[t('litres'), qtyf(m.qty) + ' L'], m.fat ? [t('fat'), m.fat] : null, m.clr ? [t('clr'), m.clr] : null, m.snf ? [t('snf'), m.snf] : null, [t('rate'), money(m.rate)]].filter(Boolean);
  const H = 250 + rows.length * 54 + 150 + (db.settings.receiptLine ? 34 : 0);
  const c = document.createElement('canvas'); c.width = W; c.height = H;
  const x = c.getContext('2d'), pen = picPen(x);
  x.fillStyle = '#fff'; x.fillRect(0, 0, W, H);
  picHeader(x, pen, W, `${fdate(m.date)} · ${sessName(m.session)}`, '', '', logo);
  pen(f ? `${f.code} · ${f.name}` : '', P, 180, 30, { w: 700, max: W - 2 * P });
  pen(f ? [f.village, t(f.type || 'cow')].filter(Boolean).join(' · ') : '', P, 216, 20, { color: PIC.muted });
  let y = 250;
  for (const [k, v] of rows) { x.fillStyle = PIC.line; x.fillRect(P, y, W - 2 * P, 1.5); pen(k, P + 4, y + 28, 24, { color: PIC.muted }); pen(v, W - P - 4, y + 28, 26, { w: 700, align: 'right' }); y += 54; }
  y += 10; x.fillStyle = PIC.posSoft; x.beginPath(); x.roundRect(P, y, W - 2 * P, 88, 18); x.fill();
  pen(t('amount'), P + 24, y + 44, 26, { w: 700, color: PIC.pos }); pen(money(m.amount), W - P - 24, y + 44, 42, { w: 800, color: PIC.pos, align: 'right' });
  if (db.settings.receiptLine) pen(db.settings.receiptLine, W / 2, H - 30, 18, { color: PIC.muted, align: 'center', max: W - 2 * P });
  return c;
}
/** Send a picture through the phone's share sheet (WhatsApp, etc.). Where a browser cannot share files, save it and open the chat. */
async function sharePicture(canvas, name, phone, text) {
  const blob = await new Promise(res => canvas.toBlob(res, 'image/png'));
  if (window.MilkNative) { window.MilkNative.shareFile(name, 'image/png', await b64(blob), ''); return; }   // Android app opens the share sheet
  const file = new File([blob], name, { type: 'image/png' });
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try { await navigator.share({ files: [file], title: name }); } catch (e) { if (e.name !== 'AbortError') { console.error(e); notify(t('errorGeneric'), 'error'); } }
    return;
  }
  download(name, blob, 'image/png');
  notify(t('picSaved'));
  if (phone) whatsapp(phone, text);
}
const safeName = s => String(s || '').replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '').slice(0, 40) || 'farmer';
const shareBill = async (f, from, to) => { const b = billFor(f, from, to); return sharePicture(billCanvas(b, from, to, await loadLogo()), `bill-${safeName(f.name)}-${from}.png`, f.phone, `${head()}\n${t('bill')}: ${fday(from)} – ${fdate(to)}`.trim()); };

/* ---------- Bluetooth receipt printer (plain-text ESC/POS; not tested on every printer) ---------- */
let btChar = null;
// Basic printers only print plain Latin text, so the rupee sign and other scripts are replaced.
const btPlain = text => text.replace(/₹/g, 'Rs ').replace(/[–−]/g, '-').replace(/·/g, '-');
const btTextBytes = text => new TextEncoder().encode('\x1b@' + btPlain(text).replace(/[^\x00-\x7f]/g, '?') + '\n\n\n\n');
async function btWeb(text) {
  if (!btChar) {
    const dev = await navigator.bluetooth.requestDevice({ acceptAllDevices: true,
      optionalServices: [0x18f0, 0xff00, 0xffe0, 'e7810a71-73ae-499d-8c15-faa9aef0c3f2', '49535343-fe7d-4ae5-8fa9-9fafd205e455'] });
    const gatt = await dev.gatt.connect();
    for (const sv of await gatt.getPrimaryServices()) {
      for (const c of await sv.getCharacteristics()) if (c.properties.write || c.properties.writeWithoutResponse) { btChar = c; break; }
      if (btChar) break;
    }
    if (!btChar) throw new Error('no writable characteristic');
    dev.addEventListener('gattserverdisconnected', () => { btChar = null; });
  }
  const data = btTextBytes(text);
  for (let i = 0; i < data.length; i += 100) await btChar.writeValue(data.slice(i, i + 100));
}
// In the Android app the phone's own Bluetooth is used: pick a paired printer once, then print to it directly.
const btNative = () => !!(window.MilkNative && window.MilkNative.btWrite);
const btGet = k => { try { return localStorage.getItem('milk.' + k) || ''; } catch (e) { return ''; } };
const btSet = (k, v) => { try { localStorage.setItem('milk.' + k, v); } catch (e) { /* ignore */ } };
const btPrinter = () => { try { return JSON.parse(btGet('btPrinter') || 'null'); } catch (e) { return null; } };
const btDots = () => (btGet('btWidth') === '80' ? 576 : 384);
let btSeq = 0, btPending = null; const btWait = {};
window.milkBtCb = (id, ok, payload) => { const p = btWait[id]; if (!p) return; delete btWait[id]; if (ok) p.res(payload); else p.rej(Object.assign(new Error('bt'), { code: payload })); };
const btCall = (fn, ...args) => new Promise((res, rej) => { const id = String(++btSeq); btWait[id] = { res, rej }; window.MilkNative[fn](id, ...args); });
const btB64 = u8 => { let s = ''; for (let i = 0; i < u8.length; i += 8192) s += String.fromCharCode.apply(null, u8.subarray(i, i + 8192)); return btoa(s); };
/** Turn a picture into printer dots, so Hindi, Marathi and Gujarati text and the logo print as drawn. */
function btRaster(src) {
  const W = btDots(), H = Math.max(1, Math.round(src.height * W / src.width));
  const c = document.createElement('canvas'); c.width = W; c.height = H;
  const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, W, H); x.drawImage(src, 0, 0, W, H);
  const px = x.getImageData(0, 0, W, H).data, wb = W / 8, out = [0x1b, 0x40];
  for (let y0 = 0; y0 < H; y0 += 120) {
    const h = Math.min(120, H - y0);
    out.push(0x1d, 0x76, 0x30, 0, wb & 255, wb >> 8, h & 255, h >> 8);
    for (let y = y0; y < y0 + h; y++) for (let b = 0; b < wb; b++) {
      let v = 0;
      for (let k = 0; k < 8; k++) { const p = (y * W + b * 8 + k) * 4; if (px[p] * 0.299 + px[p + 1] * 0.587 + px[p + 2] * 0.114 < 165) v |= 0x80 >> k; }
      out.push(v);
    }
  }
  out.push(10, 10, 10, 10);
  return new Uint8Array(out);
}
/** Plain lines drawn as a picture, for text that has no receipt layout of its own. */
function textCanvas(text) {
  const lines = text.split('\n'), W = 576, lh = 44, c = document.createElement('canvas'); c.width = W; c.height = 30 + lines.length * lh;
  const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, W, c.height); x.fillStyle = '#000'; x.textBaseline = 'top';
  lines.forEach((l, n) => { const bold = /^\*.*\*$/.test(l); x.font = picFont(bold ? 32 : 28, bold ? 700 : 500); x.fillText(l.replace(/\*/g, ''), 12, 14 + n * lh, W - 24); });
  return c;
}
const btMsg = e => t(e && e.code === 'perm' ? 'btPerm' : e && e.code === 'nobt' ? 'btOff' : 'btFail');
async function btPick() {
  let list;
  try { list = JSON.parse(await btCall('btList')); } catch (e) { return notify(btMsg(e), 'error'); }
  const cur = btPrinter();
  openDlg(sheetHead(esc(t('btPickTitle'))) + (list.length
    ? `<ul class="list">${list.map(p => `<li class="tap${cur && cur.addr === p.addr ? ' sel' : ''}" data-act="btUse" data-addr="${esc(p.addr)}" data-name="${esc(p.name)}"><span class="code">${ic(p.printer ? 'printer' : 'bluetooth')}</span><div class="grow"><b>${esc(p.name)}</b><small class="num">${esc(p.addr)}</small></div>${ic('chevron-right', 'chev')}</li>`).join('')}</ul>`
    : empty('bluetooth', t('btNoPair'))) +
    `<p class="note">${esc(t('btPairHelp'))}</p><div class="actions end"><button class="btn" data-act="btOpenSettings">${ic('bluetooth')}${esc(t('btPhoneSettings'))}</button></div>`);
}
/** Print text; `draw` gives a receipt picture used when the text has letters a basic printer cannot print. Resolves false when a printer must be chosen first. */
async function btSend(text, draw) {
  if (!btNative()) { await btWeb(text); return true; }
  await document.fonts?.ready;
  const plain = btPlain(text.replace(/\*/g, ''));
  const bytes = /[^\x00-\x7f]/.test(plain) ? btRaster(draw ? await draw() : textCanvas(text)) : btTextBytes(plain);
  const p = btPrinter();
  if (!p) { btPending = bytes; await btPick(); return false; }
  await btCall('btWrite', p.addr, btB64(bytes));
  return true;
}
const btCard = () => { if (!btNative()) return ''; const p = btPrinter(), opt = (v, cur, l) => `<option value="${v}"${v === cur ? ' selected' : ''}>${esc(l)}</option>`;
  return `<div class="card">${hic('bluetooth', t('btTitle'))}
    <p class="note">${p ? `${esc(t('btUsing'))}: <b class="ink">${esc(p.name)}</b>` : esc(t('btNone'))}</p>
    <div class="actions top0"><button class="btn btn-primary" data-act="btChoose">${ic('bluetooth')}${esc(t(p ? 'btChange' : 'btChoose'))}</button>${p ? `<button class="btn" data-act="btTest">${ic('printer')}${esc(t('btTest'))}</button>` : ''}</div>
    <div class="row2"><label>${esc(t('btPaper'))}<select id="btW">${opt('58', btGet('btWidth') || '58', '58 mm')}${opt('80', btGet('btWidth') || '58', '80 mm')}</select></label>
      <label>${esc(t('btAuto'))}<select id="btAutoSel">${opt('0', btGet('btAuto') || '0', t('btAutoOff'))}${opt('1', btGet('btAuto') || '0', t('btAutoOn'))}</select></label></div></div>`; };
const shiftText = () => { const d = shiftData(); return [head(), `${t('shiftReport')}: ${fdate(ui.date)} · ${sessName(ui.session)}`, `${t('farmers')}: ${d.list.length}`, `${t('litres')}: ${qtyf(d.litres)}`,
  `${t('avgFat')}: ${d.fat}`, `${t('avgSnf')}: ${d.snf}`, `*${t('amount')}: ${money(d.amount)}*`].filter(Boolean).join('\n'); };

/* ---------- feedback: toast, sheet, confirm ---------- */
let toastTimer;
const HAPTIC_KEY = 'milk.haptics';
const hapticsOn = () => { try { return localStorage.getItem(HAPTIC_KEY) !== 'off'; } catch { return true; } };
/** A short vibration on taps, saves and errors. Uses the Android app's vibrator when there is one. */
function buzz(kind = 'tap') {
  if (!hapticsOn()) return;
  try {
    if (window.MilkNative && typeof window.MilkNative.haptic === 'function') return window.MilkNative.haptic(kind);
    if (navigator.vibrate && navigator.userActivation?.hasBeenActive && matchMedia('(pointer:coarse)').matches) navigator.vibrate({ tap: 8, ok: [14, 50, 20], error: [35, 60, 35] }[kind] || 8);
  } catch { /* vibration is optional */ }
}
function notify(msg, kind = 'ok', btnLabel, act) {
  if (kind !== 'error' && Date.now() - blockedAt < 400) return;   // the change was not saved (view-only): do not say it was
  buzz(kind === 'error' ? 'error' : 'ok');
  const el = $('#toast'), host = [$('#ask'), $('#dlg')].find(d => d?.open) || document.body;
  if (el.parentElement !== host) host.appendChild(el);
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

const b64 = blob => new Promise(res => { const r = new FileReader(); r.onload = () => res(String(r.result).split(',')[1] || ''); r.readAsDataURL(blob); });
function download(name, text, type) {
  if (window.MilkNative) { b64(new Blob([text], { type })).then(d => window.MilkNative.saveFile(name, String(type).split(';')[0], d)); return; }   // Android app saves to Downloads
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
function csv(rows, name) {
  // Typed text must never run as a spreadsheet formula. Plain numbers are left alone.
  const cell = v => { const x = String(v ?? ''); return typeof v === 'string' && /^[\t\r ]*[=+\-@]/.test(x) && !/^[-+]?\d+(\.\d+)?$/.test(x) ? "'" + x : x; };
  const text = rows.map(r => r.map(v => '"' + cell(v).replace(/"/g, '""') + '"').join(',')).join('\r\n');
  download(name, '﻿' + text, 'text/csv;charset=utf-8;');
}
function whatsapp(phone, text) {
  let p = String(phone || '').replace(/\D/g, '');
  if (p.length === 10) p = '91' + p;
  window.open('https://wa.me/' + p + '?text=' + encodeURIComponent(text), '_blank', 'noopener');
}
function printHtml(html) { $('#print').innerHTML = html; if (window.MilkNative) window.MilkNative.print(); else window.print(); }
/* ---------- screen history: Back returns to the screen you came from ---------- */
const NAV = [];                       // earlier screens, newest last
let navLast = null, navSnap = null, navGoingBack = false, navSkipPop = 0;
const navKeyOf = s => [s.tab, s.sub, s.sub === 'accounts' ? s.acct : '', s.farmer].join('|');
const navKey = () => navKeyOf(ui);
/** Called by render(): when the screen changed, remember the one we left and play the page transition. */
function navTrack() {
  const k = navKey();
  if (navLast !== null && k !== navLast) {
    if (navSnap) navSnap.y = window.scrollY;
    let back = navGoingBack;
    if (!back && NAV.length && navKeyOf(NAV[NAV.length - 1]) === k) {   // an on-screen back arrow: same as Back
      NAV.pop(); back = true;
      try { navSkipPop++; history.back(); } catch (e) { navSkipPop = 0; }
    } else if (!back && navSnap) {
      NAV.push(navSnap); if (NAV.length > 40) NAV.shift();
      try { history.pushState({ milk: 1 }, ''); } catch (e) { /* file:// or sandbox */ }
    }
    pageAnim(back ? 'back' : 'fwd');
    if (navLast.split('|')[0] !== ui.tab) { const n = $('#nav'); n.classList.add('nav-pop'); clearTimeout(navTrack.t); navTrack.t = setTimeout(() => n.classList.remove('nav-pop'), 350); }
  }
  navLast = k;
  navSnap = { tab: ui.tab, sub: ui.sub, acct: ui.acct, farmer: ui.farmer, fTab: ui.fTab, y: 0 };
}
function pageAnim(dir) {
  const v = $('#view'); if (!v || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  v.classList.remove('pg-fwd', 'pg-back'); void v.offsetWidth; v.classList.add('pg-' + dir);
}
/** Go to the previous screen; false when there is none. */
function navBack() {
  const s = NAV.pop(); if (!s) return false;
  navGoingBack = true;
  try { Object.assign(ui, { tab: s.tab, sub: s.sub, acct: s.acct, farmer: s.farmer, fTab: s.fTab, editMilk: null }); render(); }
  finally { navGoingBack = false; }
  requestAnimationFrame(() => window.scrollTo(0, s.y || 0));
  return true;
}
// Android back button: close what is open, then the previous screen, then Home; false lets the app go to the background.
window.milkBack = () => {
  if ($('#ask').open) { $('#ask').close(); return true; }
  if ($('#dlg').open) { closeDlg(); return true; }
  if (ui.start || !$('#lock').hidden) return false;
  if (navBack()) return true;
  if (ui.tab !== 'home' || ui.farmer) { navGoingBack = true; try { ACT.tab({ v: 'home' }); } finally { navGoingBack = false; } return true; }
  return false;
};
// Browser / installed-website back button works the same way.
window.addEventListener('popstate', () => {
  if (navSkipPop) { navSkipPop--; return; }
  const keep = () => { try { history.pushState({ milk: 1 }, ''); } catch (e) { /* ignore */ } };
  if ($('#ask').open) { $('#ask').close(); return keep(); }
  if ($('#dlg').open) { closeDlg(); return keep(); }
  if (ui.start || !$('#lock').hidden) return;
  navBack();
});

const farmerOptions = sel => `<option value="">${esc(t('selectFarmer'))}</option>` +
  [...db.farmers].sort(codeSort).map(f => `<option value="${f.id}"${f.id === sel ? ' selected' : ''}>${esc(farmerLabel(f))}</option>`).join('');
const balHtml = b => `<span class="num${b < 0 ? ' neg' : ''}">${money(Math.abs(b))}</span><small>${esc(t(b < 0 ? 'farmerOwes' : 'payable'))}</small>`;
const empty = (icon, text, extra = '') => `<div class="empty"><span class="bubble">${ic(icon)}</span><span>${esc(text)}</span>${extra}</div>`;
const metric = (label, value) => `<div><span class="lbl">${esc(label)}</span><b class="num">${value}</b></div>`;

/* ---------- shared view parts ---------- */
const initials = n => String(n || '?').trim().split(/\s+/).slice(0, 2).map(w => [...w][0] || '').join('').toUpperCase();
const avatar = f => /^data:image\//.test(f?.photo || '') ? `<img class="avatar" src="${esc(f.photo)}" alt="">`
  : `<span class="avatar${f?.type === 'buffalo' ? ' alt' : ''}" aria-hidden="true">${esc(initials(f?.name))}</span>`;
const addDays = (s, n) => { const d = toDate(s); d.setDate(d.getDate() + n); return ymd(d); };
const back = () => ui.sub === 'plan' ? `<button class="back more-back" data-act="page" data-v="settings">${ic('arrow-left')}${esc(t('settings'))}</button>`
  : `<button class="back more-back" data-act="sub" data-v="">${ic('arrow-left')}${esc(t('more'))}</button>`;
const chipBtn = (act, v, label, on) => `<button class="chip${on ? ' on' : ''}" data-act="${act}" data-v="${v}" aria-pressed="${!!on}">${esc(label)}</button>`;

/** Stacked morning/evening bars for each day from `from` to `to` (at most 31 days). */
function chart(from, to, fid) {
  const days = [];
  for (let d = to; d >= from && days.length < 31; d = addDays(d, -1)) days.unshift(d);
  if (!days.length) return '';
  const tot = {};
  for (const m of db.milk) if (m.date >= days[0] && m.date <= to && (!fid || m.farmer === fid)) { const k = m.date + m.session; tot[k] = (tot[k] || 0) + num(m.qty); }
  const items = days.map(d => ({ d, m: tot[d + 'M'] || 0, e: tot[d + 'E'] || 0 }));
  const max = Math.max(1, ...items.map(x => x.m + x.e));
  const wd = new Intl.DateTimeFormat(locale(), { weekday: 'short' });
  const dense = items.length > 10;
  return `<div class="chart${dense ? ' dense' : ''}">${items.map(x => `
    <div class="col${x.d === today() ? ' on' : ''}" title="${esc(fday(x.d))}: ${qtyf(x.m + x.e)} L">
      <span class="val num">${!dense && x.m + x.e ? Math.round(x.m + x.e) : ''}</span>
      <div class="bars"><i class="e" style="height:${(x.e / max * 100).toFixed(1)}%"></i><i class="m" style="height:${(x.m / max * 100).toFixed(1)}%"></i></div>
      <small>${esc(dense ? (n => n === 1 || n % 5 === 0 ? String(n) : '')(toDate(x.d).getDate()) : wd.format(toDate(x.d)))}</small></div>`).join('')}</div>
    <div class="legend"><span><i class="m"></i>${esc(t('morning'))}</span><span><i class="e"></i>${esc(t('evening'))}</span></div>`;
}
const milkRow = (m, act = 'editMilk') => { const f = farmerById(m.farmer); return `
  <li class="tap${m.id === ui.editMilk ? ' sel' : ''}" data-act="${act}" data-id="${m.id}"><span class="code num">${esc(f?.code ?? '?')}</span>
    <div class="grow"><b>${esc(f?.name ?? '—')}</b><small class="num segs"><span>${[`${qtyf(m.qty)} L`, m.fat ? `${esc(t('fat'))} ${esc(m.fat)}` : '', m.snf ? `${esc(t('snf'))} ${esc(m.snf)}` : '', money(m.rate)].filter(Boolean).map(x => `<i>${x}</i>`).join('')}</span></small></div>
    <div class="amt num">${money(m.amount)}</div></li>`; };
const pendingFor = (date, session) => { const done = new Set(milkOn(date).filter(m => m.session === session).map(m => m.farmer)); return [...db.farmers].sort(codeSort).filter(f => !done.has(f.id) && f.status !== 'inactive'); };
const pendingHtml = (pend, limit) => pend.length
  ? `<div class="chips wrap">${pend.slice(0, limit).map(f => `<button class="chip" data-act="pick" data-id="${f.id}"><b class="num">${esc(f.code)}</b>${esc(f.name)}</button>`).join('')}${pend.length > limit ? `<span class="chip ghost num">+${pend.length - limit}</span>` : ''}</div>`
  : `<p class="done">${ic('circle-check')}<span>${esc(t('allDone'))}</span></p>`;
const backupStale = () => db.milk.length > 20 && (!db.settings.lastBackup || (Date.now() - new Date(db.settings.lastBackup).getTime()) > 7 * 864e5);
const signInNotice = () => Sync.configured() && !Sync.signedIn() ? `<div class="notice info">${ic('cloud')}<span>${esc(t('homeSignIn'))}</span><button class="btn btn-sm" data-act="goSub" data-v="sync">${esc(t('signIn'))}</button></div>` : '';
const backupNotice = () => backupStale() ? `<div class="notice">${ic('triangle-alert')}<span>${esc(t('backupHint'))}</span><button class="btn btn-sm" data-act="backup">${esc(t('backupNow'))}</button></div>` : '';

/* ---------- views ---------- */
const TABS = [['home', 'house'], ['entry', 'plus'], ['farmers', 'users'], ['bills', 'receipt-text'], ['more', 'dots-three']];
const VIEWS = {};

/* Phone home: greeting, today's overview, then not-yet-poured / last 7 days / recent / quick tiles side by side. */
function phoneHome({ td, tl, yl, sess, active, staff, pend, cf, ct, diff, farmersIn }) {
  const h = new Date().getHours(), greet = t(h < 12 ? 'goodMorning' : h < 17 ? 'goodAfternoon' : 'goodEvening');
  const who = (Sync.who?.() || '').trim().split(/\s+/)[0], dairy = db.settings.dairyName || t('app');
  const face = hasLogo() ? `<img class="mh-av" src="${esc(db.settings.logo)}" alt="">` : `<span class="mh-av" aria-hidden="true">${esc(initials(who || dairy))}</span>`;
  const tot = sum(tl, 'qty'), ql = q => new Intl.NumberFormat(locale(), { maximumFractionDigits: q >= 100 ? 0 : 1 }).format(q);
  const pct = sum(yl, 'qty') ? Math.round(diff / sum(yl, 'qty') * 100) : null;
  const shiftBox = s => {
    const l = tl.filter(m => m.session === s), n = farmersIn(l), later = s === 'E' && sess === 'M';
    const st = n ? (s !== sess && !later ? 'done' : 'live') : 'wait';
    const lbl = { done: t('completed'), live: t('inProgress'), wait: t('notStarted') }[st];
    return `<div class="mh-sb ${s === 'M' ? 'm' : 'e'}${s === sess ? ' now' : ''}"><div><span><i class="mh-si">${ic(s === 'M' ? 'sun' : 'moon')}</i>${esc(sessName(s))}</span><b class="num">${ql(sum(l, 'qty'))} L</b><small class="${st}">${st === 'done' ? ic('check') : ''}${esc(lbl)}</small></div></div>`;
  };
  const days = Math.round((toDate(ct) - toDate(cf)) / 864e5) + 1, gone = Math.round((toDate(td) - toDate(cf)) / 864e5) + 1;
  const left = Math.max(0, days - gone);
  const week = []; for (let i = 6; i >= 0; i--) { const d = addDays(td, -i); week.push({ d, q: sum(milkOn(d), 'qty') }); }
  const wmax = Math.max(1, ...week.map(x => x.q)), wd = new Intl.DateTimeFormat(locale(), { weekday: 'narrow' });
  const wavg = week.reduce((a, x) => a + x.q, 0) / 7;
  const recent = db.milk.slice(-3).reverse();
  const tile = (icon, label, go, cls = '') => `<button class="mh-q${cls}"${go}><span>${ic(icon)}</span><b>${esc(label)}</b></button>`;
  return `<div class="mh">
  <div class="mh-hi">${face}<div class="grow"><small>${esc(greet)}</small><b>${esc(t('namaste'))}${who ? ', ' + esc(who) : ''}</b><span>${esc(dairy)}</span></div>
    <button class="mh-ib" data-act="tab" data-v="more" aria-label="${esc(t('more'))}">${ic('squares-four')}</button></div>
  ${backupNotice()}${signInNotice()}
  <section class="mh-ov">
    <div class="mh-oh">${ic('calendar-dots')}<div><b>${esc(t('todayOverview'))}</b><small>${esc(fdate(td))}</small></div></div>
    <div class="mh-g">
      <div class="mh-t milk"><span class="mh-ti">${ic('milk')}</span><span class="l">${esc(t('totalMilk'))}</span><b class="num">${ql(tot)} L</b>
        ${yl.length ? `<small class="${diff >= 0 ? 'up' : 'down'}"><span class="num">${diff >= 0 ? '▲' : '▼'} ${pct === null ? ql(Math.abs(diff)) + ' L' : Math.abs(pct) + '%'}</span> ${esc(t('vsYesterday'))}</small>` : ''}</div>
      <button class="mh-t" data-act="tab" data-v="farmers"><span class="mh-ti">${ic('users')}</span><span class="l">${esc(t('farmers'))}</span><b class="num">${active}</b>
        <small><span class="num">${farmersIn(tl)}</span> ${esc(t('activeToday').toLowerCase())}</small></button>
      <button class="mh-sh" data-act="tab" data-v="entry"><span class="l">${esc(t('shiftDetails'))}</span><small>${esc(t('today'))}</small>${shiftBox('M')}${shiftBox('E')}</button>
      <div class="mh-t mh-cy"><div class="mh-cyh"><span class="mh-ti">${ic('refresh-cw')}</span><span class="l">${esc(t('thisCycle'))}</span></div>
        <b class="num">${esc(fday(cf))} – ${esc(fday(ct))}</b><i class="mh-bar"><i style="width:${Math.min(100, gone / days * 100).toFixed(0)}%"></i></i>
        <small><span class="num">${left}</span> ${esc(t('daysLeftWord'))}</small></div>
    </div>
  </section>
  ${Pub.adsHtml('dairy', 'hbm')}
  <div class="mh-b">
    <section class="mh-c mh-pend"><div class="mh-ch">${ic('clock')}<b>${esc(t('pending'))}</b></div>
      ${pend.length ? `<span class="mh-pill"><span class="num">${pend.length}</span> ${esc(t('farmers'))}</span>
      <ul>${pend.slice(0, 5).map(f => `<li><button class="mh-pf" data-act="pick" data-id="${f.id}" title="${esc(f.name)}">${avatar(f)}<span><b>${esc(String(f.name).trim().split(/\s+/)[0])}</b><small class="num">#${esc(f.code)}</small></span></button>${f.phone ? `<button class="mh-rm" data-act="remind" data-id="${f.id}" aria-label="${esc(t('remind'))}">${ic('bell')}</button>` : ''}</li>`).join('')}</ul>
      <button class="mh-more" data-act="tab" data-v="entry">${esc(t('viewAll'))}${ic('chevron-right')}</button>`
      : `<p class="done">${ic('circle-check')}<span>${esc(t('allDone'))}</span></p>`}
    </section>
    <div class="mh-mid">
      <section class="mh-c"><div class="mh-ch">${ic('chart-column')}<b>${esc(t('last7'))}</b></div>
        <div class="mh-wk">${week.map(x => `<span class="${x.d === td ? 'on' : ''}" title="${esc(fday(x.d))}: ${qtyf(x.q)} L"><i style="height:${Math.max(4, x.q / wmax * 100).toFixed(0)}%"></i><small>${esc(wd.format(toDate(x.d)))}</small></span>`).join('')}</div>
        <small class="mh-avg">${esc(t('avgPerDay'))} <b class="num">${Math.round(wavg)} L</b></small></section>
      <section class="mh-c"><div class="mh-ch">${ic('history')}<b>${esc(t('recent'))}</b></div>
        ${recent.length ? `<ul class="mh-rec">${recent.map(m => `<li data-act="openMilk" data-id="${m.id}"><i></i><span><b>${esc(farmerById(m.farmer)?.name.split(' ')[0] ?? '—')} – <span class="num">${ql(num(m.qty))} L</span></b><small>${esc(m.date === td ? t('today') : fday(m.date))} · ${esc(sessName(m.session))}</small></span></li>`).join('')}</ul>
        <button class="mh-more" data-act="tab" data-v="entry">${esc(t('seeAll'))}${ic('chevron-right')}</button>` : `<small class="mh-none">${esc(t('noEntries'))}</small>`}</section>
    </div>
    <div class="mh-qs">
      ${tile('user-plus', t('addFarmer'), ' data-act="addFarmer"', ' pri')}
      ${staff ? tile('users', t('farmers'), ' data-act="tab" data-v="farmers"') : tile('leaf', t('s_feed'), ' data-act="addRec" data-kind="product"')}
      ${staff ? tile('printer', t('shiftReport'), ' data-act="homeShift"') : tile('truck', t('plantAcct'), ' data-act="page" data-v="plant"')}
      ${staff ? '' : tile('hand-coins', t('s_advance'), ' data-act="addRec" data-kind="txn"')}
    </div>
  </div>
</div>`;
}

VIEWS.home = () => {
  if (!db.farmers.length) {
    return `<div class="narrow"><div class="card welcome">${empty('droplet', t('noFarmers'),
      `<button class="btn btn-primary btn-lg" data-act="addFarmer">${ic('user-plus')}${esc(t('addFarmer'))}</button>
       <button class="btn" data-act="goSub" data-v="rates">${ic('sliders-horizontal')}${esc(t('rateChart'))}</button>
       <button class="btn" data-act="demoLoad">${ic('users')}${esc(t('demoLoad'))}</button>
       ${Sync.configured() && !Sync.signedIn() ? `<button class="btn" data-act="goSub" data-v="sync">${ic('cloud')}${esc(t('haveAccount'))}</button>` : ''}`)}</div></div>`;
  }
  const td = today(), yd = addDays(td, -1), tl = milkOn(td), yl = milkOn(yd);
  const sess = new Date().getHours() < 13 ? 'M' : 'E', osess = sess === 'M' ? 'E' : 'M';
  const sl = tl.filter(m => m.session === sess), ol = tl.filter(m => m.session === osess);
  const active = db.farmers.filter(f => f.status !== 'inactive').length, staff = isStaff();
  const pend = pendingFor(td, sess), recent = db.milk.slice(-5).reverse();
  const [cf, ct] = cyclePeriod(), due = staff ? [] : billsFor(cf, ct).filter(b => b.net > 0);
  const cycleL = sum(db.milk.filter(m => m.date >= cf && m.date <= ct), 'qty');
  const fatRows = sl.filter(m => num(m.fat) > 0), fatQty = sum(fatRows, 'qty');
  const avgFat = fatQty ? (fatRows.reduce((s, m) => s + num(m.fat) * num(m.qty), 0) / fatQty).toFixed(1) : '–';
  const diff = r2(sum(tl, 'qty') - sum(yl, 'qty')), farmersIn = l => new Set(l.map(m => m.farmer)).size;
  const ov = (icon, label, value, note, cls = '', go = '') => `<${go ? 'button' : 'div'} class="ov"${go}>${ic(icon)}<span class="l">${esc(label)}</span><b class="num${String(value).length > 9 ? ' sm' : ''}">${value}</b><small class="${cls}">${esc(note)}</small></${go ? 'button' : 'div'}>`;
  return `${phoneHome({ td, tl, yl, sess, active, staff, pend, cf, ct, diff, farmersIn })}<div class="dh">${backupNotice()}${signInNotice()}
  <h2 class="ptitle hh">${esc(t('todayOverview'))}</h2>
  <p class="pdate hh">${ic('calendar-dots')}<b>${esc(t('date'))}</b>· ${esc(fdate(td))}</p>
  <div class="ovgrid">
    ${ov('droplet', t('totalMilk'), qtyf(sum(tl, 'qty')) + ' L', yl.length ? `${diff >= 0 ? '+' : '−'}${qtyf(Math.abs(diff))} L ${t('vsYesterday')}` : t('today'), yl.length ? (diff >= 0 ? 'up' : 'down') : '')}
    ${ov('users', t('poured'), `${farmersIn(tl)} / ${active}`, t('activeToday'), '', ' data-act="tab" data-v="farmers"')}
    ${staff ? ov('flask', t('avgFat'), avgFat, sessName(sess)) : ov('banknote', t('totalPayableShort'), rs0(sum(due, 'net')), `${due.length} ${t('farmers')}`, '', ' data-act="tab" data-v="bills"')}
    ${ov('calendar', t('thisCycle'), `${fday(cf)} – ${fday(ct)}`, `${qtyf(cycleL)} L`)}
  </div>
  ${Pub.adsHtml('dairy', 'hbm')}
  <div class="dash"><div>
    <section class="shift"><h2>${ic(sess === 'M' ? 'sun' : 'moon')}${esc(t('shiftDetails'))}</h2><small>${esc(sessName(sess))} · ${esc(fday(td))}</small>
      <div class="sboxes"><div class="sbox">${ic('milk')}<div><span>${esc(t('totalMilk'))}</span><b class="num">${qtyf(sum(sl, 'qty'))} L</b></div></div>
        <div class="sbox">${ic('users')}<div><span>${esc(t('farmers'))}</span><b class="num">${farmersIn(sl)}</b></div></div></div>
      <div class="srow"><span>${ic(osess === 'M' ? 'sun' : 'moon')}${esc(sessName(osess))}</span><span class="num">${qtyf(sum(ol, 'qty'))} L · ${farmersIn(ol)} ${esc(t('farmers'))}</span></div>
      ${staff ? '' : `<div class="srow"><span>${ic('indian-rupee')}${esc(t('amount'))}</span><span class="num">${money(sum(sl, 'amount'))}</span></div>`}
      ${pend.length ? `<button class="pendbar" data-act="homePend">${ic('clock')}<span><b>${esc(t('pending'))}</b><small>${pend.length} ${esc(t('farmers'))} · ${esc(sessName(sess))}</small></span></button>` : ''}
      <div class="actions"><button class="btn btn-primary" data-act="tab" data-v="entry">${ic('plus')}${esc(t('newEntry'))}</button><button class="btn" data-act="homeShift">${ic('printer')}${esc(t('shiftReport'))}</button></div>
    </section>
    <div class="sec-h"><span>${esc(t('quickActions'))}</span></div>
    <div class="qa2grid">
      ${qaBtn('user-plus', t('addFarmer'), ' data-act="addFarmer"')}
      ${qaBtn('users', t('farmers'), ' data-act="tab" data-v="farmers"')}
      ${staff ? '' : qaBtn('hand-coins', t('s_advance'), ' data-act="addRec" data-kind="txn"')}
      ${staff ? '' : qaBtn('leaf', t('s_feed'), ' data-act="addRec" data-kind="product"')}
      ${staff ? '' : qaBtn('truck', t('plantAcct'), ' data-act="page" data-v="plant"')}
      ${staff ? '' : qaBtn('chart-column', t('report'), ' data-act="page" data-v="report"')}
    </div>
    ${Pub.adsHtml('dairy', 'hbd')}
  </div><div>
    <div class="card" id="pendCard"><div class="card-h"><h2>${esc(t('pending'))} · ${esc(sessName(sess))}</h2><span class="num">${pend.length}</span></div>${pendingHtml(pend, 8)}</div>
    <div class="card"><div class="card-h"><h2>${esc(t('last7'))}</h2></div>${chart(addDays(td, -6), td)}</div>
    <div class="card flush"><div class="card-h"><h2>${esc(t('recent'))}</h2></div>
      ${recent.length ? `<ul class="list">${recent.map(m => { const f = farmerById(m.farmer); return `<li class="tap" data-act="openMilk" data-id="${m.id}"><span class="okmark">${ic('check')}</span>
        <div class="grow"><b>${esc(f?.name ?? '—')}</b><small><span class="num">${qtyf(m.qty)} L</span> · ${esc(fday(m.date))} · ${esc(sessName(m.session))}${m.fat ? ' · ' + esc(t('fat')) + ' ' + esc(m.fat) : ''}</small></div>
        ${staff ? '' : `<div class="amt num">${money(m.amount)}</div>`}</li>`; }).join('')}</ul>` : empty('milk', t('noEntries'))}</div>
  </div></div></div>`;
};

// On touch screens milk entry uses its own number keypad, so the phone keyboard never covers the form.
const KP_ORDER = ['eCode', 'eQty', 'eFat', 'eSnf', 'eRate'];
const kpOn = () => false;   // the phone's own keyboard is used for milk entry (custom keypad turned off at the user's request)
const kpCode = () => kpOn() && db.farmers.every(f => /^\d+$/.test(String(f.code)));
function kpMark() {
  if (!kpOn() || !$('#eCode')) return;
  if (!KP_ORDER.includes(ui.kp) || (ui.kp === 'eCode' && !kpCode())) ui.kp = kpCode() ? 'eCode' : 'eQty';
  for (const id of KP_ORDER) $('#' + id)?.closest('label')?.classList.toggle('kp-on', id === ui.kp);
}
VIEWS.entry = () => {
  if (!db.farmers.length) {
    return `<div class="narrow"><div class="card">${empty('users', t('noFarmers'),
      `<button class="btn btn-primary" data-act="addFarmer">${ic('user-plus')}${esc(t('addFarmer'))}</button>`)}</div></div>`;
  }
  const list = milkOn(ui.date).filter(m => m.session === ui.session);
  const pend = pendingFor(ui.date, ui.session);
  const kp = kpOn(), nf = kp ? 'type="text" inputmode="none"' : 'type="number" inputmode="decimal"';
  const key = (v, label) => `<button type="button" data-act="kp" data-v="${v}"${label ? ` aria-label="${esc(label)}"` : ''}>${v === 'del' ? '<svg class="ic ln" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 5h10a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H9l-6-7z"/><path d="m12 9 6 6m0-6-6 6"/></svg>' : v}</button>`;
  const saveBtn = `<button class="btn btn-primary btn-lg" data-act="saveMilk" id="eSave">${ic('check')}${esc(t(ui.editMilk ? 'update' : 'save'))}</button>`;
  return `
  <div class="split"><div>
    <div class="card entry">
      <div class="datenav">
        <button class="btn btn-icon" data-act="day" data-v="-1" aria-label="−1">${ic('chevron-left')}</button>
        <input type="date" id="eDate" value="${ui.date}" max="${today()}" aria-label="${esc(t('date'))}">
        <button class="btn btn-icon" data-act="day" data-v="1" aria-label="+1"${ui.date >= today() ? ' disabled' : ''}>${ic('chevron-right')}</button>
      </div>
      <div class="seg" role="group">
        <button data-act="session" data-v="M" class="m${ui.session === 'M' ? ' on' : ''}" aria-pressed="${ui.session === 'M'}">${ic('sun')}${esc(t('morning'))}</button>
        <button data-act="session" data-v="E" class="e${ui.session === 'E' ? ' on' : ''}" aria-pressed="${ui.session === 'E'}">${ic('moon')}${esc(t('evening'))}</button>
      </div>
      <div class="pick">
        <label>${esc(t('code'))}<input id="eCode" class="big" inputmode="${kpCode() ? 'none' : 'numeric'}" autocomplete="off" enterkeyhint="next"></label>
        <div class="lab"><span>${esc(t('farmer'))}</span>
          <button type="button" class="pickbtn" data-act="picker"><span id="eFarmerName" class="ph">${esc(t('selectFarmer'))}</span>${ic('search')}</button></div>
      </div>
      <input type="hidden" id="eFarmer">
      <p class="last num" id="eLast" hidden></p>
      <div class="row3">
        <label>${esc(t('litres'))}<input id="eQty" class="big" ${nf} autocomplete="off" min="0" step="0.01" enterkeyhint="next" placeholder="0.00"></label>
        <label>${esc(t('fat'))}<input id="eFat" class="big" ${nf} autocomplete="off" min="0" step="0.1" enterkeyhint="next" placeholder="0.0"></label>
        <label>${esc(t(clrMode() ? 'clr' : 'snf'))}<input id="eSnf" class="big" ${nf} autocomplete="off" min="0" step="0.1" enterkeyhint="next" placeholder="0.0"></label>
      </div>
      <p class="last num" id="eClr" hidden></p>
      <div class="payrow">
        <label>${esc(t('rate'))} (₹)<input id="eRate" class="big" ${nf} autocomplete="off" min="0" step="0.01" enterkeyhint="done" placeholder="0.00"></label>
        <div class="total"><span>${esc(t('amount'))}</span><strong id="eAmt" class="num">₹0.00</strong></div>
      </div>
      <div class="notice" id="eWarn" hidden>${ic('triangle-alert')}<span>${esc(t('dupWarn'))}</span></div>
      <div class="notice" id="eWarn2" hidden>${ic('triangle-alert')}<span>${esc(t('checkQuality'))}</span></div>
      ${kp ? `<div class="keypad">${key('1')}${key('2')}${key('3')}${key('del', t('delete'))}${key('4')}${key('5')}${key('6')}<button type="button" class="nx" data-act="kp" data-v="next">${ic('chevron-right')}<span>${esc(t('next'))}</span></button>${key('7')}${key('8')}${key('9')}${key('.')}${key('0')}${saveBtn}</div>` : saveBtn}
      ${ui.editMilk ? `<div class="actions fill"><button class="btn" data-act="cancelEdit">${esc(t('cancel'))}</button><button class="btn btn-danger" data-act="delMilk" data-id="${ui.editMilk}">${ic('trash-2')}${esc(t('delete'))}</button></div>` : ''}
      ${ratesConfigured() ? '' : `<p class="hint">${ic('info')}<span>${esc(t('setRateHint'))}</span></p>`}
    </div>
  </div><div>
    <section class="shift eshift"><h2>${ic(ui.session === 'M' ? 'sun' : 'moon')}${esc(sessName(ui.session))} · ${esc(fday(ui.date))}</h2><small>${esc(t('shiftDetails'))}</small>
      <div class="sboxes"><div class="sbox">${ic('milk')}<div><span>${esc(t('totalMilk'))}</span><b class="num">${qtyf(sum(list, 'qty'))} L</b></div></div>
        <div class="sbox">${ic('users')}<div><span>${esc(t('farmers'))}</span><b class="num">${new Set(list.map(m => m.farmer)).size}</b></div></div></div>
      ${isStaff() ? '' : `<div class="srow"><span>${ic('indian-rupee')}${esc(t('amount'))}</span><span class="num">${money(sum(list, 'amount'))}</span></div>`}
      ${pend.length ? `<button class="pendbar" data-act="homePend">${ic('clock')}<span><b>${esc(t('pending'))}</b><small>${pend.length} ${esc(t('farmers'))}</small></span></button>` : `<p class="done">${ic('circle-check')}<span>${esc(t('allDone'))}</span></p>`}
      ${list.length ? `<div class="actions"><button class="btn btn-sm" data-act="shiftPrint">${ic('printer')}${esc(t('shiftReport'))}</button><button class="btn btn-sm" data-act="shiftShare">${ic('whatsapp')}WhatsApp</button><button class="btn btn-sm" data-act="btPrint">${ic('bluetooth')}${esc(t('printSlip'))}</button>${btNative() ? `<button class="btn btn-sm" data-act="btShift">${ic('bluetooth')}${esc(t('shiftReport'))}</button>` : ''}</div>` : ''}
    </section>
    ${pend.length ? `<div class="card" id="pendCard"><div class="card-h"><h2>${esc(t('pending'))}</h2><span class="num">${pend.length}</span></div>${pendingHtml(pend, 12)}</div>` : ''}
    <div class="card flush">
      <div class="card-h"><h2>${esc(t('recent'))}</h2><span class="num">${list.length}</span></div>
      ${list.length ? `<ul class="list">${[...list].reverse().map(m => milkRow(m)).join('')}</ul>` : empty('milk', t('noEntries'))}
    </div>
  </div></div>`;
};

VIEWS.farmers = () => {
  const pf = ui.farmer && farmerById(ui.farmer);
  if (pf) return farmerProfile(pf);
  ui.farmer = '';
  const bals = db.farmers.map(f => balance(f.id));
  const total = r2(bals.reduce((s, b) => s + Math.max(0, b), 0));
  const act = db.farmers.filter(f => f.status !== 'inactive').length;
  return `<div class="narrow">
    <div class="fhead"><span class="badge">${ic('leaf')}<span class="num">${act}</span> ${esc(t('st_active'))}</span>${isStaff() ? '' : `<small>${esc(t('totalPayableShort'))}<b class="num">${rs0(total)}</b></small>`}</div>
    <div class="toolbar"><div class="search">${ic('search')}<input id="fSearch" type="search" placeholder="${esc(t('search'))}" value="${esc(ui.search)}" aria-label="${esc(t('search'))}"></div>
      <button class="btn btn-primary addf" data-act="addFarmer" aria-label="${esc(t('addFarmer'))}" title="${esc(t('addFarmer'))}">${ic('user-plus')}<span>${esc(t('addFarmer'))}</span></button></div>
    <div class="chips solid">${chipBtn('fFilter', 'all', `${t('all')} ${db.farmers.length}`, ui.fFilter === 'all')}${chipBtn('fFilter', 'pay', `${t('payable')} ${bals.filter(b => b > 0).length}`, ui.fFilter === 'pay')}${chipBtn('fFilter', 'owes', `${t('farmerOwes')} ${bals.filter(b => b < 0).length}`, ui.fFilter === 'owes')}</div>
    <div class="card flush" id="fList">${farmerListHtml()}</div></div>`;
};
function farmerListHtml() {
  const list = filterFarmers(ui.search.trim().toLowerCase()).map(f => [f, balance(f.id)])
    .filter(([, b]) => ui.fFilter === 'all' || (ui.fFilter === 'pay' ? b > 0 : b < 0));
  if (!list.length) return empty(db.farmers.length ? 'search' : 'users', t(db.farmers.length ? 'noMatch' : 'noFarmers'));
  const td = today(), sess = new Date().getHours() < 13 ? 'M' : 'E', tm = {};
  for (const m of milkOn(td)) (tm[m.farmer] ||= []).push(m);
  return `<ul class="list">${list.map(([f, b]) => {
    const ms = tm[f.id] || [], inSess = ms.some(m => m.session === sess);
    const badge = f.status === 'inactive' ? `<span class="badge neg">${esc(t('st_inactive'))}</span>`
      : inSess ? `<span class="badge line">${esc(sessName(sess))}</span>` : `<span class="badge line warn">${esc(t('notYet'))}</span>`;
    return `<li class="tap fcard" data-act="passbook" data-id="${f.id}"><div class="ftop">${avatar(f)}
      <div class="grow"><b>${esc(f.name)}</b><small><span class="num">#${esc(f.code)}</span>${esc([f.village, t(f.type || 'cow')].filter(Boolean).map(x => ' · ' + x).join(''))}</small>
        ${ms.length ? `<span class="today">${ic('droplet')}${esc([...new Set(ms.map(m => sessName(m.session)))].join(' + '))} · <span class="num">${qtyf(sum(ms, 'qty'))} L</span></span>` : `<span class="today no">${esc(t('notToday'))}</span>`}</div>${badge}</div>
      <div class="fbot">${isStaff() ? `<span class="lbl">${esc(t(f.type || 'cow'))}</span>` : `<span><span class="lbl">${esc(t(b < 0 ? 'farmerOwes' : 'payable'))}</span><b class="num${b < 0 ? ' neg' : ''}">${money(Math.abs(b))}</b></span>`}
        <button class="btn btn-sm" data-act="pick" data-id="${f.id}">${ic('plus')}${esc(t('entry'))}</button></div></li>`;
  }).join('')}</ul>`;
}

function farmerPeriods(f) {
  const first = [...milkOf(f.id), ...txnsOf(f.id)].reduce((a, x) => x.date < a ? x.date : a, today());
  return { ...billPresets(), allTime: [first, today()] };
}
const profHead = f => `<div class="phead">${avatar(f)}<div class="grow" style="min-width:0"><h2>${esc(f.name)}</h2>
  <small><span class="act">${esc(t('st_' + (f.status || 'active')))}</span> · <span class="num">#${esc(f.code)}</span>${esc([f.village, t(f.type || 'cow')].filter(Boolean).map(x => ' · ' + x).join(''))}</small></div></div>`;
const ovTile = (icon, label, value, note = '') => `<div class="ov">${ic(icon)}<span class="l">${esc(label)}</span><b class="num${String(value).length > 9 ? ' sm' : ''}">${value}</b>${note ? `<small>${esc(note)}</small>` : ''}</div>`;
const secH = (title, extra = '') => `<div class="sec-h"><h3>${esc(title)}</h3>${extra}</div>`;
const qaBtn = (icon, label, go) => `<button class="qa2"${go}>${ic(icon)}<span>${esc(label)}</span></button>`;
function staffProfile(f) {
  const periods = farmerPeriods(f), [from, to] = periods[ui.fp] || periods.thisCycle;
  const ms = milkOf(f.id).filter(x => x.date >= from && x.date <= to).sort(byDate).reverse();
  return `<div class="narrow"><button class="back" data-act="farmerBack">${ic('arrow-left')}${esc(t('farmers'))}</button>
    ${profHead(f)}
    <div class="qa2grid">${qaBtn('plus', t('newEntry'), ` data-act="pick" data-id="${f.id}"`)}</div>
    <div class="chips">${Object.keys(periods).map(k => chipBtn('fp', k, t(k), ui.fp === k)).join('')}</div>
    <div class="ovgrid">${ovTile('droplet', t('totalMilk'), qtyf(sum(ms, 'qty')) + ' L')}${ovTile('calendar-dots', t('daysPoured'), new Set(ms.map(m => m.date)).size)}</div>
    ${secH(t('milkEntries'), `<span class="badge">${ms.length}</span>`)}
    <div class="card flush">${ms.length ? `<ul class="list">${ms.slice(0, ui.lim).map(m => `<li><span class="code">${ic(m.session === 'M' ? 'sun' : 'moon')}</span>
      <div class="grow"><b>${esc(fday(m.date))} · ${esc(sessName(m.session))}</b><small class="num">${esc(t('fat'))} ${esc(m.fat || '–')} · ${esc(t('snf'))} ${esc(m.snf || '–')}</small></div>
      <div class="amt num">${qtyf(m.qty)} L</div></li>`).join('')}</ul>` : empty('milk', t('noEntries'))}</div>${moreBtn(ms.length)}</div>`;
}
function farmerProfile(f) {
  if (isStaff()) return staffProfile(f);
  const periods = farmerPeriods(f), [from, to] = periods[ui.fp] || periods.thisCycle;
  const inP = x => x.date >= from && x.date <= to;
  const ms = milkOf(f.id).filter(inP).sort(byDate).reverse(), ts = txnsOf(f.id).filter(inP).sort(byDate).reverse();
  const bal = balance(f.id), litres = sum(ms, 'qty'), amt = sum(ms, 'amount');
  const wavg = k => { const r = ms.filter(m => num(m[k]) > 0), w = sum(r, 'qty'); return w ? (r.reduce((a, m) => a + num(m[k]) * num(m.qty), 0) / w).toFixed(k === 'rate' ? 2 : 1) : '–'; };
  const tabs = [['milk', 'milkTab', 'droplet'], ['account', 'accountTab', 'hand-coins'], ['bills', 'bills', 'receipt-text'], ['details', 'detailsTab', 'user-circle']];
  let body = '';
  if (ui.fTab === 'milk') {
    body = `${secH(t('milkEntries'), `<span class="badge">${ms.length}</span>`)}
      ${ms.length ? `<div class="bacts"><button class="btn btn-sm" data-act="printFarmer">${ic('printer')}${esc(t('printStatement'))}</button><button class="btn btn-sm" data-act="printYear">${ic('calendar')}${esc(t('yearStatement'))}</button><button class="btn btn-sm" data-act="waStatement" data-id="${f.id}">${ic('whatsapp')}WhatsApp</button></div>` : ''}
      <div class="card flush">${ms.length ? `<ul class="list">${ms.slice(0, ui.lim).map(m => `<li class="tap" data-act="openMilk" data-id="${m.id}"><span class="code">${ic(m.session === 'M' ? 'sun' : 'moon')}</span>
        <div class="grow"><b>${esc(fday(m.date))}</b><small class="num segs"><span><i>${esc(t('fat'))} ${esc(m.fat || '–')}</i><i>${esc(t('snf'))} ${esc(m.snf || '–')}</i><i>${money(m.rate)}</i></span></small></div>
        <div class="amt"><span class="mpill${m.session === 'E' ? ' e' : ''} num">${qtyf(m.qty)} L · ${esc(sessName(m.session))}</span><small class="num">${money(m.amount)}</small></div></li>`).join('')}</ul>` : empty('milk', t('noEntries'))}</div>${moreBtn(ms.length)}`;
  } else if (ui.fTab === 'account') {
    const tot = k => sum(ts.filter(x => k.includes(x.type)), 'amount');
    body = `${secH(t('accountTab'))}<div class="sumboxes"><div class="sumbox"><b class="num">${rs0(advLeft(f.id))}</b><span>${esc(t('advLeft'))}</span></div><div class="sumbox"><b class="num">${rs0(feedLeft(f.id))}</b><span>${esc(t('feedLeft'))}</span></div><div class="sumbox"><b class="num">${rs0(tot(['payment']))}</b><span>${esc(t('paid'))}</span></div></div>
      <div class="toolbar acts"><button class="btn" data-act="addRec" data-kind="product" data-farmer="${f.id}">${ic('truck')}${esc(t('addProduct'))}</button>
        <button class="btn btn-primary" data-act="addRec" data-kind="txn" data-farmer="${f.id}">${ic('plus')}${esc(t('addTxn'))}</button></div>
      <div class="card flush">${ts.length ? `<ul class="list">${ts.slice(0, ui.lim).map(x => `<li class="tap" data-act="editRec" data-kind="txn" data-id="${x.id}">
        <div class="grow"><b>${esc(t('s_' + x.type))}</b><small>${esc(fday(x.date))}${x.note ? ' · ' + esc(x.note) : ''}</small></div>
        <div class="amt num${x.type === 'bonus' || GIVEN.has(x.type) ? '' : ' neg'}">${x.type === 'bonus' ? '+' : GIVEN.has(x.type) ? '' : '−'}${money(x.amount)}</div>${ic('chevron-right', 'chev')}</li>`).join('')}</ul>` : empty('hand-coins', t('noEntries'))}</div>${moreBtn(ts.length)}`;
  } else if (ui.fTab === 'bills') {
    const rows = []; let p = cyclePeriod();
    for (let i = 0; i < 12; i++) { const b = billFor(f, p[0], p[1]); if (b.pm.length || b.pt.length) rows.push([p, b]); p = cyclePeriod(toDate(addDays(p[0], -1))); }
    body = `${secH(t('bills'), `<span class="badge">${rows.length}</span>`)}<div class="card flush">${rows.length ? `<ul class="list">${rows.map(([[a, z], b]) => `<li class="tap" data-act="viewBillP" data-id="${f.id}" data-from="${a}" data-to="${z}"><span class="stat-ic">${ic('receipt-text')}</span>
        <div class="grow"><b>${esc(fday(a))} – ${esc(fdate(z))}</b><small class="num">${qtyf(b.litres)} L · ${money(b.milkAmt)}</small></div>
        <div class="amt"><span class="num${b.net < 0 ? ' neg' : ''}">${money(Math.abs(b.net))}</span><span class="badge${b.net > 0 ? ' line warn' : b.net < 0 ? ' neg' : ''}">${esc(t(b.net > 0 ? 'due' : b.net < 0 ? 'farmerOwes' : 'paid'))}</span></div>${ic('chevron-right', 'chev')}</li>`).join('')}</ul>` : empty('receipt-text', t('noBills'))}</div>`;
  } else {
    const row = (k, v) => `<dt>${esc(t(k))}</dt><dd>${esc(v || '–')}</dd>`;
    body = `<div class="card">${hic('user-circle', t('detailsLogin'))}<dl class="kv wrap">${row('code', f.code)}${row('name', f.name)}${row('phone', f.phone)}${row('village', f.village)}${row('milkType', t(f.type || 'cow'))}
      ${row('status', t('st_' + (f.status || 'active')))}${row('joined', f.joined ? fdate(f.joined) : '')}${row('farmerGmail', f.gmail)}${row('upiId', f.upi)}${row('bankName', f.bankName)}${row('bankAcc', f.bankAcc)}${row('ifsc', f.ifsc)}${row('note', f.note)}</dl>
      <div class="actions"><button class="btn btn-primary" data-act="editFarmer" data-id="${f.id}">${ic('pencil')}${esc(t('edit'))}</button></div></div>${portalCard(f)}`;
  }
  const tel = String(f.phone || '').replace(/[^\d+]/g, ''), adv = advLeft(f.id), feed = feedLeft(f.id);
  return `<div class="narrow"><button class="back" data-act="farmerBack">${ic('arrow-left')}${esc(t('farmers'))}</button>
    ${profHead(f)}
    <div class="sumboxes"><div class="sumbox main${bal < 0 ? ' neg' : ''}"><b class="num">${rs0(Math.abs(bal))}</b><span>${esc(t(bal < 0 ? 'farmerOwes' : 'payable'))}</span></div>
      <div class="sumbox"><b class="num">${rs0(adv)}</b><span>${esc(t('advLeft'))}</span></div>
      ${feed > 0 ? `<div class="sumbox"><b class="num">${rs0(feed)}</b><span>${esc(t('feedLeft'))}</span></div>` : ''}</div>
    <p class="qtitle">${esc(t('quickActions'))}</p>
    <div class="qa2grid">${qaBtn('plus', t('newEntry'), ` data-act="pick" data-id="${f.id}"`)}${qaBtn('hand-coins', t('s_advance'), ` data-act="addRec" data-kind="txn" data-farmer="${f.id}"`)}${qaBtn('leaf', t('s_feed'), ` data-act="addRec" data-kind="product" data-farmer="${f.id}"`)}
      ${qaBtn('whatsapp', 'WhatsApp', ` data-act="waStatement" data-id="${f.id}"`)}${tel ? `<a class="qa2" href="tel:${esc(tel)}">${ic('phone')}<span>${esc(t('call'))}</span></a>` : ''}${qaBtn('pencil', t('edit'), ` data-act="editFarmer" data-id="${f.id}"`)}</div>
    <div class="chips">${Object.keys(periods).map(k => chipBtn('fp', k, t(k), ui.fp === k)).join('')}</div>
    <div class="ovgrid">${ovTile('droplet', t('totalMilk'), qtyf(litres) + ' L')}${ovTile('indian-rupee', t('milkAmt'), rs0(amt), litres ? `${t('avgRate')} ${money(amt / litres)}` : '')}
      ${ovTile('calendar-dots', t('daysPoured'), new Set(ms.map(m => m.date)).size)}${ovTile('flask', t('avgFat'), wavg('fat'), `${t('avgSnf')} ${wavg('snf')}`)}</div>
    <div class="card"><div class="card-h"><h2>${esc(t('last14'))}</h2></div>${chart(addDays(today(), -13), today(), f.id)}</div>
    <div class="ptabs" role="tablist">${tabs.map(([k, l, icn]) => `<button role="tab" aria-selected="${ui.fTab === k}" data-act="fTab" data-v="${k}" class="${ui.fTab === k ? 'on' : ''}">${ic(icn)}<span>${esc(t(l))}</span></button>`).join('')}</div>
    ${body}</div>`;
}

/** Set how much of a farmer's advance is cut from the bill period on screen. Zero removes the cut. */
function setCut(kind, fid, amt) {
  const [, cutT, prefix] = DUES[kind], id = `${prefix}${fid}-${ui.billFrom}`, cur = db.txns.find(x => x.id === id);
  const max = r2(dueLeft(kind, fid) + (cur ? num(cur.amount) : 0));
  // the cut comes out of this bill's money only: never more than what this bill pays the farmer
  const b = billFor(farmerById(fid), ui.billFrom, ui.billTo), room = r2(Math.max(0, b.net + b.paid + (cur ? num(cur.amount) : 0)));
  amt = r2(Math.max(0, amt));
  if (amt > max) { notify(`${t(kind === 'adv' ? 'cutMax' : 'cutMaxFeed')} ${money(max)}`, 'error'); amt = max; }
  if (amt > room) { notify(`${t('cutMaxBill')} ${money(room)}`, 'error'); amt = room; }
  const before = slim(cur);
  if (!amt) { db.txns = db.txns.filter(x => x.id !== id); if (cur) logChange('delete', 'txn', recLine('txn', cur), { coll: 'txns', ref: id, before }); }
  else if (cur) { if (num(cur.amount) !== amt) { cur.amount = amt; cur.date = payDate(); logChange('edit', 'txn', `${recLine('txn', before)}  →  ${recLine('txn', cur)}`, { coll: 'txns', ref: id, before, after: slim(cur) }); } }
  else { const rec = { id, date: payDate(), farmer: fid, type: cutT, amount: amt, note: '' }; db.txns.push(rec); logChange('add', 'txn', recLine('txn', rec), { coll: 'txns', ref: id, after: slim(rec) }); }
  save();
}
/** One line under a bill row: what is still due, and the box to type this bill's cut. */
function cutRow(kind, b) {
  const left = kind === 'adv' ? b.advLeft : b.feedLeft, done = kind === 'adv' ? b.cut : b.fcut;
  if (!(left > 0 || done > 0)) return '';
  const cur = db.txns.find(x => x.id === `${DUES[kind][2]}${b.f.id}-${ui.billFrom}`)?.amount ?? '';
  return `<div class="advrow"><span>${ic(kind === 'adv' ? 'hand-coins' : 'package')}${esc(t(kind === 'adv' ? 'advLeft' : 'feedLeft'))}<b class="num">${money(left)}</b></span>
    <label><span>${esc(t('cutNow'))}</span><input class="cut num" data-kind="${kind}" data-cut="${b.f.id}" type="number" inputmode="decimal" min="0" step="1" placeholder="0" value="${esc(cur)}"></label></div>`;
}

VIEWS.bills = () => {
  if (!ui.billFrom) [ui.billFrom, ui.billTo] = cyclePeriod();
  const bills = billsFor(ui.billFrom, ui.billTo);
  const presets = billPresets();
  const owed = b => r2(b.net + b.paid);   // what the bill came to before this period's payments
  const due = bills.filter(b => b.net > 0), shown = bills.filter(b => ui.bFilter === 'all' || (ui.bFilter === 'due' ? b.net > 0 : b.net <= 0));
  const card = b => {
    const tot = owed(b), pct = tot > 0 ? Math.min(100, Math.round(b.paid / tot * 100)) : 100;
    const badge = b.net < 0 ? `<span class="badge neg">${esc(t('farmerOwes'))}</span>` : b.net === 0 ? `<span class="badge">${esc(t('fullyPaid'))}</span>`
      : b.paid > 0 ? `<span class="badge warn">${esc(t('partPaid'))}</span>` : `<span class="badge line warn">${esc(t('due'))}</span>`;
    return `<li class="bcard"><div class="bc-top" data-act="viewBill" data-id="${b.f.id}"><div style="min-width:0"><b>${esc(b.f.name)}</b>
        <small><span class="num">#${esc(b.f.code)}</span>${esc([b.f.village, t(b.f.type || 'cow')].filter(Boolean).map(x => ' · ' + x).join(''))} · <span class="num">${qtyf(b.litres)} L</span></small></div>${badge}</div>
      <div class="bc-cols"><div><span>${esc(t('totalBill'))}</span><b class="num">${rs0(tot)}</b></div><div><span>${esc(t('paid'))}</span><b class="num pos">${rs0(b.paid)}</b></div>
        <div><span>${esc(t(b.net < 0 ? 'farmerOwes' : 'due'))}</span><b class="num${b.net !== 0 ? ' neg' : ''}">${rs0(Math.abs(b.net))}</b></div></div>
      <div class="bc-barrow"><div class="bc-bar"><i style="width:${pct}%"></i></div><span class="num">${pct}% ${esc(t('pctPaid'))}</span></div>
      ${cutRow('adv', b)}${cutRow('feed', b)}
      <div class="bc-acts${b.net > 0 ? '' : ' one'}">${b.net > 0 ? `<button class="btn btn-primary" data-act="payBill" data-id="${b.f.id}">${esc(t('payRemaining'))}</button>` : ''}<button class="btn" data-act="viewBill" data-id="${b.f.id}">${esc(t('viewBill'))}</button></div></li>`;
  };
  return `<div class="narrow">
  <div class="chips">${Object.entries(presets).map(([k, [a, b]]) => chipBtn('billPreset', k, t(k), a === ui.billFrom && b === ui.billTo)).join('')}</div>
  <div class="card">
    <div class="row2 last0"><label>${esc(t('from'))}<input type="date" id="bFrom" value="${ui.billFrom}"></label>
      <label>${esc(t('to'))}<input type="date" id="bTo" value="${ui.billTo}"></label></div>
  </div>
  <div class="sec-h"><span>${esc(t('payStatus'))}</span></div>
  <div class="bstat"><div><span>${esc(t('totalPayableShort'))}</span><b class="num">${rs0(bills.reduce((s, b) => s + Math.max(0, owed(b)), 0))}</b></div>
    <div><span>${esc(t('totalPaid'))}</span><b class="num pos">${rs0(sum(bills, 'paid'))}</b></div>
    <div><span>${esc(t('remainingDue'))}</span><b class="num neg">${rs0(sum(due, 'net'))}</b></div>
    <div><span>${esc(t('farmersPending'))}</span><b class="num">${due.length} / ${bills.length}</b></div></div>
  <div class="card mstats">${[[t('litres'), qtyf(sum(bills, 'litres')) + ' L'], [t('milkAmt'), moneyShort(sum(bills, 'milkAmt'))], [t('cutTotal'), moneyShort(sum(bills, 'cut') + sum(bills, 'fcut'))],
    [t('advOutTotal'), moneyShort(sum(bills, 'advLeft'))], [t('feedOutTotal'), moneyShort(sum(bills, 'feedLeft'))]].map(([l, v]) => `<div><span>${esc(l)}</span><b class="num">${v}</b></div>`).join('')}</div>
  ${bills.length ? `<div class="bacts"><button class="btn btn-sm btn-primary" data-act="payAll">${ic('banknote')}${esc(t('payAll'))}</button><button class="btn btn-sm" data-act="waAll">${ic('whatsapp')}${esc(t('sendAll'))}</button><button class="btn btn-sm" data-act="bankCsv">${ic('bank')}${esc(t('bankFile'))}</button><button class="btn btn-sm" data-act="payRegister">${ic('list-checks')}${esc(t('payRegister'))}</button><button class="btn btn-sm" data-act="printAll">${ic('printer')}${esc(t('printAll'))}</button></div>
  <div class="chips solid">${chipBtn('bFilter', 'all', `${t('allFarmers')} ${bills.length}`, ui.bFilter === 'all')}${chipBtn('bFilter', 'due', `${t('duePay')} ${due.length}`, ui.bFilter === 'due')}${chipBtn('bFilter', 'paid', `${t('fullyPaid')} ${bills.length - due.length}`, ui.bFilter === 'paid')}</div>` : ''}
  <div class="card flush">${shown.length ? `<ul class="list">${shown.slice(0, ui.lim).map(card).join('')}</ul>` : empty('receipt-text', t(bills.length ? 'noMatch' : 'noBills'))}</div>${moreBtn(shown.length)}</div>`;
};
function billPresets() {
  const cur = cyclePeriod(), d = new Date();
  return { thisCycle: cur, lastCycle: cyclePeriod(toDate(addDays(cur[0], -1))), thisMonth: [ymd(new Date(d.getFullYear(), d.getMonth(), 1)), ymd(new Date(d.getFullYear(), d.getMonth() + 1, 0))] };
}

const SUBS = {};
// Every page outside the main tabs: [id, icon, title key, group, account tab]. Shown in the sidebar on wide screens
// and as one-tap tiles on the More page on phones.
const PAGES = [
  ['plant', 'truck', 'plantAcct', 'gDairy', 'sale'], ['lender', 'user-circle', 'personAdv', 'gDairy', 'oadv'], ['faccount', 'hand-coins', 'farmerAcct', 'gDairy', 'txn'], ['feedpage', 'package', 'feedStock', 'gDairy', 'stock'], ['expensepage', 'wallet', 'expenses', 'gDairy', 'expense'],
  ['report', 'chart-column', 'report', 'gReports'], ['bonus', 'banknote', 'bonus', 'gReports'], ['rates', 'sliders-horizontal', 'rateChart', 'gReports'],
  ['sync', 'cloud', 'sync', 'gApp'], ['backup', 'database-backup', 'backup', 'gApp'], ['history', 'history', 'history', 'gApp'], ['plan', 'key', 'plan', 'gApp'], ['settings', 'settings', 'settings', 'gApp']
];
const ACCT_GROUP = { sale: 'plant', ptx: 'plant', oadv: 'lender', txn: 'faccount', stock: 'feedpage', expense: 'expensepage' };
/** Which page of PAGES is open (the four account pages all use the "accounts" screen). */
const pageId = () => ui.tab !== 'more' ? '' : ui.sub === 'accounts' ? ACCT_GROUP[ui.acct] : ui.sub;
/** Pages listed in the side menu and on More. Plan & activation opens from Settings. */
const MENU = PAGES.filter(p => p[0] !== 'plan');
const pageTitle = () => { const p = PAGES.find(x => x[0] === pageId()); return p ? t(p[2]) : ''; };
const pageBtn = ([id, icon, title, , acct], cls) => `<button class="${cls}${pageId() === id || (id === 'settings' && pageId() === 'plan') ? ' on' : ''}" data-act="page" data-v="${id}"${pageId() === id ? ' aria-current="page"' : ''}>${cls === 'tile' ? `<span class="stat-ic">${ic(icon)}</span>` : ic(icon)}<span>${esc(t(title))}</span></button>`;
const PAGE_DESC = { plant: 'plantDesc', lender: 'personAdvDesc', faccount: 'farmerAcctDesc', feedpage: 'feedDesc', expensepage: 'expenseDesc', report: 'reportDesc', bonus: 'bonusDesc', rates: 'ratesDesc', sync: 'syncDesc', backup: 'backupDesc', history: 'historyDesc', plan: 'planDesc', settings: 'settingsDesc' };
const pageHead = () => { const p = PAGES.find(x => x[0] === pageId()); return p ? `<div class="pghead"><span class="stat-ic">${ic(p[1])}</span><p>${esc(t(PAGE_DESC[p[0]]))}</p></div>` : ''; };
const hic = (icon, title, extra = '') => `<div class="card-h ich"><h2><span class="hic">${ic(icon)}</span>${esc(title)}</h2>${extra}</div>`;
const SUB_TITLE = { sync: 'sync', accounts: 'accounts', report: 'report', bonus: 'bonus', rates: 'rateChart', backup: 'backup', history: 'history', settings: 'settings' };

VIEWS.more = () => {
  if (SUBS[ui.sub]) return `<div class="narrow">${back()}${pageHead()}${SUBS[ui.sub]()}</div>`;
  const groups = [...new Set(MENU.map(p => p[3]))];
  return `<div class="narrow">${backupNotice()}${groups.map(g => `<h3 class="grp">${esc(t(g))}</h3><div class="tiles">${MENU.filter(p => p[3] === g).map(p => pageBtn(p, 'tile')).join('')}</div>`).join('')}
    <p class="foot">${esc(t('app'))} ${APP_VERSION}</p></div>`;
};

const G_LOGO = '<svg class="glogo" viewBox="0 0 48 48" aria-hidden="true"><path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"/><path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"/><path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"/><path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"/></svg>';
SUBS.sync = () => {
  if (!Sync.configured()) return `<div class="card">${empty('cloud-off', t('syncSetup'))}</div>`;
  if (Sync.signedIn()) return `<div class="card">
      <div class="balance"><span class="lbl">${esc(t('signedInAs'))}</span><b class="mail">${esc(Sync.email())}</b><span class="muted small" id="syncStatus">${esc(Sync.statusText())}</span></div>
      <div class="actions top0"><button class="btn btn-primary" data-act="syncNow">${ic('refresh-cw')}${esc(t('syncNow'))}</button>
        <button class="btn" data-act="signOut">${ic('log-out')}${esc(t('signOut'))}</button></div></div>
    <p class="note">${esc(t('syncIntro'))}</p><p class="note">${esc(t(typeof SYNC_CONFIG === 'object' && SYNC_CONFIG && SYNC_CONFIG.phone ? 'sameMethod' : 'sameMethodNoPhone'))}</p>`;
  const phone = Sync.phoneOn(), tab = phone ? ui.authTab : 'email';
  const phoneForm = ui.otpFor ? `<form id="otpForm" novalidate>
      <p class="note">${esc(t('otpSent'))} <b class="ink num">${esc(ui.otpFor)}</b></p>
      <label class="field">${esc(t('otp'))}<input id="aOtp" class="big" inputmode="numeric" autocomplete="one-time-code" maxlength="6"></label>
      <button class="btn btn-primary btn-lg" data-act="otpVerify">${esc(t('verify'))}</button>
      <div class="actions fill"><button type="button" class="btn" data-act="otpBack">${esc(t('changeNumber'))}</button></div></form>`
    : `<form id="phoneForm" novalidate>
      <div class="lab field"><span>${esc(t('mobile'))}</span><div class="tel"><span class="num">+91</span><input id="aPhone" type="tel" inputmode="numeric" autocomplete="tel-national" maxlength="10" aria-label="${esc(t('mobile'))}"></div></div>
      <button class="btn btn-primary btn-lg" data-act="otpSend">${esc(t('sendOtp'))}</button></form>`;
  const emailForm = `<form id="authForm" novalidate>
      <label class="field">${esc(t('email'))}<input id="aEmail" type="email" inputmode="email" autocomplete="username" autocapitalize="none" spellcheck="false" maxlength="120"></label>
      <label class="field">${esc(t('password'))}<input id="aPass" type="password" autocomplete="current-password" maxlength="100"></label>
      <button class="btn btn-primary btn-lg" data-act="signIn">${esc(t('signIn'))}</button>
      <div class="actions fill"><button type="button" class="btn" data-act="signUp">${esc(t('createAccount'))}</button><button type="button" class="btn" data-act="forgot">${esc(t('forgot'))}</button></div></form>`;
  return `<div class="card auth"><p class="note">${esc(t('syncIntro'))}</p>
    <button class="btn btn-lg gbtn" data-act="authGoogle">${G_LOGO}${esc(t('withGoogle'))}</button>
    <div class="or"><span>${esc(t('or'))}</span></div>
    ${phone ? `<div class="seg" role="group"><button data-act="authTab" data-v="phone" class="${tab === 'phone' ? 'on' : ''}">${ic('phone')}${esc(t('mobile'))}</button><button data-act="authTab" data-v="email" class="${tab === 'email' ? 'on' : ''}">${esc(t('email'))}</button></div>` : ''}
    ${tab === 'phone' ? phoneForm : emailForm}</div>
    <p class="note">${esc(t(typeof SYNC_CONFIG === 'object' && SYNC_CONFIG && SYNC_CONFIG.phone ? 'sameMethod' : 'sameMethodNoPhone'))}</p>`;
};
let authBusy = false;
async function authRun(fn) {
  if (authBusy) return; authBusy = true;
  try { await fn(); }
  catch (e) { console.error(e); const m = Sync.authMsg(e); if (m) notify(t(m) + authCode(e), 'error'); }
  finally { authBusy = false; }
}
// A short code after the message (for example "(native-no-reply)") tells support what went wrong.
const authCode = e => { const c = String(e && e.code || '').replace(/^auth\//, ''); return c && !/^(invalid-credential|wrong-password|user-not-found|invalid-email|email-already-in-use|weak-password)$/.test(c) ? ` (${c}${e.detail ? ': ' + e.detail : ''})` : ''; };
window.addEventListener('milk-auth-error', e => notify(t(e.detail.m) + authCode(e.detail), 'error'));
function authEmail(kind) {
  const email = $('#aEmail').value.trim(), pw = $('#aPass').value;
  if (!email) { notify(t('authBad'), 'error'); return $('#aEmail').focus(); }
  if (pw.length < 6) { notify(t('authWeak'), 'error'); return $('#aPass').focus(); }
  return authRun(() => Sync[kind](email, pw));
}

// A payment for a finished bill period is dated inside that period, so the bill shows as settled; the note keeps the real day.
const payDate = () => ui.billTo < today() ? ui.billTo : today();
const payNote = () => ui.billTo < today() ? `${t('paid')} ${fday(today())}` : '';
const loanLeft = l => r2(num(l.amount) - sum(db.txns.filter(x => x.loan === l.id), 'amount'));

/** Advances the dairy took from a person (not the plant, not a farmer): one line per person with what was taken and what was deducted. */
const personKey = n => String(n || '').trim().toLowerCase();
function people() {
  const m = new Map();
  for (const x of [...db.oadv].sort(byDate)) {
    const k = personKey(x.person); if (!k) continue;
    const o = m.get(k) || m.set(k, { name: String(x.person).trim(), take: 0, cut: 0 }).get(k);
    o[x.type === 'ocut' ? 'cut' : 'take'] += num(x.amount);
  }
  return [...m.values()].sort((a, b) => a.name.localeCompare(b.name));
}

SUBS.accounts = () => {
  const seg = [['txn', 'farmerAcct'], ['stock', 'feedStock'], ['sale', 'plantMilk'], ['ptx', 'plantMoney'], ['oadv', 'personAdv'], ['expense', 'expenses']];
  const plants = () => {
    const m = {}, at = b => { const k = String(b || '').trim() || t('plant'); return m[k] || (m[k] = { l: 0, milk: 0, adv: 0, rec: 0 }); };
    for (const x of db.sales) { const o = at(x.buyer); o.l += num(x.qty); o.milk += num(x.amount); }
    for (const x of db.ptx) at(x.buyer)[x.type === 'padvance' ? 'adv' : 'rec'] += num(x.amount);
    return Object.entries(m).sort((a, b) => a[0].localeCompare(b[0]));
  };
  const plantCards = () => plants().map(([name, o]) => { const bal = r2(o.milk - o.adv - o.rec); return `<div class="card"><div class="card-h"><h2>${esc(name)}</h2></div>
    <dl class="kv"><dt>${esc(t('milkSupplied'))}</dt><dd>${qtyf(o.l)} L · ${money(o.milk)}</dd><dt>${esc(t('advTaken'))}</dt><dd>${minus(o.adv)}</dd><dt>${esc(t('received'))}</dt><dd>${minus(o.rec)}</dd>
      <dt class="tot">${esc(t(bal < 0 ? 'youOwePlant' : 'plantOwes'))}</dt><dd class="tot${bal < 0 ? ' neg' : ''}">${money(Math.abs(bal))}</dd></dl></div>`; }).join('');
  const peopleCards = () => people().map(o => { const bal = r2(o.take - o.cut); return `<div class="card"><div class="card-h"><h2>${esc(o.name)}</h2>${bal > 0 ? `<button class="btn btn-sm" data-act="addRec" data-kind="oadv" data-type="ocut" data-person="${esc(o.name)}">${ic('banknote')}${esc(t('deduct'))}</button>` : ''}</div>
    <dl class="kv"><dt>${esc(t('advTaken'))}</dt><dd>${money(o.take)}</dd><dt>${esc(t('advDeducted'))}</dt><dd>${minus(o.cut)}</dd>
      <dt class="tot">${esc(t(bal < 0 ? 'personOwes' : 'youOwePerson'))}</dt><dd class="tot${bal > 0 ? ' neg' : ''}">${money(Math.abs(bal))}</dd></dl></div>`; }).join('');
  const stockNow = () => {
    const m = {};
    for (const x of db.stock) m[x.item] = (m[x.item] || 0) + num(x.qty);
    for (const x of db.txns) if (x.item && num(x.qty)) m[x.item] = (m[x.item] || 0) - num(x.qty);
    return Object.entries(m).sort((a, b) => a[0].localeCompare(b[0]));
  };
  const F = FORMS[ui.acct];
  const rows = [...db[F.store]].sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));
  const line = {
    txn: x => [farmerLabel(farmerById(x.farmer)), [t('s_' + x.type), x.note].filter(Boolean).join(' · ')],
    expense: x => [t('cat_' + x.category), x.note],
    sale: x => [x.buyer || t('sales'), `${qtyf(x.qty)} L × ${money(x.rate)}${num(x.sent) ? ` · ${t('shortage')} ${qtyf(num(x.sent) - num(x.qty))} L` : ''}${num(x.fat) ? ` · ${t('fat')} ${x.fat}` : ''}`],
    loan: x => [farmerLabel(farmerById(x.farmer)), `${t('emi')} ${money(x.emi)} · ${t('outstanding')} ${money(loanLeft(x))}`],
    stock: x => [x.item, `${x.qty} × ${money(x.rate)}${x.note ? ' · ' + x.note : ''}`],
    ptx: x => [x.buyer || t('plant'), [t('s_' + x.type), x.note].filter(Boolean).join(' · ')],
    oadv: x => [x.person || '–', [t('s_' + x.type), x.note].filter(Boolean).join(' · ')]
  }[ui.acct];
  const mine = seg.filter(([k]) => ACCT_GROUP[k] === ACCT_GROUP[ui.acct]), isPlant = ACCT_GROUP[ui.acct] === 'plant';
  return `${mine.length > 1 ? `<div class="chips">${mine.map(([k, l]) => chipBtn('acct', k, t(l), ui.acct === k)).join('')}</div>` : ''}
  ${ui.acct === 'sale' || ui.acct === 'ptx' ? plantCards() : ''}${ui.acct === 'oadv' ? peopleCards() : ''}
  ${ui.acct === 'stock' && stockNow().length ? `<div class="card"><div class="card-h"><h2>${esc(t('stockInHand'))}</h2></div><dl class="kv">${stockNow().map(([k, q]) => `<dt>${esc(k)}</dt><dd class="${q < 0 ? 'neg' : ''}">${r2(q)}</dd>`).join('')}</dl></div>` : ''}
  ${rows.length ? `<div class="acsum"><span class="stat-ic">${ic({ txn: 'hand-coins', expense: 'wallet', sale: 'truck', ptx: 'bank', oadv: 'user-circle', loan: 'bank', stock: 'package' }[ui.acct] || 'wallet')}</span><div><span>${esc(t(ui.acct === 'oadv' ? 'totalOwed' : 'total'))}</span><b class="num">${money(ui.acct === 'oadv' ? Math.max(0, r2(sum(people().map(o => ({ a: Math.max(0, o.take - o.cut) })), 'a'))) : sum(rows, 'amount'))}</b></div><small class="num">${rows.length} ${esc(t(rows.length === 1 ? 'entryOne' : 'entriesN'))}</small></div>` : ''}
  <div class="toolbar acts">
    ${ui.acct === 'txn' ? `<button class="btn" data-act="addRec" data-kind="product">${ic('package')}${esc(t('addProduct'))}</button>` : ''}
    ${ui.acct === 'stock' ? `<button class="btn" data-act="addRec" data-kind="product">${ic('package')}${esc(t('addProduct'))}</button>` : ''}
    ${isPlant ? `<button class="btn${ui.acct === 'ptx' ? ' btn-primary' : ''}" data-act="addRec" data-kind="ptx">${ic('bank')}${esc(t('addPlantTxn'))}</button><button class="btn${ui.acct === 'sale' ? ' btn-primary' : ''}" data-act="addRec" data-kind="sale">${ic('truck')}${esc(t('addSale'))}</button>`
      : ui.acct === 'oadv' ? `<button class="btn" data-act="addRec" data-kind="oadv" data-type="ocut">${ic('banknote')}${esc(t('deduct'))}</button><button class="btn btn-primary" data-act="addRec" data-kind="oadv" data-type="otake">${ic('plus')}${esc(t('s_otake'))}</button>`
      : `<button class="btn btn-primary" data-act="addRec" data-kind="${ui.acct}">${ic('plus')}${esc(t(F.title))}</button>`}</div>
  <div class="card flush">${rows.length ? `<ul class="list">${rows.slice(0, ui.lim).map(x => { const [a, b] = line(x); return `
      <li class="tap" data-act="editRec" data-kind="${ui.acct}" data-id="${x.id}">
        <div class="grow"><b>${esc(a)}</b><small>${esc(fday(x.date))}${b ? ' · ' + esc(b) : ''}</small></div>
        <div class="amt num">${money(x.amount)}</div>${ic('chevron-right', 'chev')}</li>`; }).join('')}</ul>`
      : empty({ txn: 'hand-coins', expense: 'truck', sale: 'truck', ptx: 'bank', oadv: 'user-circle', loan: 'bank', stock: 'package' }[ui.acct], t('noEntries'))}</div>${moreBtn(rows.length)}`;
};

SUBS.report = () => {
  if (!ui.repFrom) { const d = new Date(); ui.repFrom = ymd(new Date(d.getFullYear(), d.getMonth(), 1)); ui.repTo = today(); }
  const inP = x => x.date >= ui.repFrom && x.date <= ui.repTo;
  const ms = db.milk.filter(inP), ss = db.sales.filter(inP), es = db.expenses.filter(inP);
  const bought = sum(ms, 'amount'), sold = sum(ss, 'amount'), exp = sum(es, 'amount'), profit = r2(sold - bought - exp);
  const byF = {}; for (const m of ms) byF[m.farmer] = (byF[m.farmer] || 0) + num(m.qty);
  const top = Object.entries(byF).sort((a, b) => b[1] - a[1]).slice(0, 5), topMax = top[0]?.[1] || 1;
  const exportBtn = (v, l) => `<button class="btn btn-sm" data-act="csv" data-v="${v}">${ic('file-spreadsheet')}${esc(t(l))}</button>`;
  return `<div class="card"><div class="row2 last0"><label>${esc(t('from'))}<input type="date" id="rFrom" value="${ui.repFrom}"></label>
      <label>${esc(t('to'))}<input type="date" id="rTo" value="${ui.repTo}"></label></div></div>
    <div class="card"><dl class="kv"><dt>${esc(t('milkBought'))}</dt><dd>${qtyf(sum(ms, 'qty'))} L · ${money(bought)}</dd>
      <dt>${esc(t('milkSold'))}</dt><dd>${qtyf(sum(ss, 'qty'))} L · ${money(sold)}</dd>
      ${ss.some(x => num(x.sent)) ? `<dt>${esc(t('dispatchShort'))}</dt><dd>${qtyf(ss.reduce((a, x) => a + (num(x.sent) ? num(x.sent) - num(x.qty) : 0), 0))} L</dd>` : ''}
      <dt>${esc(t('milkDiff'))}</dt><dd>${qtyf(sum(ms, 'qty') - sum(ss, 'qty'))} L</dd>
      <dt>${esc(t('expenses'))}</dt><dd>${money(exp)}</dd>
      <dt class="tot">${esc(t('profit'))}</dt><dd class="tot${profit < 0 ? ' neg' : ''}">${money(profit)}</dd></dl></div>
    <div class="card"><div class="card-h"><h2>${esc(t('daily'))}</h2></div>${chart(ui.repFrom, ui.repTo > today() ? today() : ui.repTo)}</div>
    ${top.length ? `<div class="card"><div class="card-h"><h2>${esc(t('topFarmers'))}</h2></div><ul class="rank">${top.map(([id, q]) => `
      <li><span>${esc(farmerLabel(farmerById(id)))}</span><b class="num">${qtyf(q)} L</b><i style="width:${(q / topMax * 100).toFixed(1)}%"></i></li>`).join('')}</ul></div>` : ''}
    <div class="card"><div class="actions top0">${exportBtn('milk', 'exportMilk')}${exportBtn('bal', 'exportBal')}${exportBtn('exp', 'exportExp')}${exportBtn('sales', 'exportSales')}</div></div>`;
};

SUBS.bonus = () => {
  if (!ui.bonFrom) { ui.bonFrom = `${new Date().getFullYear()}-01-01`; ui.bonTo = today(); }
  return `<div class="card"><div class="row2"><label>${esc(t('from'))}<input type="date" id="nFrom" value="${ui.bonFrom}"></label>
      <label>${esc(t('to'))}<input type="date" id="nTo" value="${ui.bonTo}"></label></div>
    <label class="field">${esc(t('bonusPerL'))}<input id="nRate" class="big" type="number" inputmode="decimal" step="0.01" min="0" placeholder="0.00" value="${esc(ui.bonRate)}"></label>
    <p class="note">${esc(t('bonusNote'))}</p></div><div id="nList">${bonusListHtml()}</div>`;
};
function bonusRows() {
  const rate = num(ui.bonRate);
  return [...db.farmers].sort(codeSort).map(f => { const l = sum(milkOf(f.id).filter(m => m.date >= ui.bonFrom && m.date <= ui.bonTo), 'qty'); return { f, l, amt: r2(l * rate) }; }).filter(x => x.l > 0);
}
function bonusListHtml() {
  const rows = bonusRows();
  if (!rows.length) return `<div class="card">${empty('hand-coins', t('noBills'))}</div>`;
  return `<div class="card metrics">${metric(t('litres'), qtyf(sum(rows, 'l')) + ' L')}${metric(t('bonus'), money(sum(rows, 'amt')))}</div>
    <div class="card flush"><ul class="list">${rows.map(x => `<li>${avatar(x.f)}<div class="grow"><b>${esc(x.f.name)}</b><small class="num">#${esc(x.f.code)} · ${qtyf(x.l)} L</small></div><div class="amt num">${money(x.amt)}</div></li>`).join('')}</ul></div>
    <button class="btn btn-primary btn-lg" data-act="addBonus"${sum(rows, 'amt') > 0 ? '' : ' disabled'}>${ic('check')}${esc(t('addBonus'))}</button>`;
}
function shiftData() {
  const list = milkOn(ui.date).filter(m => m.session === ui.session).sort((a, b) => codeSort(farmerById(a.farmer) || {}, farmerById(b.farmer) || {}));
  const avg = k => { const r = list.filter(m => num(m[k]) > 0), w = sum(r, 'qty'); return w ? (r.reduce((a, m) => a + num(m[k]) * num(m.qty), 0) / w).toFixed(2) : '–'; };
  return { list, litres: sum(list, 'qty'), amount: sum(list, 'amount'), fat: avg('fat'), snf: avg('snf') };
}

const RATE_MODES = [['grid', 'modeGrid'], ['fixed', 'modeFixed'], ['fat', 'modeFat'], ['fatsnf', 'modeFatSnf'], ['table', 'modeTable']];
SUBS.rates = () => {
  const k = ui.rateType, real = db.settings.rates[k];
  if (!real.upcoming) ui.rateEdit = 'now';
  const rc = rcCur();
  const inp = (id, label, val) => `<label>${esc(t(label))}<input id="${id}" data-rate type="number" inputmode="decimal" step="0.01" min="0" value="${esc(val)}"></label>`;
  let body = '';
  if (rc.mode === 'fixed') body = `<div class="field">${inp('rf', 'fixedRate', rc.fixed)}</div>`;
  else if (rc.mode === 'fat') body = `<div class="field">${inp('ra', 'fatRate', rc.fatRate)}</div>`;
  else if (rc.mode === 'fatsnf') body = `<div class="row2">${inp('ra', 'fatRate', rc.fatRate)}${inp('rs', 'snfRate', rc.snfRate)}</div>`;
  else if (rc.mode === 'table') body = `<label class="field">${esc(t('rateTable'))}<textarea id="rt" data-rate rows="6" spellcheck="false" placeholder="3.5 = 30&#10;4.0 = 34&#10;4.5 = 38">${esc(rc.table)}</textarea></label>`;
  const grid = rc.mode === 'grid';
  const sched = real.upcoming
    ? `<div class="seg" role="group"><button data-act="rateEdit" data-v="now" class="${ui.rateEdit === 'now' ? 'on' : ''}">${esc(t('ratesNow'))}</button><button data-act="rateEdit" data-v="next" class="${ui.rateEdit === 'next' ? 'on' : ''}">${esc(t('ratesFrom'))} ${esc(fday(real.upcoming.from))}</button></div>
       ${ui.rateEdit === 'next' ? `<div class="notice info">${ic('calendar')}<span>${esc(t('ratesNextNote'))} ${esc(fdate(real.upcoming.from))}.</span><button class="btn btn-sm" data-act="rateUnschedule">${esc(t('cancel'))}</button></div>` : ''}`
    : `<div class="toolbar"><button class="btn btn-sm" data-act="rateSchedule">${ic('calendar')}${esc(t('rateSchedule'))}</button></div>`;
  return `<div class="chips">${chipBtn('rateType', 'cow', t('cow'), k === 'cow')}${chipBtn('rateType', 'buffalo', t('buffalo'), k === 'buffalo')}</div>${sched}
    <div class="card"><label class="field${grid ? ' last0' : ''}">${esc(t('rateMode'))}<select id="rMode">
      ${RATE_MODES.map(([v, l]) => `<option value="${v}"${rc.mode === v ? ' selected' : ''}>${esc(t(l))}</option>`).join('')}</select></label>
      ${grid ? '' : `${body}<p class="note num" id="rx"></p><button class="btn btn-primary btn-lg" data-act="saveRates">${ic('check')}${esc(t('save'))}</button>`}</div>
    ${grid ? gridHtml(k, rc) : ''}`;
};
function gridHtml(k, rc) {
  const g = rc.grid;
  if (!g || !Array.isArray(g.cells) || !g.cells.length) {
    return `<div class="card">${empty('sliders-horizontal', t('gridEmpty'), `<button class="btn btn-primary" data-act="gridFill">${ic('pencil')}${esc(t('fillChart'))}</button><button class="btn" data-act="gridPaste">${ic('file-spreadsheet')}${esc(t('pasteExcel'))}</button>`)}</div>`;
  }
  const bf = tenths(rc.gen?.bf ?? -1), bs = tenths(rc.gen?.bs ?? -1), d1 = n => (n / 10).toFixed(1);
  return `<div class="card flush"><div class="card-h"><h2>${esc(t(k))} · <span class="num">${money(g.cells[0][0])}</span></h2>
      <span><button class="btn btn-sm" data-act="gridPaste">${ic('file-spreadsheet')}Excel</button> <button class="btn btn-sm" data-act="gridFill">${ic('pencil')}${esc(t('edit'))}</button></span></div>
    <p class="note pad">${esc(t('gridHint'))}</p>
    <div class="gridwrap" id="gridWrap"><table class="grid num"><thead><tr><th>${esc(t('fat'))}/${esc(t('snf'))}</th>${g.cells[0].map((_, j) => `<th>${d1(g.s0 + j)}</th>`).join('')}</tr></thead>
      <tbody>${g.cells.map((row, i) => `<tr><th>${d1(g.f0 + i)}</th>${row.map((v, j) => `<td data-act="gridCell" data-f="${i}" data-s="${j}"${g.f0 + i === bf && g.s0 + j === bs ? ' class="base"' : ''}>${num(v).toFixed(2)}</td>`).join('')}</tr>`).join('')}</tbody></table></div></div>`;
}

/* ---------- demo data: sample farmers and five weeks of entries, all with ids starting "demo-" ---------- */
const hasDemo = () => db.farmers.some(f => String(f.id).startsWith('demo-'));
function loadDemo() {
  let seed = 20261201; const rnd = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296;
  const between = (a, b, dp = 1) => +(a + rnd() * (b - a)).toFixed(dp);
  const names = ['Ramesh Patil', 'Sunita Jadhav', 'Mahesh Shinde', 'Anil Pawar', 'Kavita More', 'Dattatray Kulkarni', 'Vijay Bhosale', 'Sanjay Gaikwad',
    'Lata Deshmukh', 'Prakash Kale', 'Bharat Chavan', 'Meena Salunkhe', 'Ganesh Thorat', 'Shobha Nikam', 'Tukaram Wagh'];
  const villages = ['Shirur', 'Pabal', 'Kendur', 'Nhavare'];
  const s = db.settings, td = today();
  if (!s.dairyName) s.dairyName = 'Demo Dairy';
  for (const k of ['cow', 'buffalo']) {   // only fill the rate chart if the dairy has not set its own
    if (calcRate(k, k === 'cow' ? 4 : 6.5, 8.5) > 0) continue;
    const g = { ...GRID_DEF[k], rate: k === 'cow' ? 33 : 48 };
    s.rates[k] = { ...s.rates[k], mode: 'grid', gen: g, grid: buildGrid(g) };
  }
  const used = new Set(db.farmers.map(f => String(f.code))); let code = 100;
  const farmers = names.map((name, i) => {
    while (used.has(String(++code))) { /* next free ID */ }
    return { id: 'demo-f' + i, code: String(code), name, phone: '', village: villages[i % 4], type: i % 4 === 3 ? 'buffalo' : 'cow', status: i === 14 ? 'inactive' : 'active', joined: addDays(td, -200 + i * 9), note: 'Demo', base: between(4, 11) };
  });
  const milk = [];
  for (let d = 34; d >= 0; d--) {
    const date = addDays(td, -d);
    farmers.forEach((f, i) => {
      if (f.status === 'inactive' && d < 12) return;
      for (const session of ['M', 'E']) {
        if (d === 0 && (session === 'E' || i % 5 > 2)) continue;          // today: evening not started, some farmers still to come
        if (rnd() < (session === 'M' ? 0.06 : 0.16)) continue;
        const buf = f.type === 'buffalo', qty = Math.max(1, between(f.base * (session === 'M' ? 1 : 0.8) - 1, f.base * (session === 'M' ? 1 : 0.8) + 1));
        const fat = buf ? between(5.8, 7.2) : between(3.6, 4.6), snf = buf ? between(8.8, 9.4) : between(8.2, 8.8);
        const rate = calcRate(f.type, fat, snf) || (buf ? 48 : 33);
        milk.push({ id: `demo-m${d}${session}${i}`, date, session, farmer: f.id, qty, fat: String(fat), snf: String(snf), rate, amount: r2(qty * rate) });
      }
    });
  }
  for (const f of farmers) delete f.base;
  db.farmers.push(...farmers); db.milk.push(...milk);
  const tx = (i, back, type, amount, note) => db.txns.push({ id: `demo-t${db.txns.length}`, date: addDays(td, -back), farmer: 'demo-f' + i, type, amount, note });
  tx(0, 16, 'advance', 2000, 'Cash'); tx(3, 9, 'advance', 1500, 'Cash'); tx(7, 21, 'advance', 3000, 'Medical');
  tx(1, 12, 'feed', 1250, 'Cattle feed · 1 × ₹1,250.00'); tx(5, 5, 'feed', 2500, 'Cattle feed · 2 × ₹1,250.00'); tx(9, 3, 'feed', 450, 'Mineral mix · 1 × ₹450.00');
  tx(7, 8, 'advcut', 1000, ''); tx(2, 1, 'bonus', 300, 'Festival'); tx(6, 1, 'bonus', 300, 'Festival');
  // Pay off the two bill cycles before the previous one, oldest first, for most farmers. The previous and current cycles stay due.
  const prev = cyclePeriod(toDate(addDays(cyclePeriod()[0], -1))), older = cyclePeriod(toDate(addDays(prev[0], -1))), oldest = cyclePeriod(toDate(addDays(older[0], -1)));
  [oldest, older].forEach((p, c) => farmers.forEach((f, i) => {
    if (i % 6 === 5) return;
    const b = billFor(f, p[0], p[1]);
    if (b.net > 0) db.txns.push({ id: `demo-p${c}-${i}`, date: addDays(p[1], 1), farmer: f.id, type: 'payment', amount: b.net, note: '' });
  }));
  [['transport', 3200, 'Tempo hire', 4], ['electricity', 1850, 'Chiller bill', 11], ['labour', 6000, 'Helper salary', 2], ['equipment', 2400, 'Cans', 19], ['other', 380, 'Stationery', 7], ['transport', 3100, 'Tempo hire', 18]]
    .forEach(([category, amount, note, back], i) => db.expenses.push({ id: 'demo-e' + i, date: addDays(td, -back), category, amount, note }));
  for (let d = 34; d >= 1; d--) {
    const date = addDays(td, -d), qty = r2(sum(milk.filter(m => m.date === date), 'qty') * 0.97), rate = 44;
    db.sales.push({ id: 'demo-s' + d, date, buyer: 'Shivneri Milk Plant', qty, rate, amount: r2(qty * rate), note: '' });
  }
}
function removeDemo() {
  const keep = x => !String(x.id).startsWith('demo-');
  const demoF = new Set(db.farmers.filter(f => !keep(f)).map(f => f.id));   // what was entered for demo farmers goes with them
  for (const k of ['milk', 'txns', 'loans']) db[k] = db[k].filter(x => !demoF.has(x.farmer));
  for (const k of ['farmers', 'milk', 'txns', 'expenses', 'sales']) db[k] = db[k].filter(keep);
  if (db.settings.dairyName === 'Demo Dairy') db.settings.dairyName = '';
}
const demoCard = () => `<div class="card">${hic('users', t('demoTitle'))}<p class="note">${esc(t('demoNote'))}</p>
    ${hasDemo() ? `<button class="btn btn-danger" data-act="demoRemove">${ic('trash-2')}${esc(t('demoRemove'))}</button>` : `<button class="btn" data-act="demoLoad">${ic('users')}${esc(t('demoLoad'))}</button>`}</div>`;

const H_ACT = { delete: ['deleted', 'trash-2', ' bad'], edit: ['edited', 'pencil', ' warn'], add: ['addedH', 'plus', ''], settings: ['settingsChanged', 'settings', ' warn'], restore: ['putBack', 'refresh-cw', ''], bulk: ['otherH', 'info', ''] };
const histMatch = x => {
  const f = ui.hf || 'all', q = String(ui.hq || '').trim().toLowerCase();
  return (f === 'all' || (f === 'other' ? !['delete', 'edit', 'add'].includes(x.act) : x.act === f)) && (!ui.hStaff || x.who === 'staff')
    && (!q || `${x.text} ${x.dev || ''} ${t('k_' + x.kind)}`.toLowerCase().includes(q));
};
const canUndo = x => !isStaff() && !!((x.act === 'delete' || x.act === 'edit') && x.before && x.coll && db[x.coll]
  || x.act === 'settings' && x.before && Object.keys(x.before).length || x.act === 'add' && x.coll && db[x.coll] && (x.ref || (x.refs || []).length));
function histListHtml() {
  const rows = db.log.filter(histMatch).sort((p, q) => q.t - p.t), tf = new Intl.DateTimeFormat(locale(), { hour: 'numeric', minute: '2-digit' });
  if (!rows.length) return `<div class="card flush">${empty('history', t('noEntries'))}</div>`;
  let day = '', html = '';
  for (const x of rows.slice(0, ui.lim)) {
    const d = new Date(x.t), dk = ymd(d), [lb, icn, cls] = H_ACT[x.act] || H_ACT.bulk;
    if (dk !== day) { html += `${day ? '</ul></div>' : ''}<div class="sec-h"><h3>${esc(fdate(dk))}</h3></div><div class="card flush"><ul class="list hist">`; day = dk; }
    const undo = canUndo(x) ? `<button class="btn btn-sm" data-act="histUndo" data-id="${esc(x.id)}">${ic(x.act === 'delete' ? 'refresh-cw' : x.act === 'add' ? 'trash-2' : 'arrow-left')}${esc(t(x.act === 'delete' ? 'putBack' : x.act === 'add' ? 'removeIt' : 'undoChange'))}</button>` : '';
    html += `<li><span class="stat-ic${cls}">${ic(icn)}</span>
      <div class="grow"><b>${esc(t(lb))}${x.act === 'settings' || !x.kind ? '' : ' · ' + esc(t('k_' + x.kind))}</b><small class="wrap">${esc(x.text)}</small>
        <small>${esc(tf.format(d))} · ${esc(t(x.who === 'staff' ? 'staff' : 'owner'))}${x.dev ? ' · ' + esc(x.dev) : ''}</small>${undo ? `<div class="hundo">${undo}</div>` : ''}</div></li>`;
  }
  return html + '</ul></div>' + moreBtn(rows.length);
}
/* ---------- plan: free trial and activation codes ---------- */
const inPlayApp = () => !!window.MilkNative;   // Play Store rules: the Android app never talks about paying outside Google Play
/** Settings card: plan status and the way to Plan & activation. */
function planCard() {
  const p = Sync.plan();
  const line = p.pending ? t('checking') : !p.active ? t('planEnded') : `${t(p.inTrial ? 'planTrial' : 'planActive')} · ${p.daysLeft} ${t('daysWord')}`;
  return `<button class="card plan-link${p.active || p.pending ? '' : ' off'}" data-act="page" data-v="plan"><span class="stat-ic">${ic('key')}</span>
    <span class="grow"><b>${esc(t('plan'))}</b><small>${esc(line)}</small></span>${ic('chevron-right')}</button>`;
}
const PLAN_NAG = 'milk.planNag';
/** In the last 7 days of the trial or plan (or once it has ended): a pop-up on the home screen, at most once a day. */
function planNag() {
  if (!$('#lock').hidden) return;
  const p = Sync.plan();
  if (p.pending || isStaff() || ui.start || ui.tab !== 'home' || (p.active && p.daysLeft > 7)) return;
  if ($('#dlg').open || $('#ask').open || document.querySelector('#pubDlg[open]')) return;
  const today = new Date().toDateString();
  if (localStorage.getItem(PLAN_NAG) === today) return;
  localStorage.setItem(PLAN_NAG, today);
  const title = !p.active ? t('planEnded') : `${t(p.inTrial ? 'trialEndsIn' : 'planEndsIn')} ${p.daysLeft} ${t('daysWord')}`;
  ask({ title, text: t(p.active ? 'planRemind' : 'viewOnlyNote'), ok: t('enterCode') }).then(go => { if (go) ACT.page({ v: 'plan' }); });
}
function planBanner() {
  const p = Sync.plan();
  if (p.pending || isStaff()) return '';
  if (!p.active) return `<div class="notice plan-end">${ic('lock')}<span>${esc(t('viewOnlyNote'))}</span><button class="btn btn-sm" data-act="page" data-v="plan">${esc(t('enterCode'))}</button></div>`;
  if (p.daysLeft <= 7 && ui.tab === 'home') return `<div class="notice">${ic('clock')}<span>${esc(t(p.inTrial ? 'trialEndsIn' : 'planEndsIn'))} ${p.daysLeft} ${esc(t('daysWord'))}</span><button class="btn btn-sm" data-act="page" data-v="plan">${esc(t('enterCode'))}</button></div>`;
  return '';
}
SUBS.plan = () => {
  const p = Sync.plan(), df = new Intl.DateTimeFormat(locale(), { day: 'numeric', month: 'short', year: 'numeric' });
  const head = p.pending ? [t('checking'), '', 'clock'] : !p.active ? [t('planEnded'), t('viewOnlyNote'), 'lock']
    : p.inTrial ? [t('planTrial'), `${p.daysLeft} ${t('trialDaysLeft')} · ${t('till')} ${df.format(new Date(p.end))}`, 'clock']
    : [t('planActive'), `${t('activeTill')} ${df.format(new Date(p.end))} · ${p.daysLeft} ${t('daysWord')}`, 'circle-check'];
  const codes = Object.keys(p.codes || {});
  return `<div class="card plan-card${p.active ? '' : ' off'}"><div class="plan-top"><span class="stat-ic">${ic(head[2])}</span><div class="grow"><b>${esc(head[0])}</b><small>${esc(head[1])}</small></div></div>
      ${!inPlayApp() ? `<p class="note">${esc(t('planPrice'))}</p>` : ''}</div>
    <div class="card">${hic('key', t('enterCode'))}
      ${Sync.signedIn() ? `<p class="note">${esc(t('codeNote'))}</p>
        <div class="code-row"><input id="planCode" autocomplete="off" autocapitalize="characters" spellcheck="false" maxlength="30" placeholder="MD00-XXXX-XXXX" aria-label="${esc(t('enterCode'))}"><button class="btn btn-primary" data-act="planActivate">${esc(t('activate'))}</button></div>`
      : `<p class="note">${esc(t('codeSignIn'))}</p><button class="btn btn-primary" data-act="page" data-v="sync">${ic('cloud')}${esc(t('signIn'))}</button>`}
      ${codes.length ? `<p class="note">${esc(t('codesUsed'))}: <span class="num">${codes.map(c => esc(c.replace(/^(.{4})(.{4})(.*)$/, '$1-$2-$3'))).join(', ')}</span></p>` : ''}</div>`;
};
SUBS.history = () => {
  const chip = (k, l) => `<button class="chip${(ui.hf || 'all') === k ? ' on' : ''}" data-act="hFilter" data-v="${k}">${esc(t(l))}</button>`;
  const n = db.log.filter(x => x.act === 'delete' && Date.now() - x.t < 7 * 864e5).length;
  return `<p class="note">${esc(t('historyNote2'))}</p>
    ${n ? `<div class="notice">${ic('triangle-alert')}<span>${n} ${esc(t('deletedWeek'))}</span></div>` : ''}
    <div class="toolbar"><div class="search">${ic('search')}<input id="hSearch" type="search" placeholder="${esc(t('searchHistory'))}" value="${esc(ui.hq || '')}" aria-label="${esc(t('searchHistory'))}"></div></div>
    <div class="chips">${chip('all', 'histAll')}${chip('delete', 'deleted')}${chip('edit', 'edited')}${chip('add', 'addedH')}${chip('other', 'otherH')}
      <button class="chip${ui.hStaff ? ' on' : ''}" data-act="hStaff">${ic('users')}${esc(t('staffOnly'))}</button></div>
    <div id="hList">${histListHtml()}</div>
    <div class="card">${hic('phone', t('deviceName'))}<p class="note">${esc(t('deviceNameNote'))}</p><input id="devName" maxlength="30" value="${esc(device().name)}"></div>`;
};
function lockCard() {
  const c = lockCfg();
  return `<div class="card">${hic('lock', t('appLock'), c.owner ? `<span class="pill ok">${esc(t('st_active'))}</span>` : '')}<p class="note">${esc(t('lockNote'))}</p>
    <div class="row2"><label>${esc(t('ownerPin'))}<input id="lkOwner" type="password" inputmode="numeric" autocomplete="new-password" maxlength="8" placeholder="${c.owner ? '••••' : ''}"></label>
      <label>${esc(t('staffPin'))}<input id="lkStaff" type="password" inputmode="numeric" autocomplete="new-password" maxlength="8" placeholder="${c.staff ? '••••' : ''}"></label></div>
    <div class="actions top0"><button class="btn btn-primary" data-act="lockSave">${ic('lock')}${esc(t('savePins'))}</button>
      ${c.owner ? `<button class="btn" data-act="lockNow">${esc(t('lockNow'))}</button><button class="btn btn-danger" data-act="lockOff">${esc(t('removeLock'))}</button>` : ''}</div></div>`;
}

SUBS.backup = () => `<div class="card">${hic('database-backup', t('backup'))}
    <p class="note">${esc(t('dataNote'))}</p>
    <p class="note">${esc(t('lastBackup'))}: <b class="ink">${db.settings.lastBackup ? esc(fdate(isNaN(new Date(db.settings.lastBackup)) ? '' : ymd(new Date(db.settings.lastBackup))) || t('never')) : esc(t('never'))}</b></p>
    <div class="actions"><button class="btn btn-primary" data-act="backup">${ic('download')}${esc(t('downloadBackup'))}</button><button class="btn" data-act="restore">${ic('upload')}${esc(t('restoreBackup'))}</button></div></div>
  <div class="card">${hic('history', t('savedCopies'))}<p class="note">${esc(t('savedCopiesNote'))}</p>
    <button class="btn" data-act="copies">${ic('calendar-dots')}${esc(t('showCopies'))}</button></div>${demoCard()}`;

SUBS.settings = () => { const s = db.settings; return `${isStaff() ? '' : planCard()}<div class="card">${hic('storefront', t('dairyDetails'))}
    <div class="lab"><span>${esc(t('dairyLogo'))}</span><div class="photo-row"><span class="logo big pic">${brandMark()}</span>
      <button type="button" class="btn btn-sm" data-act="logoPick">${ic('upload')}${esc(t(hasLogo() ? 'changeLogo' : 'addLogo'))}</button>
      ${hasLogo() ? `<button type="button" class="btn btn-sm btn-danger" data-act="logoClear" aria-label="${esc(t('removePhoto'))}">${ic('trash-2')}</button>` : ''}</div></div>
    <label class="field">${esc(t('dairyName'))}<input id="sName" value="${esc(s.dairyName)}" maxlength="60" autocomplete="organization"></label>
    <label class="field">${esc(t('receiptLine'))}<input id="sLine" value="${esc(s.receiptLine || '')}" maxlength="70" autocomplete="off"></label>
    <p class="note">${esc(t('logoNote'))}</p></div>
    <div class="card">${hic('sliders-horizontal', t('preferences'))}
    <div class="row2">
      <label>${esc(t('language'))}<select id="sLang">${Object.keys(I18N).map(k => `<option value="${k}"${s.lang === k ? ' selected' : ''}>${esc(I18N[k]._name)}</option>`).join('')}</select></label>
      <label>${esc(t('billCycle'))}<select id="sCycle">${[[10, 'days10'], [15, 'days15'], [30, 'monthly']].map(([v, l]) => `<option value="${v}"${+s.billDays === v ? ' selected' : ''}>${esc(t(l))}</option>`).join('')}</select></label>
    </div>
    <label class="field">${esc(t('slipVia'))}<select id="sVia"><option value="wa"${s.slipVia !== 'sms' ? ' selected' : ''}>WhatsApp</option><option value="sms"${s.slipVia === 'sms' ? ' selected' : ''}>SMS</option></select></label>
    <label class="field">${esc(t('qualityBy'))}<select id="sQual"><option value="snf"${s.quality !== 'clr' ? ' selected' : ''}>${esc(t('snf'))}</option><option value="clr"${s.quality === 'clr' ? ' selected' : ''}>${esc(t('clrFull'))}</option></select></label>
    <label class="field">${esc(t('theme'))}<select id="sTheme">${[['auto', 'themeAuto'], ['light', 'themeLight'], ['dark', 'themeDark']].map(([v, l]) => `<option value="${v}"${s.theme === v ? ' selected' : ''}>${esc(t(l))}</option>`).join('')}</select></label>
    <button class="btn btn-primary btn-lg" data-act="saveSettings">${ic('check')}${esc(t('save'))}</button></div>
    <div class="card">${hic('phone', t('haptics'))}<label class="switchrow"><span><b>${esc(t('hapticsLabel'))}</b><small>${esc(t('hapticsNote'))}</small></span>
      <input type="checkbox" id="sHaptic" class="switch" role="switch"${hapticsOn() ? ' checked' : ''}></label></div>
    ${btCard()}${lockCard()}<div class="card">${hic('database-backup', t('dataStorage'))}<p class="note">${esc(t('storageUsed'))}: <b class="ink num">${(Store.size() / 1048576).toFixed(2)} MB</b></p><button class="btn btn-danger" data-act="deleteAll">${ic('trash-2')}${esc(t('deleteAll'))}</button></div>
    <div class="card">${hic('lock', t('privacyAcct'))}<div class="actions"><a class="btn" href="privacy.html">${ic('info')}${esc(t('privacy'))}</a>
      ${Sync.signedIn() ? `<button class="btn btn-danger" data-act="deleteAccount">${ic('trash-2')}${esc(t('deleteAccount'))}</button>` : ''}</div></div>`; };

/* ---------- entry form ---------- */
function entryVals() {
  const fat = $('#eFat')?.value || '', third = $('#eSnf')?.value || '';
  const clr = clrMode() ? third : '', snf = clrMode() ? snfFromClr(third, fat) : third;
  return { farmer: $('#eFarmer')?.value || '', qty: num($('#eQty')?.value), fat, snf, clr, rate: num($('#eRate')?.value) };
}
function setFarmer(id, focus = true) {
  if (!$('#eFarmer')) return;
  const f = farmerById(id);
  $('#eFarmer').value = f ? f.id : '';
  const n = $('#eFarmerName'); n.textContent = f ? f.name : t('selectFarmer'); n.classList.toggle('ph', !f);
  const last = f && milkOf(f.id).filter(m => m.id !== ui.editMilk).sort(byDate).pop();
  const el = $('#eLast'); el.hidden = !last;
  if (last) el.textContent = `${t('last')}: ${qtyf(last.qty)} L${last.fat ? ' · ' + t('fat') + ' ' + last.fat : ''}${last.snf ? ' · ' + t('snf') + ' ' + last.snf : ''} · ${money(last.rate)}`;
  updateEntry();
  if (f && focus) $('#eQty').focus();
}
function pickListHtml(q) {
  const list = filterFarmers(q);
  return list.length ? `<ul class="list">${list.map(f => `<li class="tap" data-act="pick" data-id="${f.id}">${avatar(f)}
    <div class="grow"><b>${esc(f.name)}</b><small><span class="num">#${esc(f.code)}</span>${f.village ? ' · ' + esc(f.village) : ''}</small></div></li>`).join('')}</ul>` : empty('search', t('noMatch'));
}
function applyTheme() {
  const th = db.settings.theme || 'auto';
  document.documentElement.dataset.theme = th;
  const dark = th === 'dark' || (th === 'auto' && matchMedia('(prefers-color-scheme: dark)').matches);
  $('meta[name=theme-color]').content = dark ? '#0f1714' : '#f7f3ea';
  return dark;
}
function updateEntry(autoRate = true) {
  if (!$('#eFarmer')) return;
  const v = entryVals(), f = farmerById(v.farmer);
  if (autoRate && !ui.rateTouched && f) {
    const r = calcRate(f.type || 'cow', v.fat, v.snf, ui.date);
    $('#eRate').value = r ? r.toFixed(2) : '';
    v.rate = r;
  }
  $('#eAmt').textContent = money(amt2(v.qty, v.rate));
  $('#eWarn').hidden = !(f && milkOf(f.id).some(m => m.date === ui.date && m.session === ui.session && m.id !== ui.editMilk));
  const fq = num(v.fat), sq = num(v.snf);
  const ce = $('#eClr'); if (ce) { ce.hidden = !(clrMode() && v.snf); ce.textContent = `${t('snf')} ${v.snf}`; }
  $('#eWarn2').hidden = !((fq && (fq < 2 || fq > 12)) || (sq && (sq < 6 || sq > 11)));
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
    `${t('litres')}: ${qtyf(b.litres)}`, `${t('milkAmt')}: ${money(b.milkAmt)}`, `${t('opening')}: ${money(b.opening)}`, b.bonus ? `${t('bonus')}: ${money(b.bonus)}` : '',
    b.ded ? `${t('s_deduction')}: ${money(b.ded)}` : '', b.cut ? `${t('s_advcut')}: ${money(b.cut)}` : '', b.fcut ? `${t('s_feedcut')}: ${money(b.fcut)}` : '',
    `${t('paid')}: ${money(b.paid)}`, `*${t('netPayable')}: ${money(b.net)}*`, b.advLeft > 0 ? `${t('advLeft')}: ${money(b.advLeft)}` : '', b.feedLeft > 0 ? `${t('feedLeft')}: ${money(b.feedLeft)}` : ''].filter(Boolean).join('\n');
}
/** Farmer bill in muster layout: one row per date, morning and evening side by side. */
function billHtml(b, from, to, part) {
  const days = {};
  for (const m of b.pm) { const d = (days[m.date] = days[m.date] || {}); (d[m.session] = d[m.session] || []).push(m); }
  const span = Math.round((toDate(to) - toDate(from)) / 864e5) + 1;
  const dates = span > 0 && span <= 31 ? Array.from({ length: span }, (_, i) => addDays(from, i)) : Object.keys(days).sort();
  const wavg = (list, k) => { const r = list.filter(m => num(m[k]) > 0), w = sum(r, 'qty'); return w ? r.reduce((a, m) => a + num(m[k]) * num(m.qty), 0) / w : 0; };
  const f1 = v => v ? v.toFixed(1) : '', f2 = v => v ? r2(v).toFixed(2) : '';
  const cells = list => {
    if (!list || !list.length) return '<td></td><td></td><td></td><td></td><td class="e"></td>';
    const q = sum(list, 'qty'), a = sum(list, 'amount');
    return `<td>${qtyf(q)}</td><td>${f1(wavg(list, 'fat'))}</td><td>${f1(wavg(list, 'snf'))}</td><td>${f2(q ? a / q : 0)}</td><td class="e">${f2(a)}</td>`;
  };
  const head = `<th>${esc(t('litres'))}</th><th>${esc(t('fat'))}</th><th>${esc(t('snf'))}</th><th>${esc(t('rate'))}</th><th class="e">${esc(t('amount'))}</th>`;
  const f = b.f;
  const muster = `<div class="tablewrap"><table class="muster">
      <thead><tr><th rowspan="2" class="d">${esc(t('date'))}</th><th colspan="5" class="mh">${esc(t('morning'))}</th><th colspan="5" class="eh">${esc(t('evening'))}</th></tr><tr>${head}${head}</tr></thead>
      <tbody>${dates.map(d => `<tr><td class="d">${esc(fday(d))}</td>${cells(days[d]?.M)}${cells(days[d]?.E)}</tr>`).join('')}</tbody>
      <tfoot><tr><td class="d">${esc(t('total'))}</td>${cells(b.pm.filter(m => m.session === 'M'))}${cells(b.pm.filter(m => m.session === 'E'))}</tr></tfoot></table></div>`;
  if (part === 'muster') return muster;
  return `<div class="billdoc bill">
    <div class="bill-head"><div class="bill-brand">${hasLogo() ? `<img src="${esc(db.settings.logo)}" alt="">` : ''}<div><h3>${esc(db.settings.dairyName || t('app'))}</h3><span>${esc(db.settings.receiptLine || t('milkBill'))}</span></div></div>
      <div class="r"><b>${esc(fday(from))} – ${esc(fdate(to))}</b><span>${esc(t('billDate'))}: ${esc(fdate(today()))}</span></div></div>
    <div class="bill-party"><span class="lbl">${esc(t('farmer'))}</span><b>${esc(f.code)} · ${esc(f.name)}</b>
      <span>${esc([f.village, f.phone, t(f.type || 'cow')].filter(Boolean).join(' · '))}</span></div>
    <div class="bill-sum"><div><span>${esc(t('totalLitres'))}</span><b>${qtyf(b.litres)} L</b></div><div><span>${esc(t('milkAmt'))}</span><b>${money(b.milkAmt)}</b></div>
      <div><span>${esc(t('paid'))}</span><b>${money(b.paid)}</b></div><div class="main"><span>${esc(t(b.net < 0 ? 'farmerOwes' : 'netPayable'))}</span><b>${money(Math.abs(b.net))}</b></div></div>
    ${muster}
    <div class="bill-foot">
      <div>${b.pt.some(x => !GIVEN.has(x.type)) ? `<table class="ded"><thead><tr><th>${esc(t('date'))}</th><th>${esc(t('note'))}</th><th class="r">${esc(t('amount'))}</th></tr></thead>
        <tbody>${b.pt.filter(x => !GIVEN.has(x.type)).map(x => `<tr><td class="nw">${esc(fday(x.date))}</td><td>${esc([t('s_' + x.type), x.note].filter(Boolean).join(' · '))}</td><td class="r">${x.type === 'bonus' ? '+' : '−'}${r2(x.amount).toFixed(2)}</td></tr>`).join('')}</tbody></table>` : ''}</div>
      <dl class="kv"><dt>${esc(t('totalLitres'))}</dt><dd>${qtyf(b.litres)} L</dd>
        <dt>${esc(t('milkAmt'))}</dt><dd>${money(b.milkAmt)}</dd>
        ${b.bonus ? `<dt>${esc(t('bonus'))}</dt><dd>${money(b.bonus)}</dd>` : ''}
        <dt>${esc(t('opening'))}</dt><dd>${money(b.opening)}</dd>
        ${b.ded ? `<dt>${esc(t('s_deduction'))}</dt><dd>${minus(b.ded)}</dd>` : ''}${b.cut ? `<dt>${esc(t('s_advcut'))}</dt><dd>${minus(b.cut)}</dd>` : ''}
        ${b.fcut ? `<dt>${esc(t('s_feedcut'))}</dt><dd>${minus(b.fcut)}</dd>` : ''}<dt>${esc(t('paid'))}</dt><dd>${minus(b.paid)}</dd>
        <dt class="tot">${esc(t(b.net < 0 ? 'farmerOwes' : 'netPayable'))}</dt><dd class="tot">${money(Math.abs(b.net))}</dd>
        ${b.advLeft > 0 || b.adv ? `<dt>${esc(t('advLeft'))}</dt><dd>${money(b.advLeft)}</dd>` : ''}${b.feedLeft > 0 || b.feed ? `<dt>${esc(t('feedLeft'))}</dt><dd>${money(b.feedLeft)}</dd>` : ''}</dl>
    </div>
    <div class="bill-sign"><span>${esc(t('farmerSign'))}</span><span>${esc(t('dairySign'))}</span></div></div>`;
}

/** On-screen bill: same figures as the printed bill, in the app's card layout. */
function billView(b, from, to, cuts = false) {
  const f = b.f, ms = b.pm, days = new Set(ms.map(m => m.date)).size;
  const wavg = k => { const r = ms.filter(m => num(m[k]) > 0), w = sum(r, 'qty'); return w ? (r.reduce((x, m) => x + num(m[k]) * num(m.qty), 0) / w).toFixed(1) : '–'; };
  const st = b.net > 0 ? `<span class="badge line warn">${esc(t('due'))}</span>` : b.net < 0 ? `<span class="badge neg">${esc(t('farmerOwes'))}</span>` : `<span class="badge">${esc(t('paid'))}</span>`;
  const row = (icon, label, val, cls = '') => `<li><span class="bvi${cls ? ' ' + cls : ''}">${ic(icon)}</span><span class="grow">${esc(label)}</span><b class="num${cls ? ' ' + cls : ''}">${val}</b></li>`;
  const pt = b.pt.filter(x => !GIVEN.has(x.type));
  return `<div class="bv">
    <div class="bv-top">${avatar(f)}<div class="grow"><b>${esc(f.name)}</b><small><span class="num">#${esc(f.code)}</span>${esc([f.village, t(f.type || 'cow')].filter(Boolean).map(x => ' · ' + x).join(''))}</small></div>${st}</div>
    <div class="bv-period">${ic('calendar-dots')}<span>${esc(fday(from))} – ${esc(fdate(to))}</span><small>${esc(t('billDate'))}: ${esc(fdate(today()))}</small></div>
    <div class="sumboxes"><div class="sumbox main${b.net < 0 ? ' neg' : ''}"><b class="num">${money(Math.abs(b.net))}</b><span>${esc(t(b.net < 0 ? 'farmerOwes' : 'netPayable'))}</span></div>
      <div class="sumbox"><b class="num">${rs0(b.paid)}</b><span>${esc(t('paid'))}</span></div></div>
    <div class="ovgrid">${ovTile('droplet', t('totalMilk'), qtyf(b.litres) + ' L', `${days} ${t('daysPoured')}`)}${ovTile('indian-rupee', t('milkAmt'), rs0(b.milkAmt), b.litres ? `${t('avgRate')} ${money(b.milkAmt / b.litres)}` : '')}</div>
    ${secH(t('billBreakup'))}
    <div class="card flush"><ul class="bvlist">
      ${row('droplet', t('milkAmt'), money(b.milkAmt))}
      ${b.bonus ? row('trending-up', t('bonus'), '+' + money(b.bonus), 'pos') : ''}
      ${row('wallet', t('opening'), money(b.opening))}
      ${b.ded ? row('scales', t('s_deduction'), minus(b.ded), 'neg') : ''}
      ${b.cut ? row('hand-coins', t('s_advcut'), minus(b.cut), 'neg') : ''}
      ${b.fcut ? row('leaf', t('s_feedcut'), minus(b.fcut), 'neg') : ''}
      ${row('circle-check', t('paid'), minus(b.paid), 'neg')}
      <li class="tot"><span class="grow">${esc(t(b.net < 0 ? 'farmerOwes' : 'netPayable'))}</span><b class="num">${money(Math.abs(b.net))}</b></li>
      ${b.advLeft > 0 || b.adv ? row('hand-coins', t('advLeft'), money(b.advLeft)) : ''}
      ${b.feedLeft > 0 || b.feed ? row('leaf', t('feedLeft'), money(b.feedLeft)) : ''}</ul></div>
    ${cuts && !isStaff() && (cutRow('adv', b) || cutRow('feed', b)) ? `${secH(t('cutFromBill'))}<div class="card bvcuts"><p class="note">${esc(t('cutFromBillNote'))}</p>${cutRow('adv', b)}${cutRow('feed', b)}</div>` : ''}
    ${pt.length ? `${secH(t('billDeductions'), `<span class="badge">${pt.length}</span>`)}<div class="card flush"><ul class="list">${pt.map(x => `<li><div class="grow"><b>${esc(t('s_' + x.type))}</b><small>${esc(fday(x.date))}${x.note ? ' · ' + esc(x.note) : ''}</small></div><div class="amt num${x.type === 'bonus' ? '' : ' neg'}">${x.type === 'bonus' ? '+' : '−'}${money(x.amount)}</div></li>`).join('')}</ul></div>` : ''}
    ${secH(t('dailyMilk'), `<span class="badge line">${esc(t('fat'))} ${wavg('fat')} · ${esc(t('snf'))} ${wavg('snf')}</span>`)}
    <div class="card flush bvtable">${billHtml(b, from, to, 'muster')}</div></div>`;
}

/* ---------- record forms (farmer, txn, expense, sale) ---------- */
// field: [key, input type, label key, select options, option label prefix]
const FORMS = {
  farmer: { store: 'farmers', title: 'addFarmer', fields: [['photo', 'photo', 'photo'], ['name', 'text', 'name'], ['code', 'text', 'code'], ['joined', 'date', 'joined'], ['phone', 'tel', 'phone'], ['village', 'text', 'village'], ['type', 'select', 'milkType', ['cow', 'buffalo'], ''], ['status', 'select', 'status', ['active', 'inactive'], 'st_'], ['gmail', 'email', 'farmerGmail'], ['upi', 'text', 'upiId'], ['bankName', 'text', 'bankName'], ['bankAcc', 'text', 'bankAcc'], ['ifsc', 'text', 'ifsc'], ['note', 'text', 'note']] },
  txn: { store: 'txns', title: 'addTxn', fields: [['date', 'date', 'date'], ['farmer', 'farmer', 'farmer'], ['type', 'select', 'type', ['advance', 'advcut', 'feed', 'feedcut', 'deduction', 'payment', 'bonus'], ''], ['amount', 'number', 'amount'], ['note', 'text', 'note']] },
  expense: { store: 'expenses', title: 'addExpense', fields: [['date', 'date', 'date'], ['category', 'select', 'category', EXP_CATS, 'cat_'], ['amount', 'number', 'amount'], ['note', 'text', 'note']] },
  product: { store: 'txns', title: 'addProduct', fields: [['date', 'date', 'date'], ['farmer', 'farmer', 'farmer'], ['item', 'text', 'item'], ['qty', 'number', 'qty'], ['rate', 'number', 'rate']] },
  sale: { store: 'sales', title: 'addSale', fields: [['date', 'date', 'date'], ['buyer', 'text', 'buyer'], ['sent', 'number', 'sentQty'], ['qty', 'number', 'acceptedQty'], ['fat', 'number', 'plantFat'], ['snf', 'number', 'plantSnf'], ['rate', 'number', 'rate'], ['note', 'text', 'note']] },
  loan: { store: 'loans', title: 'addLoan', fields: [['date', 'date', 'date'], ['farmer', 'farmer', 'farmer'], ['amount', 'number', 'loanAmt'], ['emi', 'number', 'emi'], ['note', 'text', 'note']] },
  ptx: { store: 'ptx', title: 'addPlantTxn', fields: [['date', 'date', 'date'], ['buyer', 'text', 'buyer'], ['type', 'select', 'type', ['padvance', 'preceipt'], ''], ['amount', 'number', 'amount'], ['note', 'text', 'note']] },
  oadv: { store: 'oadv', title: 'personAdv', fields: [['date', 'date', 'date'], ['person', 'text', 'personName'], ['type', 'select', 'type', ['otake', 'ocut'], ''], ['amount', 'number', 'amount'], ['note', 'text', 'note']] },
  stock: { store: 'stock', title: 'addStock', fields: [['date', 'date', 'date'], ['item', 'text', 'item'], ['qty', 'number', 'qty'], ['rate', 'number', 'buyRate'], ['note', 'text', 'note']] }
};
function nextCode() { return String(db.farmers.reduce((mx, f) => Math.max(mx, Math.floor(num(f.code))), 0) + 1); }
function openForm(kind, rec = {}) {
  const F = FORMS[kind];
  ui.form = { kind, id: rec.id || null };
  const d = { date: today(), ...(kind === 'product' || kind === 'stock' ? { item: t('cattleFeed') } : {}), ...((kind === 'sale' || kind === 'ptx') && !rec.id ? { buyer: [...db.sales, ...db.ptx].sort((a, b) => a.date.localeCompare(b.date)).pop()?.buyer || '' } : {}), ...(kind === 'oadv' && !rec.id ? { type: 'otake', person: [...db.oadv].sort(byDate).pop()?.person || '' } : {}), ...(kind === 'farmer' && !rec.id ? { code: nextCode(), type: 'cow', status: 'active', joined: today() } : {}), ...rec };
  const field = ([k, ty, lab, opts, pre]) => {
    const v = d[k] ?? '';
    if (ty === 'photo') return `<div class="lab"><span>${esc(t(lab))}</span><div class="photo-row"><span id="phPrev">${avatar({ name: d.name, photo: v, type: d.type })}</span>
      <input type="hidden" name="photo" value="${esc(v)}"><button type="button" class="btn btn-sm" data-act="photoPick">${ic('upload')}${esc(t('addPhoto'))}</button>
      <button type="button" class="btn btn-sm btn-danger" data-act="photoClear" aria-label="${esc(t('removePhoto'))}">${ic('trash-2')}</button></div></div>`;
    if (ty === 'select' && kind === 'txn' && k === 'type' && !['advcut', 'feedcut'].includes(v)) opts = opts.filter(o => o !== 'advcut' && o !== 'feedcut');   // cuts are made on the bill
    if (ty === 'select') return `<label>${esc(t(lab))}<select name="${k}">${opts.map(o => `<option value="${o}"${o === v ? ' selected' : ''}>${esc(t(pre + o))}</option>`).join('')}</select></label>`;
    if (ty === 'farmer') return `<label>${esc(t(lab))}<select name="${k}">${farmerOptions(v)}</select></label>`;
    if (ty === 'email') return `<label>${esc(t(lab))}<input name="${k}" type="email" inputmode="email" autocapitalize="none" spellcheck="false" maxlength="120" value="${esc(v)}" placeholder="name@gmail.com"></label>`;
    const extra = ty === 'number' ? ' inputmode="decimal" step="0.01" min="0" placeholder="0.00"' : ty === 'tel' ? ' inputmode="tel" maxlength="15" autocomplete="off"' : ty === 'date' ? ` max="${today()}"` : ' maxlength="80" autocomplete="off"';
    const names = kind === 'oadv' && k === 'person' ? `<datalist id="dlPerson">${people().map(o => `<option value="${esc(o.name)}">`).join('')}</datalist>` : '';
    return `<label>${esc(t(lab))}<input name="${k}" type="${ty}" value="${esc(v)}"${extra}${names ? ' list="dlPerson"' : ''}${k === 'amount' ? ' class="big"' : ''}>${names}</label>`;
  };
  const FULL = new Set(['name', 'note', 'item', 'buyer', 'bankAcc', 'amount']);
  const isFull = ([k, ty]) => ty === 'photo' || ty === 'farmer' || ty === 'email' || FULL.has(k) || (ty === 'select' && kind !== 'farmer');
  const cell = fd => `<div class="fc${isFull(fd) ? ' full' : ''}">${field(fd)}</div>`;
  const EXTRA = kind === 'farmer' ? ['gmail', 'upi', 'bankName', 'bankAcc', 'ifsc', 'note'] : [];
  const main = F.fields.filter(x => !EXTRA.includes(x[0])), extra = F.fields.filter(x => EXTRA.includes(x[0]));
  openDlg(sheetHead(esc(t(rec.id ? 'edit' : F.title))) + `<form id="recForm" novalidate><div class="fgrid">${main.map(cell).join('')}</div>
    ${extra.length ? `<details class="fmore"${extra.some(([k]) => d[k]) ? ' open' : ''}><summary>${ic('chevron-down')}<span>${esc(t('moreDetails'))}</span><small>${esc(t('moreDetailsNote'))}</small></summary><div class="fgrid">${extra.map(cell).join('')}</div></details>` : ''}
    <div class="bvacts fmacts">${rec.id ? `<button type="button" class="btn btn-danger btn-icon" data-act="delRec" aria-label="${esc(t('delete'))}">${ic('trash-2')}</button>` : ''}
      <button type="button" class="btn" data-act="closeDlg">${esc(t('cancel'))}</button><button class="btn btn-primary">${ic('check')}${esc(t('save'))}</button></div></form>`);
}
function submitForm(form) {
  if (!ui.form) return;
  const { kind, id } = ui.form, F = FORMS[kind];
  if (isStaff() && (kind !== 'farmer' || id)) return notify(t('ownerOnly'), 'error');
  let v = Object.fromEntries([...new FormData(form)].map(([k, x]) => [k, String(x).trim()]));
  const fail = (msg, field) => { notify(t(msg), 'error'); form.elements[field]?.focus(); };
  for (const [k, ty] of F.fields) if (ty === 'number') v[k] = r2(num(v[k]));
  if (F.fields.some(f => f[0] === 'date') && !v.date) v.date = today();
  if (kind === 'farmer') {
    if (!v.name) return fail('nameReq', 'name');
    v.gmail = String(v.gmail || '').trim().toLowerCase();
    if (v.gmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.gmail)) return fail('gmailBad', 'gmail');
    if (!v.code) v.code = nextCode();
    if (db.farmers.some(f => f.id !== id && String(f.code) === v.code)) return fail('codeUsed', 'code');
  }
  if ((kind === 'txn' || kind === 'product') && !v.farmer) return fail('farmerReq', 'farmer');
  if (kind === 'product') {
    if (!(v.qty > 0 && v.rate > 0)) return fail('qtyRateReq', v.qty > 0 ? 'rate' : 'qty');
    v = { date: v.date, farmer: v.farmer, type: 'feed', amount: r2(v.qty * v.rate), item: v.item || t('cattleFeed'), qty: v.qty, note: `${v.item || t('cattleFeed')} · ${v.qty} × ${money(v.rate)}` };
  }
  if (kind === 'oadv') { if (!v.person) return fail('personReq', 'person'); const same = people().find(o => personKey(o.name) === personKey(v.person)); if (same) v.person = same.name; }   // one spelling per person
  if ((kind === 'txn' || kind === 'expense' || kind === 'ptx' || kind === 'oadv') && !(v.amount > 0)) return fail('amountReq', 'amount');
  if (kind === 'loan') { if (!v.farmer) return fail('farmerReq', 'farmer'); if (!(v.amount > 0)) return fail('amountReq', 'amount'); if (!(v.emi > 0)) return fail('amountReq', 'emi'); }
  if (kind === 'stock') { if (!v.item) return fail('itemReq', 'item'); if (!(v.qty > 0)) return fail('qtyRateReq', 'qty'); v.amount = r2(v.qty * v.rate); }
  if (kind === 'sale') { if (!(v.qty > 0 && v.rate > 0)) return fail('qtyRateReq', v.qty > 0 ? 'rate' : 'qty'); v.amount = r2(v.qty * v.rate); }
  const store = db[F.store];
  const lk = kind === 'product' ? 'txn' : kind;
  if (id) {
    const cur = store.find(x => x.id === id);
    if (!cur) { closeDlg(); return notify(t('recGone'), 'error'); }   // deleted on another phone while this form was open
    const was = recLine(lk, cur), before = slim(cur);
    Object.assign(cur, v);
    const d = diffText(kind, before, slim(cur));
    if (d) logChange('edit', lk, lk === 'farmer' ? `${cur.code} · ${cur.name} · ${d}` : `${was}  →  ${recLine(lk, cur)}`, { coll: F.store, ref: id, before, after: slim(cur) });
  } else {
    const rec = { id: uid(), ...v }; store.push(rec);
    logChange('add', lk, recLine(lk, rec), { coll: F.store, ref: rec.id, after: slim(rec) });
  }
  closeDlg(); save(); notify(t('saved'));
}

/* ---------- actions ---------- */
const ACT = {
  tab: d => { if (d.v === 'entry' && ui.tab !== 'entry') freshDay(); ui.tab = d.v; ui.sub = ''; ui.farmer = ''; ui.editMilk = null; ui.rateTouched = false; render(); window.scrollTo(0, 0); },
  sub: d => { ui.sub = d.v; render(); window.scrollTo(0, 0); },
  goSub: d => { ui.tab = 'more'; ui.sub = d.v; render(); window.scrollTo(0, 0); },
  page: d => { const p = PAGES.find(x => x[0] === d.v); if (!p) return; ui.tab = 'more'; ui.farmer = ''; ui.editMilk = null; if (p[4]) { ui.sub = 'accounts'; ui.acct = p[4]; } else ui.sub = d.v; render(); window.scrollTo(0, 0); },
  fFilter: d => { ui.fFilter = d.v; render(); },
  bFilter: d => { ui.bFilter = d.v; render(); },
  showMore: () => { const y = window.scrollY; ui.lim += LIM; render(); window.scrollTo(0, y); },
  remind: d => { const f = farmerById(d.id); if (!f?.phone) return;
    whatsapp(f.phone, t('remindMsg').replace('{name}', f.name).replace('{shift}', sessName(new Date().getHours() < 13 ? 'M' : 'E')).replace('{dairy}', db.settings.dairyName || t('app'))); },
  homePend: () => $('#pendCard')?.scrollIntoView({ behavior: 'smooth', block: 'start' }),
  billPreset: d => { [ui.billFrom, ui.billTo] = billPresets()[d.v]; render(); },
  day: d => { const n = addDays(ui.date, +d.v); if (n > today()) return; ui.date = n; ui.autoDay = n === today(); ui.editMilk = null; ui.rateTouched = false; render(); },
  toggleTheme: () => { themeFade(); db.settings.theme = applyTheme() ? 'light' : 'dark'; save(); },
  addBonus: async () => {
    const rows = bonusRows().filter(x => x.amt > 0);
    if (!rows.length || !await ask({ title: t('addBonus'), text: `${t('bonusConfirm')} ${rows.length} · ${money(sum(rows, 'amt'))}`, ok: t('addBonus') })) return;
    const note = `${fday(ui.bonFrom)} – ${fdate(ui.bonTo)} · ${money(num(ui.bonRate))}/L`;
    const ids = [];
    for (const x of rows) { const id = uid(); ids.push(id); db.txns.push({ id, date: today(), farmer: x.f.id, type: 'bonus', amount: x.amt, note }); }
    logChange('add', 'txn', `${t('addBonus')} · ${note} · ${rows.length} ${t('farmers')} · ${money(sum(rows, 'amt'))}`, { coll: 'txns', refs: ids });
    ui.bonRate = ''; save(); notify(t('saved'));
  },
  shiftPrint: () => {
    const d = shiftData();
    printHtml(`<div class="billdoc"><h3>${esc(db.settings.dairyName || t('app'))}</h3>
      <div class="meta"><span>${esc(t('shiftReport'))} · ${esc(sessName(ui.session))} · ${esc(fdate(ui.date))}</span><span>${d.list.length} ${esc(t('entriesCount'))}</span></div>
      <table><thead><tr><th>${esc(t('code'))}</th><th>${esc(t('name'))}</th><th class="r">${esc(t('litres'))}</th><th class="r">${esc(t('fat'))}</th><th class="r">${esc(t('snf'))}</th><th class="r">${esc(t('rate'))}</th><th class="r">${esc(t('amount'))}</th></tr></thead>
      <tbody>${d.list.map(m => { const f = farmerById(m.farmer); return `<tr><td>${esc(f?.code ?? '')}</td><td>${esc(f?.name ?? '')}</td><td class="r">${qtyf(m.qty)}</td><td class="r">${esc(m.fat || '–')}</td><td class="r">${esc(m.snf || '–')}</td><td class="r">${r2(m.rate).toFixed(2)}</td><td class="r">${r2(m.amount).toFixed(2)}</td></tr>`; }).join('')}
      <tr class="sum"><td>${esc(t('total'))}</td><td></td><td class="r">${qtyf(d.litres)}</td><td class="r">${d.fat}</td><td class="r">${d.snf}</td><td></td><td class="r">${r2(d.amount).toFixed(2)}</td></tr></tbody></table></div>`);
  },
  shiftShare: () => {
    whatsapp('', shiftText());
  },
  payRegister: () => {
    const bills = billsFor(ui.billFrom, ui.billTo), n = v => num(v) ? r2(v).toFixed(2) : '', cols = ['milkAmt', 'bonus', 'ded', 'cut', 'fcut', 'paid'];
    printHtml(`<div class="billdoc"><h3>${esc(db.settings.dairyName || t('app'))}</h3>
      <div class="meta"><span>${esc(t('payRegister'))}</span><span>${esc(fday(ui.billFrom))} – ${esc(fdate(ui.billTo))}</span></div>
      <table><thead><tr><th>${esc(t('code'))}</th><th>${esc(t('name'))}</th><th class="r">${esc(t('litres'))}</th><th class="r">${esc(t('milkAmt'))}</th><th class="r">${esc(t('bonus'))}</th><th class="r">${esc(t('s_deduction'))}</th><th class="r">${esc(t('s_advcut'))}</th><th class="r">${esc(t('s_feedcut'))}</th><th class="r">${esc(t('paid'))}</th><th class="r">${esc(t('netPayable'))}</th><th class="r">${esc(t('advLeft'))}</th><th class="r">${esc(t('feedLeft'))}</th><th class="sign">${esc(t('signature'))}</th></tr></thead>
      <tbody>${bills.map(b => `<tr><td>${esc(b.f.code)}</td><td>${esc(b.f.name)}</td><td class="r">${qtyf(b.litres)}</td>${cols.map(k => `<td class="r">${n(b[k])}</td>`).join('')}<td class="r"><b>${r2(b.net).toFixed(2)}</b></td><td class="r">${n(b.advLeft)}</td><td class="r">${n(b.feedLeft)}</td><td class="sign"></td></tr>`).join('')}
      <tr class="sum"><td>${esc(t('total'))}</td><td></td><td class="r">${qtyf(sum(bills, 'litres'))}</td>${cols.map(k => `<td class="r">${n(sum(bills, k))}</td>`).join('')}<td class="r">${r2(sum(bills, 'net')).toFixed(2)}</td><td class="r">${n(sum(bills, 'advLeft'))}</td><td class="r">${n(sum(bills, 'feedLeft'))}</td><td></td></tr></tbody></table></div>`);
  },
  signIn: () => authEmail('emailIn'),
  signUp: () => authEmail('emailUp'),
  forgot: () => {
    const email = $('#aEmail').value.trim();
    if (!email) { notify(t('authBad'), 'error'); return $('#aEmail').focus(); }
    return authRun(async () => { await Sync.sendReset(email); notify(t('resetSent')); });
  },
  authTab: d => { ui.authTab = d.v; ui.otpFor = ''; render(); },
  authGoogle: () => authRun(() => Sync.google()),
  otpSend: () => {
    const n = $('#aPhone').value.replace(/\D/g, '');
    if (n.length !== 10) { notify(t('phoneBad'), 'error'); return $('#aPhone').focus(); }
    return authRun(async () => { await Sync.phoneSend('+91' + n); ui.otpFor = '+91 ' + n; render(); $('#aOtp')?.focus(); });
  },
  otpVerify: () => {
    const c = $('#aOtp').value.trim();
    if (c.length < 4) { notify(t('otpBad'), 'error'); return $('#aOtp').focus(); }
    return authRun(async () => { await Sync.phoneVerify(c); ui.otpFor = ''; });
  },
  otpBack: () => { ui.otpFor = ''; render(); },
  signOut: async () => {
    if (!await ask({ title: t('signOut'), text: t('signOutConfirm'), ok: t('signOut') })) return;
    Sync.signOut(); Store.set(ROLE_KEY, 'none'); Store.remove(SKIP_KEY); ui.start = 'choose'; render();
  },
  homeShift: () => { ui.tab = 'entry'; ui.autoDay = true; freshDay(); render(); ACT.shiftPrint(); },
  roleDairy: () => { Store.set(ROLE_KEY, 'dairy'); ui.start = Sync.signedIn() || Store.get(SKIP_KEY) ? '' : 'signin'; render(); },
  roleFarmer: () => { Store.set(ROLE_KEY, 'farmer'); location.href = 'farmer.html'; },
  roleBack: () => { Store.set(ROLE_KEY, 'none'); ui.start = 'choose'; render(); },
  noAccount: () => { Store.set(ROLE_KEY, 'dairy'); Store.set(SKIP_KEY, '1'); ui.start = ''; ui.tab = 'home'; render(); },
  startLang: d => { db.settings.lang = d.v; persist(); render(); },
  syncNow: () => Sync.run(true),
  picker: () => {
    openDlg(sheetHead(esc(t('selectFarmer'))) + `<div class="search">${ic('search')}<input id="pSearch" type="search" placeholder="${esc(t('search'))}" aria-label="${esc(t('search'))}"></div><div id="pList" class="picklist">${pickListHtml('')}</div>`);
    if (matchMedia('(pointer:fine)').matches) $('#pSearch').focus();
  },
  pick: d => {
    closeDlg();
    if (ui.tab !== 'entry') { ui.tab = 'entry'; ui.autoDay = true; ui.editMilk = null; freshDay(); render(); window.scrollTo(0, 0); }
    $('#eCode').value = farmerById(d.id)?.code ?? ''; setFarmer(d.id);
  },
  openMilk: d => {
    const m = db.milk.find(x => x.id === d.id); if (!m) return;
    if (isStaff() && m.date !== today()) return notify(t('ownerOnly'), 'error');
    ui.tab = 'entry'; ui.date = m.date; ui.session = m.session; ui.autoDay = false; ACT.editMilk(d);
  },
  session: d => { ui.session = d.v; ui.autoDay = false; ui.editMilk = null; ui.rateTouched = false; render(); },
  acct: d => { ui.acct = d.v; render(); },
  closeDlg,
  addFarmer: () => openForm('farmer'),
  editFarmer: d => openForm('farmer', farmerById(d.id)),
  passbook: d => { ui.tab = 'farmers'; ui.farmer = d.id; ui.fTab = 'milk'; ui.fp = 'thisCycle'; render(); window.scrollTo(0, 0); },
  photoPick: () => $('#photoFile').click(),
  logoPick: () => $('#logoFile').click(),
  logoClear: () => { delete db.settings.logo; save(); },
  photoClear: () => { const h = $('#recForm input[name=photo]'); if (h) { h.value = ''; $('#phPrev').innerHTML = avatar({ name: $('#recForm').elements.name.value }); } },
  portalOn: d => { farmerById(d.id).portal = { token: randHex(16), pin: randPin() }; save(); Sync.run(false); },
  portalPin: d => { farmerById(d.id).portal = { token: randHex(16), pin: randPin() }; save(); Sync.run(false); },   // a new link too, so an old forwarded link stops working
  portalOff: async d => {
    if (!await ask({ title: t('turnOff'), text: t('turnOffText'), ok: t('turnOff'), danger: true })) return;
    delete farmerById(d.id).portal; save(); Sync.run(false);
  },
  portalSend: d => { const f = farmerById(d.id); whatsapp(f.phone, [head(), t('farmerMsg'), portalLink(f), `${t('pin')}: ${f.portal.pin}`].filter(Boolean).join('\n')); },
  portalCopy: async d => { await navigator.clipboard.writeText(portalLink(farmerById(d.id))); notify(t('linkCopied')); },
  farmerBack: () => { ui.farmer = ''; render(); window.scrollTo(0, 0); },
  fTab: d => { ui.fTab = d.v; render(); },
  fp: d => { ui.fp = d.v; render(); },
  viewBillP: d => { ui.billFrom = d.from; ui.billTo = d.to; ACT.viewBill(d); },
  printFarmer: () => { const f = farmerById(ui.farmer), [a, z] = farmerPeriods(f)[ui.fp]; printHtml(billHtml(billFor(f, a, z), a, z)); },
  addRec: d => openForm(d.kind, { ...(d.farmer ? { farmer: d.farmer } : {}), ...(d.type ? { type: d.type } : {}), ...(d.person ? { person: d.person } : {}) }),
  editRec: d => openForm(d.kind, db[FORMS[d.kind].store].find(x => x.id === d.id)),
  delRec: async () => {
    const { kind, id } = ui.form;
    if (kind === 'farmer' && (milkOf(id).length || txnsOf(id).length)) return notify(t('hasRecords'), 'error');
    if (!await confirmDelete()) return;
    const s = FORMS[kind].store, gone = db[s].find(x => x.id === id), lk = kind === 'product' ? 'txn' : kind;
    if (gone) logChange('delete', lk, recLine(lk, gone), { coll: s, ref: id, before: slim(gone) });
    db[s] = db[s].filter(x => x.id !== id);
    closeDlg(); save();
  },
  kp: d => {
    kpMark();
    const el = $('#' + ui.kp), k = d.v; if (!el) return;
    if (k === 'next') { const i = KP_ORDER.indexOf(ui.kp); if (i === KP_ORDER.length - 1) return ACT.saveMilk(); ui.kp = KP_ORDER[i + 1]; return kpMark(); }
    document.activeElement?.blur?.();
    let s = el.value;
    if (k === 'del') s = s.slice(0, -1);
    else if (k === '.') { if (ui.kp === 'eCode' || s.includes('.')) return; s = (s || '0') + '.'; }
    else { if (s.includes('.') && s.split('.')[1].length >= 2) return; if (s.replace('.', '').length >= 7) return; s = s === '0' ? k : s + k; }
    el.value = s; el.dispatchEvent(new Event('input', { bubbles: true }));
  },
  saveMilk: () => {
    const v = entryVals();
    if (!v.farmer) { notify(t('farmerReq'), 'error'); return $('#eCode').focus(); }
    if (!(v.qty > 0) || !(v.rate > 0)) { notify(t('qtyRateReq'), 'error'); return $(v.qty > 0 ? '#eRate' : '#eQty').focus(); }
    const rec = { date: ui.date, session: ui.session, farmer: v.farmer, qty: r2(v.qty), fat: v.fat, snf: v.snf, ...(v.clr ? { clr: v.clr } : {}), rate: r2(v.rate), amount: amt2(v.qty, v.rate) };
    let m = ui.editMilk ? db.milk.find(x => x.id === ui.editMilk) : null;   // gone if another phone deleted it meanwhile: then it is saved as new
    if (m) {
      const was = milkLine(m), before = slim(m); Object.assign(m, rec);
      // every correction is kept in history, also one that only changes SNF or the rate
      if (JSON.stringify(before) !== JSON.stringify(slim(m))) logChange('edit', 'milk', `${was}  →  ${qtyf(m.qty)} L · ${t('fat')} ${m.fat || '–'} · ${t('snf')} ${m.snf || '–'} · ${money(m.rate)}/L · ${money(m.amount)}`, { coll: 'milk', ref: m.id, before, after: slim(m) });
    } else {
      m = { id: uid(), ...rec }; db.milk.push(m);
      if (m.date < addDays(today(), -1)) logChange('add', 'milk', `${t('addedLate')} · ${milkLine(m)}`, { coll: 'milk', ref: m.id, after: slim(m) });   // entry for an older day
    }
    const typing = KP_ORDER.includes(document.activeElement?.id);   // saved with the keyboard's Done key
    ui.editMilk = null; ui.rateTouched = false; ui.lastSlip = m.id; ui.kp = 'eCode';
    if (save() === false) return;   // view-only register: nothing was saved, so no "saved" message and no slip
    if (typing && ui.tab === 'entry') $('#eCode')?.focus();             // keep the keyboard up for the next farmer
    notify(`${farmerById(m.farmer)?.name} · ${qtyf(m.qty)} L · ${money(m.amount)}`, 'ok', t(db.settings.slipVia === 'sms' ? 'smsSlip' : 'sendSlip'), 'waSlip');
    if (btNative() && btGet('btAuto') === '1' && btPrinter()) ACT.btPrint({ quiet: true });
  },
  editMilk: d => {
    const m = db.milk.find(x => x.id === d.id); if (!m) return;
    if (isStaff() && m.date !== today()) return notify(t('ownerOnly'), 'error');
    ui.editMilk = m.id; ui.rateTouched = r2(calcRate(farmerById(m.farmer)?.type || 'cow', m.fat, m.snf, m.date)) !== r2(m.rate); render();
    const f = farmerById(m.farmer);
    $('#eCode').value = f?.code ?? ''; setFarmer(m.farmer, false); $('#eQty').value = m.qty; $('#eFat').value = m.fat; $('#eSnf').value = !clrMode() ? m.snf : m.clr || (num(m.snf) ? ((num(m.snf) - 0.25 * num(m.fat) - 0.44) * 4).toFixed(1) : ''); $('#eRate').value = m.rate;
    updateEntry(false); window.scrollTo(0, 0); $('#eQty').focus();
  },
  cancelEdit: () => { ui.editMilk = null; ui.rateTouched = false; render(); },
  delMilk: async d => {
    if (!await confirmDelete()) return;
    const gone = db.milk.find(x => x.id === d.id); if (gone) logChange('delete', 'milk', milkLine(gone), { coll: 'milk', ref: gone.id, before: slim(gone) });
    db.milk = db.milk.filter(x => x.id !== d.id); ui.editMilk = null; ui.rateTouched = false; save();
  },
  waSlip: () => {
    const m = db.milk.find(x => x.id === ui.lastSlip); if (!m) return;
    const phone = farmerById(m.farmer)?.phone;
    if (db.settings.slipVia === 'sms') location.href = 'sms:' + String(phone || '').replace(/[^\d+]/g, '') + '?body=' + encodeURIComponent(slipText(m).replace(/\*/g, ''));
    else return loadLogo().then(logo => sharePicture(slipCanvas(m, logo), `slip-${safeName(farmerById(m.farmer)?.name)}-${m.date}.png`, phone, slipText(m)));
  },
  viewBill: d => {
    const b = billFor(farmerById(d.id), ui.billFrom, ui.billTo);
    openDlg(sheetHead(esc(t('bill'))) + billView(b, ui.billFrom, ui.billTo, true) + `<div class="bvacts">
      ${b.net > 0 && b.f.upi ? `<a class="btn" href="upi://pay?pa=${encodeURIComponent(b.f.upi)}&amp;pn=${encodeURIComponent(b.f.name)}&amp;am=${b.net.toFixed(2)}&amp;cu=INR">${ic('banknote')}${esc(t('payUpi'))}</a>` : ''}
      <button class="btn" data-act="printBill" data-id="${d.id}">${ic('printer')}${esc(t('print'))}</button>
      ${btNative() ? `<button class="btn" data-act="btBill" data-id="${d.id}">${ic('bluetooth')}${esc(t('btPrintBtn'))}</button>` : ''}
      <button class="btn btn-primary" data-act="waBill" data-id="${d.id}">${ic('whatsapp')}${esc(t('sendBill'))}</button></div>`);
  },
  printBill: d => printHtml(billHtml(billFor(farmerById(d.id), ui.billFrom, ui.billTo), ui.billFrom, ui.billTo)),
  printAll: () => printHtml(billsFor(ui.billFrom, ui.billTo).map(b => billHtml(b, ui.billFrom, ui.billTo)).join('')),
  waBill: d => shareBill(farmerById(d.id), ui.billFrom, ui.billTo),
  waStatement: d => { const [from, to] = cyclePeriod(); return shareBill(farmerById(d.id), from, to); },
  payBill: d => { const b = billFor(farmerById(d.id), ui.billFrom, ui.billTo); openForm('txn', { farmer: d.id, type: 'payment', date: payDate(), note: payNote(), amount: Math.min(b.net, balance(d.id)) > 0 ? Math.min(b.net, balance(d.id)) : '' }); },
  csv: d => {
    const name = id => farmerById(id)?.name ?? '', code = id => farmerById(id)?.code ?? '';
    if (d.v === 'milk') csv([['Date', 'Session', 'Code', 'Farmer', 'Litres', 'Fat', 'SNF', 'Rate', 'Amount'], ...[...db.milk].sort(byDate).map(m => [m.date, m.session === 'M' ? 'Morning' : 'Evening', code(m.farmer), name(m.farmer), m.qty, m.fat, m.snf, m.rate, m.amount])], 'milk-entries.csv');
    if (d.v === 'bal') csv([['Code', 'Name', 'Phone', 'Village', 'Milk type', 'Total litres', 'Milk amount', 'Advance given', 'Advance cut', 'Advance due', 'Feed given', 'Feed cut', 'Feed due', 'Other deductions', 'Bonus', 'Paid', 'Balance payable'], ...[...db.farmers].sort(codeSort).map(f => { const ms = milkOf(f.id), ts = txnsOf(f.id); return [f.code, f.name, f.phone, f.village, f.type, sum(ms, 'qty'), sum(ms, 'amount'), ...['advance', 'advcut'].map(k => sum(ts.filter(x => x.type === k), 'amount')), advLeft(f.id), ...['feed', 'feedcut'].map(k => sum(ts.filter(x => x.type === k), 'amount')), feedLeft(f.id), sum(ts.filter(x => x.type === 'deduction'), 'amount'), sum(ts.filter(x => x.type === 'bonus'), 'amount'), sum(ts.filter(x => x.type === 'payment'), 'amount'), balance(f.id)]; })], 'farmer-balances.csv');
    if (d.v === 'exp') csv([['Date', 'Category', 'Note', 'Amount'], ...db.expenses.map(e => [e.date, e.category, e.note, e.amount])], 'expenses.csv');
    if (d.v === 'sales') csv([['Date', 'Buyer', 'Litres', 'Rate', 'Amount', 'Note'], ...db.sales.map(s => [s.date, s.buyer, s.qty, s.rate, s.amount, s.note])], 'milk-sales.csv');
  },
  reloadApp: () => { ui.tab = 'home'; ui.sub = ''; ui.farmer = ''; location.reload(); },
  backup: () => {
    db.settings.lastBackup = new Date().toISOString();
    persist();
    download(`milk-backup-${today()}.json`, JSON.stringify(db, null, 2), 'application/json');
    render();
  },
  restore: () => $('#restoreFile').click(),
  hFilter: d => { ui.hf = d.v; render(); },
  planActivate: async (d, el) => {
    const v = $('#planCode').value;
    if (!v.trim()) return $('#planCode').focus();
    el.disabled = true;
    try {
      const until = await Sync.redeem(v);
      render(); notify(`${t('codeDone')} ${fdate(ymd(new Date(until)))}`, 'ok');
    } catch (e) {
      console.error(e); el.disabled = false;
      notify(t(e && e.code === 'used' ? 'codeTaken' : e && e.code === 'bad' ? 'codeBad' : e instanceof TypeError || !navigator.onLine ? 'syncOffline' : 'errorGeneric'), 'error');
    }
  },
  deleteAccount: async () => {
    if (!await ask({ title: t('deleteAccount'), text: t('deleteAccountNote'), ok: t('deleteAccount'), danger: true, require: 'DELETE' })) return;
    await keepCopy('deleteAll');
    try { await Sync.deleteAccount(); logChange('settings', 'system', t('deleteAccount')); persist(); render(); notify(t('deleteAccountDone'), 'ok'); }
    catch (e) {
      console.error(e);
      if (e && e.code === 'auth/requires-recent-login') { Sync.signOut(); render(); notify(t('reLogin'), 'error'); }
      else notify(t(e instanceof TypeError || !navigator.onLine ? 'syncOffline' : 'errorGeneric'), 'error');
    }
  },
  hStaff: () => { ui.hStaff = !ui.hStaff; render(); },
  histUndo: async d => {
    const e = db.log.find(x => x.id === d.id); if (!e || !canUndo(e)) return;
    if (e.act === 'settings') {
      if (!await ask({ title: t('undoChange'), text: e.text, ok: t('undoChange') })) return;
      for (const [k, v] of Object.entries(e.before)) {
        const copy = v == null ? v : JSON.parse(JSON.stringify(v));
        if (k === 'rates' && copy) { for (const ty of ['cow', 'buffalo']) if (copy[ty]) db.settings.rates[ty] = copy[ty]; }
        else if (copy == null) delete db.settings[k]; else db.settings[k] = copy;
      }
      db = normalize(db); save(); return notify(t('saved'));
    }
    const coll = e.coll; if (!Array.isArray(db[coll])) return;
    // The lists are read again after each question: a sync can replace them while the question is open.
    if (e.act === 'delete') {
      if (db[coll].some(x => x.id === e.before.id)) return notify(t('alreadyThere'), 'error');
      if (!await ask({ title: t('putBack'), text: e.text, ok: t('putBack') })) return;
      if (db[coll].some(x => x.id === e.before.id)) return notify(t('alreadyThere'), 'error');
      const rec = { ...e.before }; if (rec.photo === '[photo]') delete rec.photo;
      db[coll].push(rec); logChange('restore', e.kind, lineOf(e.kind, rec), { coll, ref: rec.id, after: slim(rec) });
    } else if (e.act === 'edit') {
      const find = () => db[coll].find(x => x.id === e.before.id);
      let cur = find(); if (!cur) return notify(t('recGone'), 'error');
      if (!await ask({ title: t('undoChange'), text: `${lineOf(e.kind, cur)}  →  ${lineOf(e.kind, e.before)}`, ok: t('undoChange') })) return;
      cur = find(); if (!cur) return notify(t('recGone'), 'error');
      const before = slim(cur), photo = cur.photo, aft = e.after || {};
      // Only what that edit changed goes back; a later correction to another field stays.
      for (const k of new Set([...Object.keys(e.before), ...Object.keys(aft)])) {
        if (k === 'id' || JSON.stringify(e.before[k]) === JSON.stringify(aft[k])) continue;
        if (k in e.before) cur[k] = e.before[k]; else delete cur[k];
      }
      if (cur.photo === '[photo]') { if (photo) cur.photo = photo; else delete cur.photo; }
      logChange('restore', e.kind, `${lineOf(e.kind, before)}  →  ${lineOf(e.kind, cur)}`, { coll, ref: cur.id, before, after: slim(cur) });
    } else {
      const ids = new Set(e.refs || [e.ref]), pickGone = () => db[coll].filter(x => ids.has(x.id));
      let gone = pickGone();
      if (!gone.length) return notify(t('recGone'), 'error');
      if (coll === 'farmers' && gone.some(f => milkOf(f.id).length || txnsOf(f.id).length)) return notify(t('hasRecords'), 'error');
      if (!await ask({ title: t('removeIt'), text: `${gone.length} · ${e.text}`, ok: t('removeIt'), danger: true })) return;
      gone = pickGone(); if (!gone.length) return notify(t('recGone'), 'error');
      db[coll] = db[coll].filter(x => !ids.has(x.id));
      // One history line per record removed, so that each can be put back.
      for (const g of gone) logChange('delete', e.kind, `${t('removeIt')}: ${lineOf(e.kind, g)}`, { coll, ref: g.id, before: slim(g) });
    }
    save(); notify(t('saved'));
  },
  copies: async () => {
    const tf = new Intl.DateTimeFormat(locale(), { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' });
    const row = (src, key, when, n, why) => `<li><span class="stat-ic">${ic(src === 'cloud' ? 'cloud' : 'database-backup')}</span><div class="grow"><b>${esc(when)}</b>
      <small class="num">${n ? `${n.f} ${esc(t('farmers'))} · ${n.m} ${esc(t('milkEntries'))}` : ''}${why ? ' · ' + esc(t(why)) : ''}</small></div>
      <button class="btn btn-sm" data-act="copyRestore" data-src="${src}" data-k="${esc(key)}">${ic('refresh-cw')}${esc(t('restoreCopy'))}</button></li>`;
    const local = copyList().sort((p, q) => q.t - p.t).map(c => row('local', c.k, tf.format(new Date(c.t)), c.n, c.why === 'day' ? 'copyDay' : c.why === 'restore' ? 'copyRestoreWhy' : c.why === 'sync' ? 'copySyncWhy' : 'copyDeleteWhy')).join('');
    const draw = cloud => openDlg(sheetHead(esc(t('savedCopies'))) + `<p class="note">${esc(t('restoreMerge'))}</p>
      <div class="sec-h"><h3>${esc(t('copiesCloud'))}</h3></div><div class="card flush"><ul class="list">${cloud}</ul></div>
      <div class="sec-h"><h3>${esc(t('copiesHere'))}</h3></div><div class="card flush">${local ? `<ul class="list">${local}</ul>` : empty('database-backup', t('noCopies'))}</div>`);
    if (!Sync.signedIn()) return draw(`<li><div class="grow"><small>${esc(t('copiesSignIn'))}</small></div></li>`);
    draw(`<li><div class="grow"><small>${esc(t('syncing'))}</small></div></li>`);
    try {
      const list = await Sync.copies();
      if ($('#dlg').open) draw(list.length ? list.map(c => row('cloud', c.d, c.t ? tf.format(new Date(c.t)) : fdate(c.d), c.n, '')).join('') : `<li><div class="grow"><small>${esc(t('noCopies'))}</small></div></li>`);
    } catch (e) { console.error(e); if ($('#dlg').open) draw(`<li><div class="grow"><small>${esc(t('syncOffline'))}</small></div></li>`); }
  },
  copyRestore: async (d, el) => {
    try {
      el.disabled = true;
      const raw = d.src === 'cloud' ? await Sync.copy(d.k) : await unpack(Store.get(d.k));
      const obj = JSON.parse(raw), n = counts(obj);
      closeDlg();
      if (!await ask({ title: t('restoreCopy'), text: `${n.f} ${t('farmers')} · ${n.m} ${t('milkEntries')}. ${t('restoreMerge')}`, ok: t('restoreCopy') })) return;
      await mergeRestore(obj, t('savedCopies'));
    } catch (e) { console.error(e); notify(t('errorGeneric'), 'error'); el.disabled = false; }
  },
  saveSettings: () => {
    const s = db.settings;
    s.dairyName = $('#sName').value.trim(); { const line = $('#sLine').value.trim(); if (line || s.receiptLine != null) s.receiptLine = line; } s.lang = $('#sLang').value; s.billDays = +$('#sCycle').value; s.theme = $('#sTheme').value; s.slipVia = $('#sVia').value; s.quality = $('#sQual').value;
    ui.billFrom = ''; save(); notify(t('settingsSaved'));
  },
  saveRates: () => {
    const rc = rcCur();
    for (const [id, key] of [['rf', 'fixed'], ['ra', 'fatRate'], ['rs', 'snfRate'], ['rt', 'table']]) { const el = $('#' + id); if (el) rc[key] = el.value; }
    save(); notify(t('settingsSaved'));
  },
  rateType: d => { ui.rateType = d.v; render(); },
  gridFill: () => {
    const k = ui.rateType, rc = rcCur(), g = { ...GRID_DEF[k], ...(rc.gen || {}) };
    const f = (id, label, step = '0.1') => `<label>${esc(t(label))}<input id="g_${id}" type="number" inputmode="decimal" step="${step}" min="0" value="${esc(g[id])}"></label>`;
    openDlg(sheetHead(`${esc(t('fillChart'))} <small>· ${esc(t(k))}</small>`) + `
      <div class="row2">${f('f0', 'fatFrom')}${f('f1', 'fatTo')}</div>
      <div class="row2">${f('s0', 'snfFrom')}${f('s1', 'snfTo')}</div>
      <div class="row3">${f('bf', 'baseFat')}${f('bs', 'baseSnf')}${f('rate', 'baseRate', '0.01')}</div>
      <div class="row2">${f('fUp', 'fatUp', '0.01')}${f('fDn', 'fatDn', '0.01')}</div>
      <div class="row2">${f('sUp', 'snfUp', '0.01')}${f('sDn', 'snfDn', '0.01')}</div>
      ${rc.grid ? `<p class="note">${esc(t('gridReplace'))}</p>` : ''}
      <div class="actions end"><button class="btn" data-act="closeDlg">${esc(t('cancel'))}</button><button class="btn btn-primary" data-act="gridApply">${ic('check')}${esc(t('fillChart'))}</button></div>`);
  },
  gridApply: () => {
    const g = {}; for (const id of Object.keys(GRID_DEF.cow)) g[id] = num($('#g_' + id).value);
    const rows = tenths(g.f1) - tenths(g.f0) + 1, cols = tenths(g.s1) - tenths(g.s0) + 1;
    if (!(g.rate > 0) || rows < 1 || cols < 1 || rows > 120 || cols > 60 || !(g.f0 > 0) || !(g.s0 > 0)) return notify(t('gridBad'), 'error');
    const rc = rcCur();
    rc.gen = g; rc.grid = buildGrid(g); rc.mode = 'grid';
    closeDlg(); save(); notify(t('saved'));
  },
  gridCell: d => {
    const g = rcCur().grid, i = +d.f, j = +d.s;
    openDlg(sheetHead(`${esc(t('fat'))} ${((g.f0 + i) / 10).toFixed(1)} · ${esc(t('snf'))} ${((g.s0 + j) / 10).toFixed(1)}`) + `
      <label class="field">${esc(t('rate'))} (₹)<input id="gV" class="big" type="number" inputmode="decimal" step="0.01" min="0" value="${num(g.cells[i][j]).toFixed(2)}"></label>
      <div class="actions end"><button class="btn" data-act="closeDlg">${esc(t('cancel'))}</button><button class="btn btn-primary" data-act="gridSet" data-f="${i}" data-s="${j}">${ic('check')}${esc(t('save'))}</button></div>`);
    $('#gV').select();
  },
  gridSet: d => {
    const v = num($('#gV').value); if (!(v > 0)) return notify(t('amountReq'), 'error');
    rcCur().grid.cells[+d.f][+d.s] = r2(v);
    const w = $('#gridWrap'), pos = [w?.scrollLeft || 0, w?.scrollTop || 0, window.scrollY];
    closeDlg(); save();
    const w2 = $('#gridWrap'); if (w2) { w2.scrollLeft = pos[0]; w2.scrollTop = pos[1]; } window.scrollTo(0, pos[2]);
  },
  demoLoad: async () => {
    if (hasDemo()) return;
    if (!await ask({ title: t('demoLoad'), text: t('demoNote'), ok: t('demoLoad') })) return;
    loadDemo(); logChange('bulk', 'system', t('demoLoaded')); ui.billFrom = ''; ui.tab = 'home'; ui.sub = ''; save(); notify(t('demoLoaded')); window.scrollTo(0, 0);
  },
  demoRemove: async () => {
    if (!await ask({ title: t('demoRemove'), text: t('demoRemoveText'), ok: t('demoRemove'), danger: true })) return;
    removeDemo(); logChange('bulk', 'system', t('demoRemoved')); ui.farmer = ''; save(); notify(t('demoRemoved'));
  },
  rateEdit: d => { ui.rateEdit = d.v; render(); },
  rateSchedule: () => {
    openDlg(sheetHead(esc(t('rateSchedule'))) + `<p class="note">${esc(t('rateScheduleNote'))}</p>
      <label class="field">${esc(t('ratesFrom'))}<input id="rsDate" type="date" min="${addDays(today(), 1)}" value="${addDays(cyclePeriod()[1], 1)}"></label>
      <div class="actions end"><button class="btn" data-act="closeDlg">${esc(t('cancel'))}</button><button class="btn btn-primary" data-act="rateScheduleGo">${ic('check')}${esc(t('continue'))}</button></div>`);
  },
  rateScheduleGo: () => {
    const from = $('#rsDate').value; if (!from || from <= today()) return notify(t('futureDate'), 'error');
    const rc = db.settings.rates[ui.rateType], { upcoming, prev, ...cfg } = rc;
    rc.upcoming = { from, cfg: JSON.parse(JSON.stringify(cfg)) }; ui.rateEdit = 'next'; closeDlg(); save();
  },
  rateUnschedule: () => { delete db.settings.rates[ui.rateType].upcoming; ui.rateEdit = 'now'; save(); },
  gridPaste: () => {
    openDlg(sheetHead(esc(t('pasteExcel'))) + `<p class="note">${esc(t('pasteExcelNote'))}</p>
      <label class="field"><textarea id="gPaste" rows="9" spellcheck="false" placeholder="FAT/SNF&#9;8.0&#9;8.1&#9;8.2&#10;3.5&#9;30.00&#9;30.30&#9;30.60&#10;3.6&#9;30.20&#9;30.50&#9;30.80"></textarea></label>
      <div class="actions end"><button class="btn" data-act="closeDlg">${esc(t('cancel'))}</button><button class="btn btn-primary" data-act="gridPasteGo">${ic('check')}${esc(t('fillChart'))}</button></div>`);
  },
  gridPasteGo: () => {
    const rows = $('#gPaste').value.split(/\r?\n/).map(l => l.trim()).filter(Boolean).map(l => l.split(/\t|;|,(?!\d)|\s{2,}/).map(c => c.trim()));
    const snfs = (rows[0] || []).slice(1).map(Number), body = rows.slice(1).map(r => r.map(Number));
    const step = a => a.every((v, i) => i === 0 || Math.abs(v - a[i - 1] - 0.1) < 0.001);
    const fats = body.map(r => r[0]);
    if (snfs.length < 1 || body.length < 1 || snfs.some(v => !(v > 0)) || fats.some(v => !(v > 0)) || !step(snfs) || !step(fats) || body.some(r => r.length !== snfs.length + 1 || r.slice(1).some(v => !(v > 0))))
      return notify(t('pasteBad'), 'error');
    const rc = rcCur();
    rc.grid = { f0: tenths(fats[0]), s0: tenths(snfs[0]), cells: body.map(r => r.slice(1).map(v => r2(v))) }; delete rc.gen; rc.mode = 'grid';
    closeDlg(); save(); notify(t('saved'));
  },
  btPrint: async d => {
    const m = db.milk.find(x => x.id === ui.lastSlip) || milkOn(ui.date).filter(x => x.session === ui.session).pop();
    if (!m) return notify(t('noEntries'), 'error');
    if (!btNative() && !navigator.bluetooth) return notify(t('btNo'), 'error');
    try { if (await btSend(btNative() ? slipText(m) : slipText(m).replace(/\*/g, ''), () => loadLogo().then(l => slipCanvas(m, l))) && !(d && d.quiet)) notify(t('printed')); }
    catch (e) { console.error(e); if (e.name !== 'NotFoundError') notify(btMsg(e), 'error'); }
  },
  btRun: async (text, draw) => { try { if (await btSend(text, draw)) notify(t('printed')); } catch (e) { console.error(e); notify(btMsg(e), 'error'); } },
  btShift: () => (shiftData().list.length ? ACT.btRun(shiftText()) : notify(t('noEntries'), 'error')),
  btBill: d => { const b = billFor(farmerById(d.id), ui.billFrom, ui.billTo); return ACT.btRun(billText(b, ui.billFrom, ui.billTo), () => loadLogo().then(l => billCanvas(b, ui.billFrom, ui.billTo, l))); },
  btTest: () => ACT.btRun([head(), t('btTestLine'), fdate(today()), '*' + t('amount') + ': ' + money(123.45) + '*'].filter(Boolean).join('\n')),
  btChoose: () => { btPending = null; return btPick(); },
  btOpenSettings: () => window.MilkNative.btSettings(),
  btUse: async d => {
    btSet('btPrinter', JSON.stringify({ addr: d.addr, name: d.name })); closeDlg();
    const job = btPending; btPending = null;
    if (ui.tab === 'more' && ui.sub === 'settings') render();
    if (!job) return notify(`${t('btUsing')}: ${d.name}`);
    try { await btCall('btWrite', d.addr, btB64(job)); notify(t('printed')); } catch (e) { console.error(e); notify(btMsg(e), 'error'); }
  },
  payAll: async () => {
    // Never more than the farmer is owed overall: a later payment may already have covered an older bill.
    const due = billsFor(ui.billFrom, ui.billTo).map(b => ({ ...b, net: Math.min(b.net, balance(b.f.id)) })).filter(b => b.net > 0);
    if (!due.length) return notify(t('nothingDue'), 'error');
    if (!await ask({ title: t('payAll'), text: `${due.length} ${t('farmers')} · ${money(sum(due, 'net'))}. ${t('payAllText')}`, ok: t('payAll') })) return;
    const ids = [];
    for (const b of due) { const id = uid(); ids.push(id); db.txns.push({ id, date: payDate(), farmer: b.f.id, type: 'payment', amount: b.net, note: payNote() }); }
    logChange('add', 'txn', `${t('payAll')} · ${fday(ui.billFrom)} – ${fdate(ui.billTo)} · ${due.length} ${t('farmers')} · ${money(sum(due, 'net'))}`, { coll: 'txns', refs: ids });
    save(); notify(t('saved'));
  },
  bankCsv: () => {
    const due = billsFor(ui.billFrom, ui.billTo).filter(b => b.net > 0);
    if (!due.length) return notify(t('nothingDue'), 'error');
    csv([['Code', 'Name', 'Bank', 'Account number', 'IFSC', 'UPI ID', 'Amount'], ...due.map(b => [b.f.code, b.f.name, b.f.bankName || '', b.f.bankAcc ? '\t' + b.f.bankAcc : '', b.f.ifsc || '', b.f.upi || '', r2(b.net).toFixed(2)])], `payments-${ui.billFrom}-to-${ui.billTo}.csv`);
  },
  waAll: () => {
    const bills = billsFor(ui.billFrom, ui.billTo).filter(b => b.pm.length || b.pt.length);
    openDlg(sheetHead(esc(t('sendAll'))) + `<p class="note">${esc(t('sendAllNote'))}</p><div class="picklist"><ul class="list">${bills.map(b => `<li>${avatar(b.f)}
      <div class="grow"><b>${esc(b.f.name)}</b><small class="num">#${esc(b.f.code)} · ${b.f.phone ? esc(b.f.phone) : esc(t('noPhone'))} · ${money(b.net)}</small></div>
      ${b.f.phone ? `<button class="btn btn-sm btn-primary" data-act="waRow" data-id="${b.f.id}">${ic('send')}${esc(t('send'))}</button>` : ''}</li>`).join('')}</ul></div>`);
  },
  waRow: (d, el) => { ACT.waBill(d); el.classList.remove('btn-primary'); el.innerHTML = ic('check') + esc(t('sent')); },
  loanApply: async () => {
    const day = ui.billTo > today() ? today() : ui.billTo, todo = [];
    for (const l of db.loans) {
      const left = loanLeft(l), id = `ln-${l.id}-${ui.billFrom}`;
      if (left > 0 && l.date <= ui.billTo && !db.txns.some(x => x.id === id)) todo.push({ id, date: day, farmer: l.farmer, type: 'deduction', amount: Math.min(num(l.emi), left), loan: l.id, note: t('loanInst') });
    }
    if (!todo.length) return notify(t('nothingDue'), 'error');
    if (!await ask({ title: t('loanApply'), text: `${todo.length} · ${money(sum(todo, 'amount'))}. ${t('loanApplyText')}`, ok: t('loanApply') })) return;
    db.txns.push(...todo);
    logChange('add', 'txn', `${t('loanApply')} · ${todo.length} · ${money(sum(todo, 'amount'))}`, { coll: 'txns', refs: todo.map(x => x.id) });
    save(); notify(t('saved'));
  },
  printYear: () => {
    const f = farmerById(ui.farmer), d = new Date(), y0 = d.getMonth() >= 3 ? d.getFullYear() : d.getFullYear() - 1;
    const mf = new Intl.DateTimeFormat(locale(), { month: 'short', year: 'numeric' }), n = v => r2(v).toFixed(2), tot = { l: 0, a: 0, c: 0, f: 0, d: 0, p: 0, b: 0 };
    const rows = Array.from({ length: 12 }, (_, i) => {
      const a = ymd(new Date(y0, 3 + i, 1)), z = ymd(new Date(y0, 4 + i, 0));
      const ms = milkOf(f.id).filter(x => x.date >= a && x.date <= z), ts = txnsOf(f.id).filter(x => x.date >= a && x.date <= z);
      const w = k => { const r = ms.filter(m => num(m[k]) > 0), q = sum(r, 'qty'); return q ? (r.reduce((s, m) => s + num(m[k]) * num(m.qty), 0) / q).toFixed(1) : ''; };
      const r = { l: sum(ms, 'qty'), a: sum(ms, 'amount'), c: sum(ts.filter(x => x.type === 'advcut'), 'amount'), f: sum(ts.filter(x => x.type === 'feedcut'), 'amount'), d: sum(ts.filter(x => x.type === 'deduction'), 'amount'), p: sum(ts.filter(x => x.type === 'payment'), 'amount'), b: sum(ts.filter(x => x.type === 'bonus'), 'amount') };
      for (const k in tot) tot[k] += r[k];
      return `<tr><td class="d">${esc(mf.format(new Date(y0, 3 + i, 1)))}</td><td>${r.l ? qtyf(r.l) : ''}</td><td>${w('fat')}</td><td>${w('snf')}</td><td class="e">${r.a ? n(r.a) : ''}</td><td>${r.b ? n(r.b) : ''}</td><td>${r.c ? n(r.c) : ''}</td><td>${r.f ? n(r.f) : ''}</td><td>${r.d ? n(r.d) : ''}</td><td>${r.p ? n(r.p) : ''}</td></tr>`;
    }).join('');
    printHtml(`<div class="billdoc bill"><div class="bill-head"><div><h3>${esc(db.settings.dairyName || t('app'))}</h3><span>${esc(t('yearStatement'))}</span></div><div class="r"><b>${y0}–${String(y0 + 1).slice(2)}</b><span>${esc(t('billDate'))}: ${esc(fdate(today()))}</span></div></div>
      <div class="bill-party"><span class="lbl">${esc(t('farmer'))}</span><b>${esc(f.code)} · ${esc(f.name)}</b><span>${esc([f.village, f.phone, t(f.type || 'cow')].filter(Boolean).join(' · '))}</span></div>
      <table class="muster"><thead><tr><th class="d">${esc(t('period'))}</th><th>${esc(t('litres'))}</th><th>${esc(t('fat'))}</th><th>${esc(t('snf'))}</th><th class="e">${esc(t('milkAmt'))}</th><th>${esc(t('bonus'))}</th><th>${esc(t('s_advcut'))}</th><th>${esc(t('s_feedcut'))}</th><th>${esc(t('s_deduction'))}</th><th>${esc(t('paid'))}</th></tr></thead>
      <tbody>${rows}</tbody><tfoot><tr><td class="d">${esc(t('total'))}</td><td>${qtyf(tot.l)}</td><td></td><td></td><td class="e">${n(tot.a)}</td><td>${n(tot.b)}</td><td>${n(tot.c)}</td><td>${n(tot.f)}</td><td>${n(tot.d)}</td><td>${n(tot.p)}</td></tr></tfoot></table>
      <div class="bill-sign"><span>${esc(t('farmerSign'))}</span><span>${esc(t('dairySign'))}</span></div></div>`);
  },
  lockSave: async () => {
    const c = lockCfg(), o = $('#lkOwner').value.trim(), st = $('#lkStaff').value.trim();
    if (!c.owner && !/^\d{4,8}$/.test(o)) { notify(t('pinRule'), 'error'); return $('#lkOwner').focus(); }
    if ((o && !/^\d{4,8}$/.test(o)) || (st && !/^\d{4,8}$/.test(st))) return notify(t('pinRule'), 'error');
    if (o) c.owner = await pinHash(o);
    if (st) c.staff = await pinHash(st);
    if (c.staff && c.staff === c.owner) return notify(t('pinSame'), 'error');
    Store.set(LOCK_KEY, JSON.stringify(c));
    logChange('settings', 'settings', `${t('appLock')}: ${[o && t('ownerPin'), st && t('staffPin')].filter(Boolean).join(', ')}`);
    save(); notify(t('saved'));
  },
  lockOff: async () => { if (await ask({ title: t('removeLock'), ok: t('removeLock'), danger: true })) { Store.remove(LOCK_KEY); logChange('settings', 'settings', t('removeLock')); save(); } },
  lockNow: () => { if (lockCfg().owner) showLock(); },
  deleteAll: async () => {
    if (!await ask({ title: t('deleteAll'), text: t('deleteAllPrompt'), ok: t('delete'), danger: true, require: 'DELETE' })) return;
    await keepCopy('deleteAll');   // can still be brought back from Backup > Saved copies
    // Forget the sync record too, or signing back in would empty the cloud copy.
    const { lang, theme } = db.settings; Sync.signOut(); Sync.reset();
    db = blankDb(); migrateAdvances(); Object.assign(db.settings, { lang, theme }); markSettings();
    lastSaved = '';   // the owner asked for this: it goes through on a view-only register too
    ui.tab = 'home'; ui.sub = ''; ui.farmer = ''; ui.editMilk = null; NAV.length = 0; save();
  }
};

function rateExamples() {
  const el = $('#rx'); if (!el) return;
  const k = ui.rateType, rc = { ...rcCur() };
  for (const [id, key] of [['rf', 'fixed'], ['ra', 'fatRate'], ['rs', 'snfRate'], ['rt', 'table']]) { const i = $('#' + id); if (i) rc[key] = i.value; }
  const fat = k === 'cow' ? 4 : 6.5, snf = k === 'cow' ? 8.5 : 9;
  el.textContent = `${t('example')}: ${t('fat')} ${fat}, ${t('snf')} ${snf} = ${money(rateOf(rc, fat, snf))} / L`;
}

/* ---------- events ---------- */
document.addEventListener('click', e => {
  if (e.target.closest('.advrow')) return;   // typing an advance cut must not open the bill
  const el = e.target.closest('[data-act]');
  if (!el) return;
  e.preventDefault();
  buzz('tap');
  if (isStaff() && (!STAFF_OK.has(el.dataset.act) || (el.dataset.act === 'tab' && !STAFF_TABS.includes(el.dataset.v)))) return notify(t('ownerOnly'), 'error');
  if (ui.start && !['roleDairy', 'roleFarmer', 'roleBack', 'noAccount', 'startLang', 'authGoogle', 'signIn', 'signUp', 'forgot'].includes(el.dataset.act)) return;
  const fn = ACT[el.dataset.act];
  if (fn) { try { Promise.resolve(fn(el.dataset, el)).catch(oops); } catch (err) { oops(err); } }
});
/** A tap that failed must never leave the user guessing: say so, and keep the app usable. */
function oops(err) { console.error(err); try { notify(t('errorGeneric'), 'error'); } catch (e) { /* nothing more to do */ } }
document.addEventListener('submit', e => { e.preventDefault(); if (e.target.id === 'recForm') submitForm(e.target); else if (e.target.id === 'lockForm') tryUnlock(); else if (e.target.id === 'authForm') ACT.signIn(); else if (e.target.id === 'phoneForm') ACT.otpSend(); else if (e.target.id === 'otpForm') ACT.otpVerify(); });
document.addEventListener('input', e => {
  const id = e.target.id;
  if (id === 'eCode') {
    const f = db.farmers.find(x => String(x.code) === e.target.value.trim());
    setFarmer(f?.id, false);
  } else if (id === 'eRate') { ui.rateTouched = e.target.value !== ''; updateEntry(false); }
  else if (['eQty', 'eFat', 'eSnf'].includes(id)) updateEntry();
  else if (id === 'fSearch') { ui.search = e.target.value; $('#fList').innerHTML = farmerListHtml(); }
  else if (id === 'hSearch') { ui.hq = e.target.value; ui.lim = LIM; $('#hList').innerHTML = histListHtml(); }
  else if (id === 'nRate') { ui.bonRate = e.target.value; $('#nList').innerHTML = bonusListHtml(); }
  else if (id === 'pSearch') $('#pList').innerHTML = pickListHtml(e.target.value.trim().toLowerCase());
  else if (e.target.matches('[data-rate]')) rateExamples();
});
document.addEventListener('change', e => {
  const id = e.target.id, v = e.target.value;
  if (isStaff() && (e.target.matches('.cut') || id === 'rMode' || id === 'restoreFile')) return notify(t('ownerOnly'), 'error');
  if (id === 'rMode') { rcCur().mode = v; save(); }
  else if (id === 'eDate') { ui.date = v && v <= today() ? v : today(); ui.autoDay = false; ui.editMilk = null; render(); }
  else if (id === 'bFrom' || id === 'bTo') { if (v) { ui[id === 'bFrom' ? 'billFrom' : 'billTo'] = v; render(); } }
  else if (id === 'nFrom' || id === 'nTo') { if (v) { ui[id === 'nFrom' ? 'bonFrom' : 'bonTo'] = v; render(); } }
  else if (id === 'rFrom' || id === 'rTo') { if (v) { ui[id === 'rFrom' ? 'repFrom' : 'repTo'] = v; render(); } }
  else if (e.target.matches('[data-rate]')) rateExamples();
  else if (e.target.matches('.cut')) {
    const fid = e.target.dataset.cut, inBill = !!e.target.closest('#dlg');
    setCut(e.target.dataset.kind, fid, num(v));
    if (inBill) { const d = $('#dlg'), sc = d.scrollTop; ACT.viewBill({ id: fid }); d.scrollTop = sc; }
  }
  else if (id === 'sHaptic') { try { localStorage.setItem(HAPTIC_KEY, e.target.checked ? 'on' : 'off'); } catch { /* private mode */ } notify(t(e.target.checked ? 'hapticsOnMsg' : 'hapticsOffMsg')); }
  else if (id === 'btW') btSet('btWidth', v);
  else if (id === 'btAutoSel') btSet('btAuto', v);
  else if (id === 'restoreFile') restoreFrom(e.target);
  else if (id === 'devName') { const dv = device(); dv.name = v.trim().slice(0, 30) || dv.name; try { localStorage.setItem(DEV_KEY, JSON.stringify(dv)); } catch (er) { /* ignore */ } notify(t('saved')); }
  else if (id === 'photoFile') photoFrom(e.target);
  else if (id === 'logoFile') logoFrom(e.target);
});
document.addEventListener('focusin', e => { if (KP_ORDER.includes(e.target.id)) { ui.kp = e.target.id; kpMark(); } });
// On the entry form, Enter moves to the next field and saves from the rate field.
/* ---------- small touches that make the app feel smoother ---------- */
// Colours fade instead of flashing when switching light/dark.
function themeFade() {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  document.documentElement.classList.add('theme-fade');
  clearTimeout(themeFade.t); themeFade.t = setTimeout(() => document.documentElement.classList.remove('theme-fade'), 400);
}
// Tapping a number box selects what is in it, so typing replaces the old value.
document.addEventListener('focusin', e => {
  const el = e.target;
  if (el.tagName === 'INPUT' && (el.type === 'number' || /^(decimal|numeric)$/.test(el.inputMode)) && el.value) setTimeout(() => { try { el.select(); } catch (er) { /* number inputs on some browsers */ } }, 0);
});
// Phone keyboard open: hide the bottom bar and keep the box you are typing in in view.
if (window.visualViewport && matchMedia('(pointer:coarse)').matches) {
  const full = () => Math.max(window.innerHeight, document.documentElement.clientHeight);
  let base = full();
  const onVV = () => {
    const open = base - visualViewport.height > 150 && /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName || '');
    document.body.classList.toggle('kb', open);
    if (!open) base = Math.max(base, full());
  };
  visualViewport.addEventListener('resize', onVV);
  window.addEventListener('orientationchange', () => setTimeout(() => { base = full(); }, 400));
  document.addEventListener('focusin', e => {
    const el = e.target;
    if (!/^(INPUT|TEXTAREA)$/.test(el.tagName) || el.closest('dialog')) return;
    setTimeout(() => { const r = el.getBoundingClientRect(); if (r.bottom > visualViewport.height - 12 || r.top < 70) el.scrollIntoView({ block: 'center', behavior: 'smooth' }); }, 320);
  });
  document.addEventListener('focusout', () => setTimeout(onVV, 50));
}
document.addEventListener('keydown', e => {
  if (e.key !== 'Enter') return;
  if (e.target.id === 'gV') { e.preventDefault(); return $('[data-act=gridSet]').click(); }
  const order = ['eCode', 'eQty', 'eFat', 'eSnf', 'eRate'], i = order.indexOf(e.target.id);
  if (i < 0) return;
  e.preventDefault();
  if (i === order.length - 1) ACT.saveMilk(); else $('#' + order[i + 1]).focus();
});
$('#dlg').addEventListener('close', () => { ui.form = null; });
$('#dlg').addEventListener('click', e => { if (e.target === e.currentTarget) closeDlg(); }); // tap outside the sheet
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => applyTheme());
// Lock again when the app has been in the background for three minutes.
document.addEventListener('visibilitychange', () => {
  if (document.hidden) { hiddenAt = Date.now(); return; }
  const away = Date.now() - hiddenAt;
  if (lockCfg().owner && $('#lock').hidden && away > 180000) showLock();
  // Back after a long break (or on a new day) with nothing half-typed: the entry screen returns to today and this shift.
  const typing = ['eCode', 'eQty'].some(id => $('#' + id)?.value);
  if (!ui.editMilk && !typing && (away > 1800000 || (ui.autoDay && ui.date !== today()))) { ui.autoDay = true; if (freshDay() && ui.tab === 'entry' && !$('#dlg').open) render(); }
});
window.addEventListener('afterprint', () => { $('#print').innerHTML = ''; });
window.addEventListener('error', e => console.error(e.error || e.message));
window.addEventListener('unhandledrejection', e => { console.error(e.reason); e.preventDefault(); });

async function restoreFrom(input) {
  const file = input.files[0]; input.value = '';
  if (!file) return;
  let obj;
  try {
    obj = JSON.parse(await file.text());
    if (!obj || !Array.isArray(obj.farmers) || !Array.isArray(obj.milk)) throw new Error('shape');
  } catch (err) { return notify(t('badFile'), 'error'); }
  const n = counts(obj);
  if (!await ask({ title: t('restoreBackup'), text: `${n.f} ${t('farmers')} · ${n.m} ${t('milkEntries')}. ${t('restoreMerge')}`, ok: t('restoreBackup') })) return;
  await mergeRestore(obj, `${t('restoreBackup')}: ${file.name}`);
}

/* ---------- render ---------- */
let limKey = '';
const LIM = 25;
const moreBtn = n => n > ui.lim ? `<button class="btn showmore" data-act="showMore">${ic('chevron-down')}${esc(t('showMore'))} <span class="num">(${n - ui.lim})</span></button>` : '';
function render() {
  if (window.milkStale) return;   // this window has handed over to another one
  const lk = [ui.tab, ui.sub, ui.farmer, ui.fTab, ui.acct, ui.fp, ui.bFilter, ui.hf, ui.hStaff].join('|');
  if (lk !== limKey || !ui.lim) { limKey = lk; ui.lim = LIM; }
  document.documentElement.lang = db.settings.lang;
  if (ui.start === 'signin' && Sync.signedIn()) { Store.set(ROLE_KEY, 'dairy'); ui.start = ''; }
  document.body.classList.toggle('starting', !!ui.start);
  if (ui.start) { applyTheme(); $('#view').innerHTML = startHtml(); return; }
  const name = db.settings.dairyName || t('app');
  document.title = name;
  $('#logo').innerHTML = brandMark(); $('#logo').classList.add('pic');
  const dark = applyTheme();
  $('#themeBtn').innerHTML = ic(dark ? 'sun' : 'moon');
  $('#lockBtn').hidden = !lockCfg().owner; $('#lockBtn').innerHTML = ic('lock');
  Sync.paint(true);
  $('#title').textContent = ui.tab === 'home' ? name : pageTitle() || t(ui.tab);
  $('#title').classList.toggle('long', $('#title').textContent.length > 15);
  $('#sub').textContent = fdate(today());
  $('#nav').innerHTML = `<div class="brand"><span class="logo pic">${brandMark()}</span><b>${esc(name)}</b></div>` +
    TABS.filter(([k]) => !isStaff() || STAFF_TABS.includes(k)).map(([k, icon]) => `<button data-act="tab" data-v="${k}" class="t-${k}${ui.tab === k && !(k === 'more' && pageId()) ? ' on' : ''}"${ui.tab === k ? ' aria-current="page"' : ''}>${ic(icon)}<span>${esc(t(k))}</span></button>`).join('') +
    (isStaff() ? '' : [...new Set(MENU.map(p => p[3]))].map(g => `<div class="side grp">${esc(t(g))}</div>` + MENU.filter(p => p[3] === g).map(p => pageBtn(p, 'side')).join('')).join(''));
  if (isStaff() && !STAFF_TABS.includes(ui.tab)) { ui.tab = 'home'; ui.sub = ''; ui.farmer = ''; }
  let body;
  try { body = (VIEWS[ui.tab] || VIEWS.home)(); }
  catch (err) {   // one bad record must not blank the whole app: show a way out and a way to save the data
    console.error(err);
    body = `<div class="narrow"><div class="card">${empty('circle-alert', t('errorGeneric'), `<div class="actions"><button class="btn btn-primary" data-act="reloadApp">${ic('refresh-cw')}${esc(t('refresh'))}</button><button class="btn" data-act="backup">${ic('download')}${esc(t('downloadBackup'))}</button></div>`)}</div></div>`;
  }
  const unsaved = Store.failing && Store.failing() ? `<div class="narrow"><div class="notice">${ic('triangle-alert')}<span>${esc(t('storageFull'))}</span><button class="btn" data-act="backup">${ic('download')}${esc(t('downloadBackup'))}</button></div></div>` : '';
  $('#view').innerHTML = unsaved + (ui.tab === 'more' && ui.sub === 'plan' ? '' : planBanner()) + body;
  navTrack();
  if (ui.tab === 'home') { clearTimeout(planNag.t); planNag.t = setTimeout(planNag, 1500); }
  if (ui.tab === 'entry' && $('#eCode')) { updateEntry(); kpMark(); if (!$('#dlg').open && matchMedia('(pointer:fine)').matches) $('#eCode').focus(); }
  if (ui.tab === 'more' && ui.sub === 'rates') rateExamples();
}

Store.onFail = () => { notify(t('storageFull'), 'error'); try { render(); } catch (e) { /* ignore */ } };
/* ---------- a screen that stops everything (shown in all four languages: the register may not be readable yet) ---------- */
function blockScreen(lines, label, fn) {
  document.querySelectorAll('dialog[open]').forEach(d => { try { d.close(); } catch (e) { /* ignore */ } });
  let o = document.getElementById('blockScreen'); if (o) o.remove();
  o = document.createElement('div'); o.id = 'blockScreen'; o.setAttribute('role', 'alertdialog');
  o.style.cssText = 'position:fixed;inset:0;z-index:2147483000;background:var(--bg,#fff);color:var(--ink,#111);display:flex;flex-direction:column;align-items:center;justify-content:center;gap:10px;padding:28px 22px;text-align:center;line-height:1.6;overflow:auto';
  for (const line of lines) { const q = document.createElement('p'); q.style.margin = '0'; q.textContent = line; o.appendChild(q); }
  const b = document.createElement('button'); b.className = 'btn btn-primary btn-lg'; b.style.marginTop = '14px'; b.textContent = label; b.onclick = () => { b.disabled = true; fn(); }; o.appendChild(b);
  document.body.appendChild(o);
  try { lockInert(true); } catch (e) { /* ignore */ }
  b.focus();
}
/* ---------- one open copy at a time ----------
   Two windows of the app each hold the whole register in memory; the one that saves last would undo what the other
   saved. So only one window works at a time: opening a second one asks which to use, and the other one stops. */
const COPY_LOCK = 'milk-register';
const ELSEWHERE = ['My Dairy is open in another window. Use it here instead?', 'My Dairy दूसरी विंडो में खुला है। यहाँ इस्तेमाल करें?', 'My Dairy दुसऱ्या विंडोमध्ये उघडे आहे. इथे वापरायचे?', 'My Dairy બીજી વિંડોમાં ખુલ્લું છે. અહીં વાપરવું છે?'];
const USE_HERE = 'Use here · यहाँ खोलें · इथे उघडा · અહીં ખોલો';
function takeOver() {   // stop the other window, give its last save a moment to land, then start fresh from what is on disk
  window.milkStale = true;
  navigator.locks.request(COPY_LOCK, { steal: true }, () => new Promise(r => setTimeout(r, 600))).then(() => location.reload(), () => location.reload());
}
function lostCopy() {   // another window took over: this one must not save or sync any more
  if (window.milkStale) return;
  window.milkStale = true;
  blockScreen(ELSEWHERE, USE_HERE, takeOver);
}
function oneCopy() {
  if (!navigator.locks || !navigator.locks.request) return Promise.resolve(true);
  return new Promise(resolve => {
    navigator.locks.request(COPY_LOCK, { ifAvailable: true }, lock => {
      if (!lock) { resolve(false); return undefined; }
      resolve(true);
      return new Promise(() => {});   // kept for as long as this window is open
    }).catch(lostCopy);
    setTimeout(() => resolve(true), 3000);   // never leave the app waiting on this
  });
}
Store.ready.then(async () => {
  if (Store.broken) {   // saved data exists but could not be opened: never show an empty register in its place
    blockScreen(['Could not open the saved data. Close the app completely and open it again.', 'सेव किया हुआ डेटा नहीं खुल सका। ऐप पूरी तरह बंद करके फिर खोलें।', 'सेव्ह केलेला डेटा उघडता आला नाही. ॲप पूर्ण बंद करून पुन्हा उघडा.', 'સેવ કરેલો ડેટા ખૂલી શક્યો નહીં. એપ પૂરેપૂરી બંધ કરીને ફરી ખોલો.'], 'Try again', () => location.reload());
    window.milkStale = true; return;
  }
  if (!(await oneCopy())) { window.milkStale = true; blockScreen(ELSEWHERE, USE_HERE, takeOver); return; }
  loadDb();
  markSettings();
  pickStart();
  render();
  if (recovered) { Sync.reset(); notify(t('recovered'), 'error'); }   // merge with the cloud afresh: never treat what is missing here as deleted
  if (lockCfg().owner) showLock();
  Sync.start();
  Pub.start(() => { const p = Sync.plan(); return { role: 'dairy', uid: Sync.uid() || '', status: p.pending || p.local ? 'trial' : !p.active ? 'expired' : p.inTrial ? 'trial' : 'active' }; },
    () => { if (ui.tab === 'home' && !ui.start && !$('#dlg').open && !$('#ask').open) render(); });
});
if (navigator.storage?.persist) navigator.storage.persist().catch(() => {});
if ('serviceWorker' in navigator && location.protocol.startsWith('http')) navigator.serviceWorker.register('sw.js').catch(() => {});
