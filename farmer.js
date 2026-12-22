'use strict';
/* Farmer page: read-only view of one farmer's own milk, payments and bills.
   Two ways in: Google sign-in (the dairy adds the farmer's Gmail), or the dairy's private link plus a PIN. */
(() => {
  const cfg = typeof SYNC_CONFIG === 'object' && SYNC_CONFIG ? SYNC_CONFIG : {};
  const LS = 'milkFarmer.v1';
  const $ = s => document.querySelector(s);
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const num = v => { const n = parseFloat(v); return isFinite(n) ? n : 0; };
  const r2 = n => { if (typeof n !== 'number' || !isFinite(n)) n = num(n); return Math.round((n + Number.EPSILON) * 100) / 100; };
  const NF2 = new Intl.NumberFormat('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });   // built once, not per amount
  const money = n => (r2(n) < 0 ? '−' : '') + '₹' + NF2.format(Math.abs(r2(n)));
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
  let newLink = '', dropTyped = false;
  if (m && m[1].toLowerCase() !== st.token) {
    if ((st.token && st.pin) || st.mode === 'google') newLink = m[1].toLowerCase();   // a login is saved here: ask before replacing it
    else st = { token: m[1].toLowerCase(), lang: st.lang, theme: st.theme };
  }
  if (m) { keep(); history.replaceState(null, '', location.pathname); }   // keep the secret out of the address bar

  let data = null, offline = false;
  /** What a dairy published arrives from the network (or from an old saved copy). Bring it to the shape the screens
      expect and drop damaged rows, so that a bad copy can never leave the farmer with a blank app. */
  function tidy(j) {
    if (!j || typeof j !== 'object' || Array.isArray(j) || !j.farmer || typeof j.farmer !== 'object') return null;
    const str = (v, n = 80) => (typeof v === 'string' || typeof v === 'number' ? String(v) : '').slice(0, n);
    const day = v => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !isNaN(new Date(v + 'T00:00:00').getTime());
    const rows = (a, ok) => (Array.isArray(a) ? a : []).filter(x => x && typeof x === 'object' && ok(x));
    const f = j.farmer;
    return {
      ...j, dairy: str(j.dairy), lang: str(j.lang, 5), cycle: +j.cycle || 10, balance: num(j.balance), advance: num(j.advance), feedDue: num(j.feedDue), updated: num(j.updated),
      farmer: { code: str(f.code, 20), name: str(f.name), village: str(f.village), type: f.type === 'buffalo' ? 'buffalo' : 'cow', photo: typeof f.photo === 'string' && /^data:image\//.test(f.photo) ? f.photo : '' },
      milk: rows(j.milk, x => day(x.d)).map(x => ({ ...x, s: x.s === 'E' ? 'E' : 'M', q: num(x.q), r: num(x.r), a: num(x.a), f: str(x.f, 8), n: str(x.n, 8) })),
      txns: rows(j.txns, x => day(x.d)).map(x => ({ ...x, t: str(x.t, 20), a: num(x.a), n: str(x.n, 200) })),
      cycles: rows(j.cycles, x => day(x.from) && day(x.to))
    };
  }
  const ui = { fp: 'thisCycle', tab: 'home', err: '', busy: false, linkMode: false, lim: 25 };

  /* ---------- Google sign-in ---------- */
  let fa = null, gUser = null, gEntries = null, gReady = false;
  const standalone = () => matchMedia('(display-mode: standalone)').matches || document.referrer.startsWith('android-app://');
  function initAuth() {
    if (typeof firebase === 'undefined' || !cfg.apiKey) { gReady = true; return; }
    const sameSite = /\.(web\.app|firebaseapp\.com)$/.test(location.hostname);
    // A session of its own: a farmer signed in here must never be taken for a dairy by the dairy app on the same site.
    const fapp = firebase.initializeApp({ apiKey: cfg.apiKey, authDomain: sameSite ? location.hostname : cfg.authDomain, projectId: cfg.projectId, appId: cfg.appId }, 'farmer');
    fa = firebase.auth(fapp);
    if (cfg.emulator) fa.useEmulator(cfg.emulator, { disableWarnings: true });
    fa.useDeviceLanguage();
    fa.getRedirectResult().catch(e => { console.error(e); });
    if (typeof GNative !== 'undefined' && GNative.ok()) GNative.resume(tok => fa.signInWithCredential(firebase.auth.GoogleAuthProvider.credential(tok)).catch(e => { console.error(e); ui.err = 'authFail'; render(); }));
    fa.onAuthStateChanged(async u => { gUser = u; gReady = true; if (u && !st.token) await loadGoogle(); else if (u) { /* a link and PIN are in use on this phone */ } else { gEntries = null; if (st.mode === 'google') { data = null; } } render(); });
  }
  // Inside the Android app Google sign-in is done by the phone itself, which hands back an ID token.
  const nativeGoogle = () => new Promise((res, rej) => {
    window.milkGoogleToken = tok => fa.signInWithCredential(firebase.auth.GoogleAuthProvider.credential(tok)).then(res, rej);
    window.milkGoogleError = code => rej({ code: code === 'cancel' ? 'auth/popup-closed-by-user' : 'auth/native-' + code });
    (window.MilkNative || window.MilkDesktop).googleSignIn();
  });
  async function googleIn() {
    if (typeof GNative !== 'undefined' && GNative.ok()) {   // Android app 10.3+: Google's account chooser inside the app
      try { await fa.signInWithCredential(firebase.auth.GoogleAuthProvider.credential(await GNative.start())); }
      catch (e) { console.error(e); if (!/popup-closed/.test(e && e.code || '')) { ui.err = 'authFail'; ui.errCode = String(e && e.code || '').replace(/^auth\//, '') + (e && e.detail ? ': ' + e.detail : ''); render(); } }
      return;
    }
    if (window.MilkNative && !window.MilkDesktop) { ui.err = 'updateApp'; render(); return; }   // an older Android app: its Google sign-in is no longer offered
    if (window.MilkNative || window.MilkDesktop) { try { await nativeGoogle(); } catch (e) { if (!/popup-closed/.test(e.code || '')) { ui.err = 'authFail'; render(); } } return; }
    const p = new firebase.auth.GoogleAuthProvider(); p.setCustomParameters({ prompt: 'select_account' });
    if (standalone()) return fa.signInWithRedirect(p);
    try { await fa.signInWithPopup(p); }
    catch (e) { if (e && (e.code === 'auth/popup-blocked' || e.code === 'auth/operation-not-supported-in-this-environment')) return fa.signInWithRedirect(p); if (!/popup-closed|cancelled-popup/.test(e.code || '')) { ui.err = 'authFail'; render(); } }
  }
  async function loadGoogle() {
    ui.busy = true; ui.err = ''; render();
    try {
      const tok = await gUser.getIdToken(), key = String(gUser.email || '').toLowerCase().replace(/\./g, ',');
      const q = cfg.dbQuery || '';
      const res = await fetch(`${String(cfg.databaseURL || '').replace(/\/$/, '')}/fportal/${encodeURIComponent(key)}.json?${q}auth=${encodeURIComponent(tok)}`, { cache: 'no-store' });
      if (!res.ok) throw new Error('HTTP ' + res.status);   // a server or network problem is not "no data for this Gmail"
      const j = await res.json();
      gEntries = Object.entries(j && typeof j === 'object' ? j : {}).map(([k, v]) => { const x = tidy(v); return x && { ...x, k }; }).filter(Boolean);
      const pick = gEntries.find(x => x.k === st.gpick) || (gEntries.length === 1 ? gEntries[0] : null);
      if (pick) { data = pick; st.mode = 'google'; st.gpick = pick.k; st.cache = pick; offline = false; }
      else data = null;
    } catch (e) {
      console.error(e);
      const old = st.mode === 'google' && tidy(st.cache);
      if (old) { data = old; offline = true; } else ui.err = 'syncOffline';
    }
    ui.busy = false; keep(); render();
  }
  const lang = () => (I18N[st.lang] ? st.lang : I18N[data?.lang] ? data.lang : 'en');
  const t = k => (I18N[lang()] || {})[k] ?? I18N.en[k] ?? k;
  const locale = () => ({ en: 'en-IN', hi: 'hi-IN', mr: 'mr-IN', gu: 'gu-IN' }[lang()] || 'en-IN') + '-u-nu-latn';
  const DFS = new Map();
  const dfmt = (loc, year) => { const k = loc + (year ? '|y' : ''); let f = DFS.get(k); if (!f) DFS.set(k, f = new Intl.DateTimeFormat(loc, year ? { day: 'numeric', month: 'short', year: 'numeric' } : { day: 'numeric', month: 'short' })); return f; };
  const dshow = (s, year) => { if (!s) return ''; const d = toDate(s); return isNaN(d) ? String(s) : dfmt(locale(), year).format(d); };
  const fdate = s => dshow(s, true);
  const fday = s => dshow(s, false);
  const sess = s => t(s === 'M' ? 'morning' : 'evening');
  const HAPTIC_KEY = 'milk.haptics';
  const hapticsOn = () => { try { return localStorage.getItem(HAPTIC_KEY) !== 'off'; } catch (e) { return true; } };
  function buzz(kind = 'tap') {
    if (!hapticsOn()) return;
    try {
      if (window.MilkNative && typeof window.MilkNative.haptic === 'function') return window.MilkNative.haptic(kind);
      if (navigator.vibrate && navigator.userActivation?.hasBeenActive && matchMedia('(pointer:coarse)').matches) navigator.vibrate({ tap: 8, ok: [14, 50, 20], error: [35, 60, 35] }[kind] || 8);
    } catch (e) { /* vibration is optional */ }
  }
  function applyTheme() {
    const th = st.theme || 'auto';
    document.documentElement.dataset.theme = th;
    const dark = th === 'dark' || (th === 'auto' && matchMedia('(prefers-color-scheme: dark)').matches);
    const m = document.querySelector('meta[name=theme-color]'); if (m) m.content = dark ? '#0f1714' : '#f7f3ea';
    return dark;
  }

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
      if (!res.ok) throw new Error('HTTP ' + res.status);   // a server or network problem is not a wrong PIN
      const j = tidy(await res.json());
      if (j) { data = j; offline = false; st.pin = pin; st.cache = j; }
      else { data = null; st.pin = ''; st.cache = null; ui.err = 'wrongPin'; dropTyped = true; }
    } catch (e) {
      console.error(e);
      const old = st.pin === pin && tidy(st.cache);
      if (old) { data = old; offline = true; } else ui.err = 'syncOffline';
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
    const tot = Object.create(null); for (const x of milk) tot[x.d + x.s] = (tot[x.d + x.s] || 0) + num(x.q);
    const items = days.map(d => ({ d, m: tot[d + 'M'] || 0, e: tot[d + 'E'] || 0 })), max = Math.max(1, ...items.map(x => x.m + x.e));
    return `<div class="chart dense">${items.map(x => `<div class="col${x.d === today() ? ' on' : ''}"><span class="val"></span>
      <div class="bars"><i class="e" style="height:${(x.e / max * 100).toFixed(1)}%"></i><i class="m" style="height:${(x.m / max * 100).toFixed(1)}%"></i></div>
      <small>${toDate(x.d).getDate()}</small></div>`).join('')}</div>
      <div class="legend"><span><i class="m"></i>${esc(t('morning'))}</span><span><i class="e"></i>${esc(t('evening'))}</span></div>`;
  }

  function billHtml(c, part) {
    const f = data.farmer, pm = (data.milk || []).filter(x => x.d >= c.from && x.d <= c.to), pt = (data.txns || []).filter(x => x.d >= c.from && x.d <= c.to && x.t !== 'advance' && x.t !== 'feed');
    const days = Object.create(null); for (const x of pm) { const d = (days[x.d] = days[x.d] || {}); (d[x.s] = d[x.s] || []).push(x); }
    const span = Math.round((toDate(c.to) - toDate(c.from)) / 864e5) + 1;
    const dates = Array.from({ length: Math.min(31, Math.max(0, span)) }, (_, i) => addDays(c.from, i));
    const cells = list => {
      if (!list || !list.length) return '<td></td><td></td><td></td><td></td><td class="e"></td>';
      const q = sum(list, 'q'), a = sum(list, 'a');
      return `<td>${qtyf(q)}</td><td>${wavg(list, 'f')}</td><td>${wavg(list, 'n')}</td><td>${q ? r2(a / q).toFixed(2) : ''}</td><td class="e">${r2(a).toFixed(2)}</td>`;
    };
    const head = `<th>${esc(t('litres'))}</th><th>${esc(t('fat'))}</th><th>${esc(t('snf'))}</th><th>${esc(t('rate'))}</th><th class="e">${esc(t('amount'))}</th>`;
    const muster = `<div class="tablewrap"><table class="muster"><thead><tr><th rowspan="2" class="d">${esc(t('date'))}</th><th colspan="5" class="mh">${esc(t('morning'))}</th><th colspan="5" class="eh">${esc(t('evening'))}</th></tr><tr>${head}${head}</tr></thead>
        <tbody>${dates.map(d => `<tr><td class="d">${esc(fday(d))}</td>${cells(days[d]?.M)}${cells(days[d]?.E)}</tr>`).join('')}</tbody>
        <tfoot><tr><td class="d">${esc(t('total'))}</td>${cells(pm.filter(x => x.s === 'M'))}${cells(pm.filter(x => x.s === 'E'))}</tr></tfoot></table></div>`;
    if (part === 'muster') return muster;
    const sb = (l, v, cls = '') => `<div class="${cls}"><span>${esc(l)}</span><b>${v}</b></div>`;
    return `<div class="billdoc bill">
      <div class="bill-head"><div class="bill-brand"><img src="icons/logo.png" alt=""><div><h3>${esc(data.dairy || t('app'))}</h3><span>${esc(t('milkBill'))}</span></div></div>
        <div class="r"><b>${esc(fday(c.from))} – ${esc(fdate(c.to))}</b><span>${esc(t('billDate'))}: ${esc(fdate(today()))}</span></div></div>
      <div class="bill-party"><span class="lbl">${esc(t('farmer'))}</span><b>${esc(f.code)} · ${esc(f.name)}</b><span>${esc([f.village, t(f.type || 'cow')].filter(Boolean).join(' · '))}</span></div>
      <div class="bill-sum">${sb(t('totalLitres'), qtyf(c.litres) + ' L')}${sb(t('milkAmt'), money(c.milk))}${sb(t('paid'), money(c.paid))}${sb(t(c.net < 0 ? 'farmerOwes' : 'netPayable'), money(Math.abs(num(c.net))), 'main')}</div>
      ${muster}
      <div class="bill-foot"><div>${pt.length ? `<table class="ded"><thead><tr><th>${esc(t('date'))}</th><th>${esc(t('note'))}</th><th class="r">${esc(t('amount'))}</th></tr></thead><tbody>${pt.map(x => `<tr><td class="nw">${esc(fday(x.d))}</td><td>${esc([t('s_' + x.t), x.n].filter(Boolean).join(' · '))}</td><td class="r">${x.t === 'bonus' ? '+' : '−'}${r2(x.a).toFixed(2)}</td></tr>`).join('')}</tbody></table>` : ''}</div>
        <dl class="kv"><dt>${esc(t('totalLitres'))}</dt><dd>${qtyf(c.litres)} L</dd><dt>${esc(t('milkAmt'))}</dt><dd>${money(c.milk)}</dd>
          ${num(c.bonus) ? `<dt>${esc(t('bonus'))}</dt><dd>${money(c.bonus)}</dd>` : ''}<dt>${esc(t('opening'))}</dt><dd>${money(c.opening)}</dd>
          ${c.cut != null ? `${num(c.cut) ? `<dt>${esc(t('s_advcut'))}</dt><dd>${money(-Math.abs(num(c.cut)))}</dd>` : ''}${num(c.fcut) ? `<dt>${esc(t('s_feedcut'))}</dt><dd>${money(-Math.abs(num(c.fcut)))}</dd>` : ''}${num(c.oded) ? `<dt>${esc(t('s_deduction'))}</dt><dd>${money(-Math.abs(num(c.oded)))}</dd>` : ''}` : `<dt>${esc(t('deductions'))}</dt><dd>${money(-Math.abs(num(c.ded)) || 0)}</dd>`}<dt>${esc(t('paid'))}</dt><dd>${money(-Math.abs(num(c.paid)) || 0)}</dd>
          <dt class="tot">${esc(t(c.net < 0 ? 'farmerOwes' : 'netPayable'))}</dt><dd class="tot">${money(Math.abs(c.net))}</dd></dl></div>
      <div class="bill-sign"><span>${esc(t('farmerSign'))}</span><span>${esc(t('dairySign'))}</span></div></div>`;
  }

  /** On-screen bill in the app's card layout; billHtml stays the printed copy. */
  function billView(c) {
    const f = data.farmer, pm = (data.milk || []).filter(x => x.d >= c.from && x.d <= c.to), pt = (data.txns || []).filter(x => x.d >= c.from && x.d <= c.to && x.t !== 'advance' && x.t !== 'feed');
    const rs0 = n => '₹' + Math.round(Math.abs(num(n))).toLocaleString('en-IN'), net = num(c.net), days = new Set(pm.map(x => x.d)).size;
    const ov = (icon, label, value, note) => `<div class="ov">${ic(icon)}<span class="l">${esc(label)}</span><b class="num">${value}</b>${note ? `<small>${esc(note)}</small>` : ''}</div>`;
    const row = (icon, label, val, cls = '') => `<li><span class="bvi${cls ? ' ' + cls : ''}">${ic(icon)}</span><span class="grow">${esc(label)}</span><b class="num${cls ? ' ' + cls : ''}">${val}</b></li>`;
    const st = net > 0 ? `<span class="badge line warn">${esc(t('due'))}</span>` : net < 0 ? `<span class="badge neg">${esc(t('farmerOwes'))}</span>` : `<span class="badge">${esc(t('paid'))}</span>`;
    return `<div class="bv">
      <div class="bv-top">${avatar(f)}<div class="grow"><b>${esc(f.name)}</b><small><span class="num">#${esc(f.code)}</span>${esc([data.dairy, f.village].filter(Boolean).map(x => ' · ' + x).join(''))}</small></div>${st}</div>
      <div class="bv-period">${ic('calendar-dots')}<span>${esc(fday(c.from))} – ${esc(fdate(c.to))}</span></div>
      <div class="sumboxes"><div class="sumbox main${net < 0 ? ' neg' : ''}"><b class="num">${money(Math.abs(net))}</b><span>${esc(t(net < 0 ? 'farmerOwes' : 'netPayable'))}</span></div>
        <div class="sumbox"><b class="num">${rs0(c.paid)}</b><span>${esc(t('paid'))}</span></div></div>
      <div class="ovgrid">${ov('droplet', t('totalMilk'), qtyf(c.litres) + ' L', `${days} ${t('daysPoured')}`)}${ov('indian-rupee', t('milkAmt'), rs0(c.milk), num(c.litres) ? `${t('avgRate')} ${money(num(c.milk) / num(c.litres))}` : '')}</div>
      <div class="sec-h"><h3>${esc(t('billBreakup'))}</h3></div>
      <div class="card flush"><ul class="bvlist">${row('droplet', t('milkAmt'), money(c.milk))}${num(c.bonus) ? row('trending-up', t('bonus'), '+' + money(c.bonus), 'pos') : ''}
        ${row('wallet', t('opening'), money(c.opening))}${c.cut != null ? `${num(c.cut) ? row('hand-coins', t('s_advcut'), '−' + money(Math.abs(num(c.cut))), 'neg') : ''}${num(c.fcut) ? row('leaf', t('s_feedcut'), '−' + money(Math.abs(num(c.fcut))), 'neg') : ''}${num(c.oded) ? row('scales', t('s_deduction'), '−' + money(Math.abs(num(c.oded))), 'neg') : ''}` : num(c.ded) ? row('scales', t('deductions'), '−' + money(Math.abs(num(c.ded))), 'neg') : ''}${row('circle-check', t('paid'), (num(c.paid) ? '−' : '') + money(Math.abs(num(c.paid))), 'neg')}
        <li class="tot"><span class="grow">${esc(t(net < 0 ? 'farmerOwes' : 'netPayable'))}</span><b class="num">${money(Math.abs(net))}</b></li></ul></div>
      ${pt.length ? `<div class="sec-h"><h3>${esc(t('billDeductions'))}</h3><span class="badge">${pt.length}</span></div><div class="card flush"><ul class="list">${pt.map(x => `<li><div class="grow"><b>${esc(t('s_' + x.t))}</b><small>${esc(fday(x.d))}${x.n ? ' · ' + esc(x.n) : ''}</small></div><div class="amt num${x.t === 'bonus' ? '' : ' neg'}">${x.t === 'bonus' ? '+' : '−'}${money(x.a)}</div></li>`).join('')}</ul></div>` : ''}
      <div class="sec-h"><h3>${esc(t('dailyMilk'))}</h3><span class="badge line">${esc(t('fat'))} ${wavg(pm, 'f') || '–'} · ${esc(t('snf'))} ${wavg(pm, 'n') || '–'}</span></div>
      <div class="card flush bvtable">${billHtml(c, 'muster')}</div></div>`;
  }

  const TABS = [['home', 'house', 'home'], ['milk', 'droplet', 'milkTab'], ['account', 'hand-coins', 'accountTab'], ['bills', 'receipt-text', 'bills'], ['more', 'dots-three', 'more']];
  const LIM = 25;
  const rs0 = n => (r2(num(n)) < 0 ? '−' : '') + '₹' + Math.round(Math.abs(num(n))).toLocaleString('en-IN');
  const ov = (icon, label, value, note = '') => `<div class="ov">${ic(icon)}<span class="l">${esc(label)}</span><b class="num${String(value).length > 9 ? ' sm' : ''}">${value}</b>${note ? `<small>${esc(note)}</small>` : ''}</div>`;
  const secH = (title, extra = '') => `<div class="sec-h"><h3>${esc(title)}</h3>${extra}</div>`;
  const moreBtn = n => n > ui.lim ? `<button class="btn showmore" data-act="more">${ic('chevron-down')}${esc(t('showMore'))} <span class="num">(${n - ui.lim})</span></button>` : '';
  const milkRow = x => `<li><span class="code">${ic(x.s === 'M' ? 'sun' : 'moon')}</span>
      <div class="grow"><b>${esc(fday(x.d))}</b><small class="num segs"><span><i>${esc(t('fat'))} ${esc(x.f || '–')}</i><i>${esc(t('snf'))} ${esc(x.n || '–')}</i><i>${money(x.r)}</i></span></small></div>
      <div class="amt"><span class="mpill${x.s === 'E' ? ' e' : ''} num">${qtyf(x.q)} L · ${esc(sess(x.s))}</span><small class="num">${money(x.a)}</small></div></li>`;
  const txnRow = x => `<li><span class="code">${ic(x.t === 'feed' || x.t === 'feedcut' ? 'leaf' : x.t === 'payment' ? 'wallet' : 'hand-coins')}</span><div class="grow"><b>${esc(t('s_' + x.t))}</b><small>${esc(fday(x.d))}${x.n ? ' · ' + esc(x.n) : ''}</small></div>
      <div class="amt num${x.t === 'bonus' ? ' pos' : x.t === 'advance' || x.t === 'feed' ? '' : ' neg'}">${x.t === 'bonus' ? '+' : x.t === 'advance' || x.t === 'feed' ? '' : '−'}${money(x.a)}</div></li>`;
  function billCard(c, i) {
    const tot = r2(num(c.net) + num(c.paid)), pct = tot > 0 ? Math.min(100, Math.round(num(c.paid) / tot * 100)) : 100;
    const badge = c.net < 0 ? `<span class="badge neg">${esc(t('farmerOwes'))}</span>` : c.net === 0 ? `<span class="badge">${esc(t('fullyPaid'))}</span>`
      : c.paid > 0 ? `<span class="badge warn">${esc(t('partPaid'))}</span>` : `<span class="badge line warn">${esc(t('due'))}</span>`;
    return `<li class="bcard"><div class="bc-top" data-act="bill" data-v="${i}"><div style="min-width:0"><b>${esc(fday(c.from))} – ${esc(fdate(c.to))}</b><small class="num">${qtyf(c.litres)} L · ${money(c.milk)}</small></div>${badge}</div>
      <div class="bc-cols"><div><span>${esc(t('totalBill'))}</span><b class="num">${rs0(tot)}</b></div><div><span>${esc(t('paid'))}</span><b class="num pos">${rs0(c.paid)}</b></div>
        <div><span>${esc(t(c.net < 0 ? 'farmerOwes' : 'due'))}</span><b class="num${c.net !== 0 ? ' neg' : ''}">${rs0(Math.abs(c.net))}</b></div></div>
      <div class="bc-barrow"><div class="bc-bar"><i style="width:${pct}%"></i></div><span class="num">${pct}% ${esc(t('pctPaid'))}</span></div>
      <div class="bc-acts one"><button class="btn" data-act="bill" data-v="${i}">${ic('receipt-text')}${esc(t('viewBill'))}</button></div></li>`;
  }

  function view() {
    const f = data.farmer, P = periods(), [from, to] = P[ui.fp] || P.thisCycle, bal = num(data.balance);
    const inP = x => x.d >= from && x.d <= to;
    const ms = (data.milk || []).filter(inP).slice().reverse(), ts = (data.txns || []).filter(inP).slice().reverse();
    const litres = sum(ms, 'q'), amt = sum(ms, 'a');
    const chip = k => `<button class="chip${ui.fp === k ? ' on' : ''}" data-act="fp" data-v="${k}">${esc(t(k))}</button>`;
    const chips = `<div class="chips">${chip('thisCycle')}${chip('lastCycle')}${chip('thisMonth')}${chip('last90')}</div>`;
    const upd = new Intl.DateTimeFormat(locale(), { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }).format(new Date(num(data.updated)));
    const off = offline ? `<div class="notice">${ic('cloud-off')}<span>${esc(t('syncOffline'))}</span></div>` : '';
    const sums = `<div class="sumboxes"><div class="sumbox main${bal < 0 ? ' neg' : ''}"><b class="num">${rs0(Math.abs(bal))}</b><span>${esc(t(bal < 0 ? 'youOwe' : 'toReceive'))}</span></div>
        <div class="sumbox"><b class="num">${rs0(data.advance)}</b><span>${esc(t('advLeft'))}</span></div>
        ${num(data.feedDue) > 0 ? `<div class="sumbox"><b class="num">${rs0(data.feedDue)}</b><span>${esc(t('feedLeft'))}</span></div>` : ''}</div>`;
    const tiles = list => { const l = sum(list, 'q'), a = sum(list, 'a'), fa = wavg(list, 'f'), sa = wavg(list, 'n');
      return `<div class="ovgrid">${ov('droplet', t('totalMilk'), qtyf(l) + ' L', `${list.length} ${t('milkEntries')}`)}${ov('indian-rupee', t('milkAmt'), rs0(a), l ? `${t('avgRate')} ${money(a / l)}` : '')}
        ${ov('calendar-dots', t('daysPoured'), new Set(list.map(x => x.d)).size)}${ov('flask', t('avgFat'), fa || '–', `${t('avgSnf')} ${sa || '–'}`)}</div>`; };
    const cycles = data.cycles || [];

    if (ui.tab === 'home') {
      const [cf, ct] = P.thisCycle, cyc = (data.milk || []).filter(x => x.d >= cf && x.d <= ct), recent = (data.milk || []).slice(-5).reverse();
      return `${off}
        <div class="phead">${avatar(f)}<div class="grow" style="min-width:0"><h2>${esc(t('hello'))}, ${esc(f.name)}</h2><small><span class="num">#${esc(f.code)}</span>${esc([t(f.type || 'cow'), f.village].filter(Boolean).map(x => ' · ' + x).join(''))}</small></div>
          <button class="btn btn-icon" data-act="refresh" aria-label="${esc(t('refresh'))}">${ic('refresh-cw')}</button></div>
        ${sums}${Pub.adsHtml('farmer')}<p class="upd">${ic('clock')}${esc(t('updatedAt'))}: ${esc(upd)}</p>
        ${secH(t('thisCycle'), `<span class="badge line">${esc(fday(cf))} – ${esc(fday(ct))}</span>`)}${tiles(cyc)}
        <div class="card"><div class="card-h"><h2>${esc(t('last14'))}</h2></div>${chart(data.milk || [])}</div>
        ${cycles.length ? `${secH(t('latestBill'), `<button class="linkbtn" data-act="tab" data-v="bills">${esc(t('seeAll'))}</button>`)}<div class="card flush"><ul class="list">${billCard(cycles[0], 0)}</ul></div>` : ''}
        ${secH(t('recent'), `<button class="linkbtn" data-act="tab" data-v="milk">${esc(t('seeAll'))}</button>`)}
        <div class="card flush">${recent.length ? `<ul class="list">${recent.map(milkRow).join('')}</ul>` : empty('milk', t('noEntries'))}</div>`;
    }
    if (ui.tab === 'milk') return `${off}${chips}${tiles(ms)}${secH(t('milkEntries'), `<span class="badge">${ms.length}</span>`)}
        <div class="card flush">${ms.length ? `<ul class="list">${ms.slice(0, ui.lim).map(milkRow).join('')}</ul>` : empty('milk', t('noEntries'))}</div>${moreBtn(ms.length)}`;
    if (ui.tab === 'account') return `${off}${sums}${chips}${secH(t('accountTab'), `<span class="badge">${ts.length}</span>`)}
        <div class="card flush">${ts.length ? `<ul class="list">${ts.slice(0, ui.lim).map(txnRow).join('')}</ul>` : empty('hand-coins', t('noEntries'))}</div>${moreBtn(ts.length)}`;
    if (ui.tab === 'bills') return `${off}${secH(t('bills'), `<span class="badge">${cycles.length}</span>`)}
        <div class="card flush">${cycles.length ? `<ul class="list">${cycles.slice(0, ui.lim).map(billCard).join('')}</ul>` : empty('receipt-text', t('noBills'))}</div>${moreBtn(cycles.length)}`;
    // more
    const opt = (v, l, cur) => `<option value="${v}"${cur === v ? ' selected' : ''}>${esc(l)}</option>`;
    return `${off}
      <div class="card"><div class="bv-top">${avatar(f)}<div class="grow"><b>${esc(f.name)}</b><small><span class="num">#${esc(f.code)}</span>${esc([t(f.type || 'cow'), f.village].filter(Boolean).map(x => ' · ' + x).join(''))}</small></div></div>
        <div class="bv-period">${ic('storefront')}<span>${esc(data.dairy || t('app'))}</span></div>
        <p class="upd">${ic('clock')}${esc(t('updatedAt'))}: ${esc(upd)}</p>
        <button class="btn btn-primary btn-lg" data-act="refresh">${ic('refresh-cw')}${esc(t('refresh'))}</button></div>
      <div class="card"><div class="card-h ich"><h2><span class="hic">${ic('sliders-horizontal')}</span>${esc(t('preferences'))}</h2></div>
        <div class="row2"><label>${esc(t('language'))}<select id="mLang">${Object.keys(I18N).map(k => opt(k, I18N[k]._name, lang())).join('')}</select></label>
          <label>${esc(t('theme'))}<select id="mTheme">${opt('auto', t('themeAuto'), st.theme || 'auto')}${opt('light', t('themeLight'), st.theme)}${opt('dark', t('themeDark'), st.theme)}</select></label></div></div>
      <div class="card"><div class="card-h ich"><h2><span class="hic">${ic('phone')}</span>${esc(t('haptics'))}</h2></div><label class="switchrow"><span><b>${esc(t('hapticsLabel'))}</b><small>${esc(t('hapticsNote'))}</small></span>
        <input type="checkbox" id="sHaptic" class="switch" role="switch"${hapticsOn() ? ' checked' : ''}></label></div>
      <div class="card"><div class="card-h ich"><h2><span class="hic">${ic('lock')}</span>${esc(t('trustSafe'))}</h2></div><p class="note">${esc(t('farmerReadOnly'))}</p>
        <button class="btn btn-danger" data-act="logout">${ic('log-out')}${esc(t('logout'))}</button></div>`;
  }

  function render() {
    document.documentElement.lang = lang();
    $('#logo').innerHTML = '<img src="icons/logo.png" alt="">'; $('#logo').classList.add('pic');
    const dark = applyTheme(), inApp = !!data;
    document.body.classList.toggle('solo', !inApp);
    document.body.classList.toggle('fapp', inApp);
    $('#nav').hidden = !inApp;
    $('#fLang').hidden = inApp; $('#themeBtn').hidden = !inApp; $('#sub').hidden = !inApp;
    $('#themeBtn').innerHTML = ic(dark ? 'sun' : 'moon');
    $('#sub').textContent = fdate(today());
    const tabLabel = (TABS.find(x => x[0] === ui.tab) || TABS[0])[2];
    $('#title').textContent = inApp && ui.tab !== 'home' ? t(tabLabel) : data?.dairy || t('app');
    if (inApp) $('#nav').innerHTML = `<div class="brand"><span class="logo pic"><img src="icons/logo.png" alt=""></span><b>${esc(data.dairy || t('app'))}</b></div>` +
      TABS.map(([k, icon, l]) => `<button data-act="tab" data-v="${k}" class="t-${k}${ui.tab === k ? ' on' : ''}"${ui.tab === k ? ' aria-current="page"' : ''}>${ic(icon)}<span>${esc(t(l))}</span></button>`).join('');
    document.title = data ? `${data.farmer.name} · ${data.dairy || t('app')}` : t('farmerLogin');
    $('#fLang').innerHTML = Object.keys(I18N).map(k => `<option value="${k}"${lang() === k ? ' selected' : ''}>${esc(I18N[k]._name)}</option>`).join('');
    let html;
    const trust = `<div class="trust"><span>${ic('cloud-off')}${esc(t('trustOffline'))}</span><span>${ic('lock')}${esc(t('trustSafe'))}</span><span>${ic('cow')}${esc(t('trustFarmer'))}</span></div>`;
    const card = (title, sub, inner) => `<div class="start fstart"><div class="start-card"><div class="brandrow"><img src="icons/logo.png" alt=""><span><b>${esc(t('app'))}</b><small>${esc(t('roleFarmer'))}</small></span></div>
        ${title ? `<h1 class="start-title">${esc(title)}</h1>` : ''}${sub ? `<p class="start-sub">${sub}</p>` : ''}${inner}</div></div>`;
    if (newLink) html = card(t('haveLink'), esc(t('replaceLogin')), `<div class="actions fill"><button class="btn btn-primary" data-act="newLinkYes">${esc(t('continue'))}</button><button class="btn" data-act="newLinkNo">${esc(t('cancel'))}</button></div>`);
    else if (data) {
      try { html = view(); }
      catch (err) {   // never a blank app: offer to load a fresh copy or sign out
        console.error(err);
        html = `<div class="narrow"><div class="card">${empty('circle-alert', t('errorGeneric'))}<div class="actions fill"><button class="btn btn-primary" data-act="refresh">${ic('refresh-cw')}${esc(t('refresh'))}</button><button class="btn" data-act="logout">${ic('log-out')}${esc(t('logout'))}</button></div></div></div>`;
      }
    }
    else if (!st.token && gUser && gEntries && gEntries.length > 1) html = card(t('chooseDairy'), '', `<ul class="list">${gEntries.map(x => `<li class="tap" data-act="gpick" data-v="${esc(x.k)}"><span class="stat-ic">${ic('storefront')}</span><div class="grow"><b>${esc(x.dairy || t('app'))}</b><small>#${esc(x.farmer.code)} · ${esc(x.farmer.name)}</small></div>${ic('chevron-right', 'chev')}</li>`).join('')}</ul>`);
    else if (!st.token && gUser && !data && !ui.busy) html = card(t(ui.err || 'noGmailData'), `<b class="ink">${esc(gUser.email || '')}</b>`, `<p class="note center">${esc(t('noGmailHelp'))}</p>
        <div class="actions fill"><button class="btn btn-primary" data-act="gload">${ic('refresh-cw')}${esc(t('refresh'))}</button><button class="btn" data-act="logout">${ic('log-out')}${esc(t('logout'))}</button></div>`);
    else if (!data && ui.busy) html = card('', '', empty('refresh-cw', t('syncing')));
    else if (!st.token && !ui.linkMode) html = `<div class="start fstart"><div class="start-card"><div class="brandrow"><img src="icons/logo.png" alt=""><span><b>${esc(t('app'))}</b><small>${esc(t('roleFarmer'))}</small></span></div>
        <img class="hero-pic" src="icons/icon-512.png" alt="">
        <h1 class="start-title">${esc(t('welcome'))}</h1><p class="start-sub">${esc(t('farmerSignIn'))}</p>
        ${fa ? `<button class="btn btn-lg gbtn" data-act="google">${G_LOGO}${esc(t('withGoogle'))}</button>` : ''}
        ${ui.err ? `<div class="notice">${ic('triangle-alert')}<span>${esc(t(ui.err))}${ui.err === 'authFail' && ui.errCode ? ` (${esc(ui.errCode)})` : ''}</span></div>` : ''}
        <button class="btn btn-lg" data-act="linkMode">${ic('key')}${esc(t('haveLink'))}</button>
        <div class="start-links"><a class="linkbtn" href="index.html#choose">${ic('storefront')}${esc(t('imDairy'))}</a></div>${trust}</div></div>`;
    else if (!st.token) html = card(t('haveLink'), esc(t('noLink')), `
        <form id="linkForm" novalidate><label class="field">${esc(t('pasteLink'))}<input id="link" autocomplete="off" autocapitalize="none" spellcheck="false" placeholder="https://…/farmer.html#…"></label>
        ${ui.err ? `<div class="notice">${ic('triangle-alert')}<span>${esc(t(ui.err))}${ui.err === 'authFail' && ui.errCode ? ` (${esc(ui.errCode)})` : ''}</span></div>` : ''}
        <button class="btn btn-primary btn-lg">${esc(t('continue'))}</button>
        <div class="actions fill"><button type="button" class="btn" data-act="linkBack">${ic('arrow-left')}${esc(t('back'))}</button></div></form>${trust}`);
    else if (!data) html = card(t('pin'), esc(t('enterPin')), `
        <form id="pinForm" novalidate><label class="field">${esc(t('pin'))}<input id="pin" class="big" type="password" inputmode="numeric" autocomplete="off" maxlength="8"></label>
        ${ui.err ? `<div class="notice">${ic('triangle-alert')}<span>${esc(t(ui.err))}${ui.err === 'authFail' && ui.errCode ? ` (${esc(ui.errCode)})` : ''}</span></div>` : ''}
        <button class="btn btn-primary btn-lg"${ui.busy ? ' disabled' : ''}>${esc(t(ui.busy ? 'syncing' : 'open'))}</button>
        <div class="actions fill"><button type="button" class="btn" data-act="forget">${esc(t('otherLink'))}</button></div></form>${trust}`);
    else html = view();
    // A redraw that happens in the background (sign-in waking up, a notice arriving) must not wipe what is being typed.
    const typed = dropTyped ? [] : [...$('#view').querySelectorAll('input[id]:not([type=checkbox])')].map(i => [i.id, i.value, document.activeElement === i]);
    dropTyped = false;
    $('#view').innerHTML = `<div class="narrow">${html}</div>`;
    for (const [id, v, focus] of typed) { const i = document.getElementById(id); if (i && v && !i.value) { i.value = v; if (focus) { try { i.focus(); } catch (e) { /* ignore */ } } } }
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
  document.addEventListener('change', e => {
    const id = e.target.id;
    if (id === 'fLang' || id === 'mLang') { st.lang = e.target.value; keep(); render(); }
    else if (id === 'mTheme') { st.theme = e.target.value; keep(); render(); }
    else if (id === 'sHaptic') { try { localStorage.setItem(HAPTIC_KEY, e.target.checked ? 'on' : 'off'); } catch (er) { /* private mode */ } if (e.target.checked) buzz('ok'); }
  });
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => render());
  document.addEventListener('click', e => {
    const el = e.target.closest('[data-act]'); if (!el) return;
    buzz('tap');
    const a = el.dataset.act, v = el.dataset.v, d = $('#dlg');
    if (a === 'fp') { ui.fp = v; ui.lim = LIM; render(); }
    else if (a === 'tab') goTab(v);
    else if (a === 'more') { const y = window.scrollY; ui.lim += LIM; render(); window.scrollTo(0, y); }
    else if (a === 'theme') { st.theme = applyTheme() ? 'light' : 'dark'; keep(); render(); }
    else if (a === 'refresh') { if (st.mode === 'google' && gUser) loadGoogle(); else load(st.pin); }
    else if (a === 'logout') { if (fa && gUser) fa.signOut(); st = { lang: st.lang, theme: st.theme }; data = null; gEntries = null; ui.linkMode = false; ui.tab = 'home'; keep(); render(); window.scrollTo(0, 0); }
    else if (a === 'google') { ui.err = ''; googleIn(); }
    else if (a === 'gload') loadGoogle();
    else if (a === 'gpick') { const x = (gEntries || []).find(e => e.k === v); if (x) { data = x; st.mode = 'google'; st.gpick = x.k; st.cache = x; keep(); render(); } }
    else if (a === 'linkMode') { ui.linkMode = true; ui.err = ''; render(); }
    else if (a === 'linkBack') { ui.linkMode = false; ui.err = ''; render(); }
    else if (a === 'newLinkYes') { if (fa && gUser) fa.signOut(); st = { token: newLink, lang: st.lang, theme: st.theme }; newLink = ''; data = null; gEntries = null; ui.err = ''; keep(); render(); }
    else if (a === 'newLinkNo') { newLink = ''; try { history.replaceState(history.state, '', location.pathname); } catch (er) { /* ignore */ } render(); }
    else if (a === 'forget') { st = { lang: st.lang }; data = null; ui.err = ''; keep(); render(); }
    else if (a === 'bill') {
      const c = data.cycles[+v], html = billHtml(c);
      $('#dlgBody').innerHTML = `<div class="sheet-h"><h2>${esc(t('bill'))}</h2><button class="btn btn-icon" data-act="close" aria-label="${esc(t('close'))}">${ic('x')}</button></div>${billView(c)}
        <div class="bvacts"><button class="btn btn-primary" data-act="print">${ic('printer')}${esc(t('print'))}</button></div>`;
      $('#print').innerHTML = html; d.showModal(); d.scrollTop = 0;
    }
    else if (a === 'close') d.close();
    else if (a === 'print') { if (window.MilkNative) window.MilkNative.print(); else window.print(); }
  });
  $('#dlg').addEventListener('click', e => { if (e.target === e.currentTarget) e.currentTarget.close(); });
  // Screen history: Back returns to the tab you came from (restoring scroll), and leaves the app only from Home.
  const NAV = []; let skipPop = 0;
  const anim = dir => { const vw = $('#view'); if (!vw || matchMedia('(prefers-reduced-motion: reduce)').matches) return; vw.classList.remove('pg-fwd', 'pg-back'); void vw.offsetWidth; vw.classList.add('pg-' + dir); };
  function goTab(v) {
    if (v === ui.tab) { window.scrollTo(0, 0); return; }
    const top = NAV[NAV.length - 1];
    if (top && top.tab === v) return navBack(true);          // going to where we just came from: same as Back
    NAV.push({ tab: ui.tab, y: window.scrollY }); if (NAV.length > 30) NAV.shift();
    try { history.pushState({ milk: 1 }, ''); } catch (e) { /* ignore */ }
    ui.tab = v; ui.lim = LIM; render(); window.scrollTo(0, 0); anim('fwd');
  }
  function navBack(fromArrow) {
    const s = NAV.pop(); if (!s) return false;
    if (fromArrow) { try { skipPop++; history.back(); } catch (e) { skipPop = 0; } }
    ui.tab = s.tab; ui.lim = LIM; render(); anim('back');
    requestAnimationFrame(() => window.scrollTo(0, s.y || 0));
    return true;
  }
  const backStep = () => {
    const d = $('#dlg'); if (d.open) { d.close(); return 'dlg'; }
    if (!data && ui.linkMode) { ui.linkMode = false; ui.err = ''; render(); return 'dlg'; }
    if (data && navBack()) return true;
    if (data && ui.tab !== 'home') { NAV.length = 0; ui.tab = 'home'; render(); window.scrollTo(0, 0); anim('back'); return true; }
    return false;
  };
  window.milkBack = () => !!backStep();
  window.addEventListener('popstate', () => {
    if (skipPop) { skipPop--; return; }
    if (backStep() === 'dlg') { try { history.pushState({ milk: 1 }, ''); } catch (e) { /* ignore */ } }
  });

  const G_LOGO = '<svg class="glogo" viewBox="0 0 48 48" aria-hidden="true"><path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"/><path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"/><path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"/><path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"/></svg>';
  initAuth();
  if (st.mode === 'google' && st.cache) data = tidy(st.cache);
  render();
  if (st.mode !== 'google' && st.token && st.pin) load(st.pin);
  Pub.start(() => ({ role: 'farmer' }), () => { if (data && ui.tab === 'home' && !$('#dlg').open) render(); });
  if ('serviceWorker' in navigator && location.protocol.startsWith('http')) navigator.serviceWorker.register('sw.js').catch(() => {});
})();
