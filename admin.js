/* My Dairy owner panel: who is using the app, what they do, their plans and codes, ads and notices.
   Only Google accounts listed under /admins in the database can read or change anything here;
   the database rules check that on every request, so this page holds no secrets of its own. */
(() => {
  'use strict';
  const cfg = typeof SYNC_CONFIG !== 'undefined' ? SYNC_CONFIG : {};
  const ICON_SET = typeof ICONS !== 'undefined' ? ICONS : {};
  const BASE = String(cfg.databaseURL || '').replace(/\/$/, '');
  const DAY = 864e5, TRIAL = 7 * DAY, MONTH = 30 * DAY, LIVE = 10 * 60e3;
  const $ = s => document.querySelector(s);
  const h = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const EXTRA = {
    mobile: '<path d="M176,16H80A24,24,0,0,0,56,40V216a24,24,0,0,0,24,24h96a24,24,0,0,0,24-24V40A24,24,0,0,0,176,16Zm8,200a8,8,0,0,1-8,8H80a8,8,0,0,1-8-8V40a8,8,0,0,1,8-8h96a8,8,0,0,1,8,8Zm-44-20a12,12,0,1,1-12-12A12,12,0,0,1,140,196Z"/>',
    desktop: '<path d="M208,40H48A24,24,0,0,0,24,64V176a24,24,0,0,0,24,24h72v16H96a8,8,0,0,0,0,16h64a8,8,0,0,0,0-16H136V200h72a24,24,0,0,0,24-24V64A24,24,0,0,0,208,40Zm8,136a8,8,0,0,1-8,8H48a8,8,0,0,1-8-8V64a8,8,0,0,1,8-8H208a8,8,0,0,1,8,8Z"/>',
    dot: '<path d="M128,96a32,32,0,1,0,32,32A32,32,0,0,0,128,96Z"/>'
  };
  const ALIAS = { 'arrows-clockwise': 'refresh-cw', 'clock-counter-clockwise': 'history', 'device-mobile': 'mobile', 'download-simple': 'download', eye: 'search',
    'note-pencil': 'notebook', 'paper-plane-tilt': 'send', 'plus-circle': 'plus', 'seal-check': 'circle-check', 'shield-check': 'lock', stack: 'key', globe: 'cloud',
    'pencil-simple': 'pencil', trash: 'x', 'arrow-counter-clockwise': 'history', gear: 'settings', pulse: 'trending-up', 'calendar-check': 'calendar', hourglass: 'clock',
    warning: 'triangle-alert', 'cursor-click': 'megaphone', 'google-logo': '' };
  const ic = n => { const k = ALIAS[n] ?? n, p = EXTRA[k] || ICON_SET[k]; return p ? `<svg class="ic" viewBox="0 0 256 256" aria-hidden="true">${p}</svg>` : ''; };
  const keyOf = email => String(email || '').toLowerCase().replace(/\./g, ',');
  const fmtDate = t => t ? new Date(t).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : '—';
  const fmtTime = t => t ? new Date(t).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) : '—';
  const ago = t => {
    if (!t) return 'never';
    const s = (Date.now() - t) / 1000;
    if (s < 60) return 'just now';
    if (s < 3600) return Math.floor(s / 60) + ' min ago';
    if (s < 86400) return Math.floor(s / 3600) + ' h ago';
    if (s < 30 * 86400) return Math.floor(s / 86400) + ' d ago';
    return fmtDate(t);
  };
  const codeShow = c => String(c).replace(/^(MD\d\d)(\w{4})(\w{4})$/, '$1-$2-$3');
  const isoDay = t => { const d = new Date(t); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

  let fa = null, user = null;
  const S = {
    view: 'overview', profiles: {}, subs: {}, coupons: {}, pub: {}, hbstats: {}, admins: {}, notes: {},
    filter: 'all', q: '', codeFilter: 'unused', codeQ: '', open: null, logMonths: [], logMonth: '', log: null, logQ: '', loadedAt: 0
  };

  /* ---------- database (REST, with the signed-in admin's token) ---------- */
  async function api(path, opt = {}, extra = '') {
    const tok = await user.getIdToken();
    const res = await fetch(`${BASE}/${path}.json?${cfg.dbQuery || ''}${extra}auth=${encodeURIComponent(tok)}`, {
      method: opt.method || 'GET', body: opt.body === undefined ? undefined : JSON.stringify(opt.body)
    });
    const j = await res.json().catch(() => null);
    if (!res.ok) { const e = new Error((j && j.error) || 'HTTP ' + res.status); e.status = res.status; throw e; }
    return j;
  }
  async function loadAll() {
    const [profiles, subs, coupons, pub, hbstats, admins, notes] = await Promise.all(
      ['profiles', 'subs', 'coupons', 'pub', 'hbstats', 'admins', 'adminNotes'].map(p => api(p).catch(() => null)));
    Object.assign(S, { profiles: profiles || {}, subs: subs || {}, coupons: coupons || {}, pub: pub || {}, hbstats: hbstats || {}, admins: admins || {}, notes: notes || {}, loadedAt: Date.now() });
  }

  /* ---------- who is who ---------- */
  function planOf(uid) {
    const p = S.subs[uid] || {}, now = Date.now();
    const trial = +p.trial || 0, until = +p.until || 0;
    if (!trial && !until) return { key: 'none', label: 'Not started', cls: '', end: 0 };
    if (trial === 1 && until <= 1) return { key: 'blocked', label: 'View-only (stopped)', cls: 'bad', end: 0, trial, until };
    const tEnd = trial > 1 ? trial + TRIAL : 0, end = Math.max(tEnd, until);
    if (until > now) return { key: 'paid', label: 'Paid', cls: 'good', end, trial, until };
    if (tEnd > now) return { key: 'trial', label: 'Free trial', cls: 'info', end, trial, until };
    return { key: 'expired', label: 'Expired', cls: 'warn', end, trial, until };
  }
  function dairies() {
    const ids = new Set([...Object.keys(S.profiles), ...Object.keys(S.subs)]);
    return [...ids].map(uid => {
      const raw = S.profiles[uid], p = raw && typeof raw === 'object' ? raw : {};
      const txt = k => (typeof p[k] === 'string' || typeof p[k] === 'number' ? String(p[k]) : '');
      return { ...p, uid, name: txt('name'), email: txt('email'), dev: txt('dev'), ver: txt('ver'), lastEntry: txt('lastEntry'), farmers: Number.isFinite(+p.farmers) ? +p.farmers : null, milk: Number.isFinite(+p.milk) ? +p.milk : null,
        seen: +p.seen || 0, plan: planOf(uid), devs: p.devs && typeof p.devs === 'object' ? p.devs : {}, live: Date.now() - (+p.seen || 0) < LIVE };
    }).sort((a, b) => b.seen - a.seen);
  }
  const nameOf = uid => { uid = String(uid || ''); const p = S.profiles[uid]; return p && typeof p === 'object' ? String(p.name || p.email || uid.slice(0, 8)) : uid ? uid.slice(0, 8) + '…' : '—'; };
  const okUid = uid => typeof uid === 'string' && /^[A-Za-z0-9:_-]{1,128}$/.test(uid);
  const platIcon = p => p === 'android' ? 'device-mobile' : p === 'windows' ? 'desktop' : 'globe';

  /* ---------- small UI helpers ---------- */
  let toastT = 0;
  function toast(msg, bad = false) {
    const t = $('#toast'); t.textContent = msg; t.className = 'on' + (bad ? ' bad' : '');
    clearTimeout(toastT); toastT = setTimeout(() => { t.className = ''; }, 2800);
  }
  function ask(title, text, ok = 'Yes', danger = false) {
    return new Promise(res => {
      const d = $('#dlg');
      d.innerHTML = `<h2>${h(title)}</h2><p>${h(text)}</p><div class="btns"><button class="btn" data-x="0">Cancel</button><button class="btn ${danger ? 'bad' : 'pri'}" data-x="1">${h(ok)}</button></div>`;
      d.onclick = e => { const b = e.target.closest('[data-x]'); if (b) { d.close(); res(b.dataset.x === '1'); } };
      d.oncancel = () => res(false);
      d.showModal();
    });
  }
  function showDialog(html) { const d = $('#dlg'); d.innerHTML = html; d.onclick = e => { if (e.target.closest('[data-close]')) d.close(); }; d.oncancel = null; d.showModal(); return d; }
  async function act(fn, okMsg) {
    try { await fn(); if (okMsg) toast(okMsg); await loadAll(); render(); }
    catch (e) { toast(/permission/i.test(e.message) ? 'Not allowed: is this account an admin?' : 'Could not save: ' + e.message, true); }
  }
  function download(name, text, type = 'text/csv') {
    const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], { type })); a.download = name; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }
  const cell = v => { const x = String(v ?? ''); return typeof v === 'string' && /^[=+\-@\t\r]/.test(x) && !/^[+-]?\d+(\.\d+)?$/.test(x) ? "'" + x : x; };
  const csv = rows => rows.map(r => r.map(v => { const x = cell(v); return /[",\n]/.test(x) ? `"${x.replace(/"/g, '""')}"` : x; }).join(',')).join('\n');

  /* ---------- sign in ---------- */
  function loginView(msg = '') {
    $('#app').innerHTML = `<div class="login"><div class="card">
      <img src="icons/icon-192.png" alt=""><h1>My Dairy admin</h1><p class="note">Only for the app owner. Sign in with your admin Google account.</p>
      ${msg ? `<p class="note" style="color:var(--bad);margin-top:10px">${h(msg)}</p>` : ''}
      <div class="form"><button class="btn pri" data-act="google">${ic('google-logo')}Continue with Google</button></div></div></div>`;
  }
  async function google() {
    const p = new firebase.auth.GoogleAuthProvider();
    p.setCustomParameters({ prompt: 'select_account' });
    try { await fa.signInWithPopup(p); }
    catch (e) { if (e && /popup/.test(e.code || '')) return fa.signInWithRedirect(p); if (e && e.code !== 'auth/cancelled-popup-request') loginView('Sign-in failed: ' + (e.message || e.code)); }
  }
  async function onUser(u) {
    user = u;
    if (!u) return loginView();
    $('#app').innerHTML = '<div class="boot">Checking access…</div>';
    try { await api('admins/' + keyOf(u.email)); }
    catch (e) { return loginView(`${u.email} is not an admin of this app.`); }
    await loadAll();
    render();
  }

  /* ---------- layout ---------- */
  const NAV = [['overview', 'house', 'Overview'], ['dairies', 'users', 'Dairies'], ['activity', 'clock-counter-clockwise', 'Activity'],
    ['codes', 'key', 'Plans & codes'], ['ads', 'megaphone', 'Ads'], ['notices', 'bell', 'Notifications'], ['admins', 'shield-check', 'Admins']];
  function render() {
    const list = dairies(), live = list.filter(d => d.live).length;
    const counts = { dairies: list.length, codes: Object.values(S.coupons).filter(c => !c.usedBy).length, ads: Object.keys((S.pub.ads || {}).list || {}).length, notices: Object.keys(S.pub.notices || {}).length };
    const title = NAV.find(n => n[0] === S.view)[2];
    $('#app').innerHTML = `<div class="shell"><aside class="side">
      <div class="brand"><img src="icons/icon-192.png" alt=""><div><b>My Dairy</b><small>Admin panel</small></div></div>
      ${NAV.map(([k, i, l]) => `<button class="nav${S.view === k ? ' on' : ''}" data-act="view" data-v="${k}">${ic(i)}${l}${counts[k] != null ? `<span class="cnt">${counts[k]}</span>` : ''}</button>`).join('')}
      <div class="who">${h(user.email)}<br><button class="btn sm" data-act="signout">Sign out</button></div></aside>
      <main><div class="top"><h1>${title}</h1><span class="sp"></span>
        <small><span class="dot${live ? ' live' : ''}"></span> ${live} using now · updated ${ago(S.loadedAt)}</small>
        <button class="btn sm" data-act="refresh">${ic('arrows-clockwise')}Refresh</button></div>
        ${VIEWS[S.view]()}</main></div>
      ${S.open ? drawer() : ''}`;
  }

  /* ---------- overview ---------- */
  function kpi(icon, label, value, cls = '', go = '', filter = '') {
    return `<button class="kpi" data-act="go" data-v="${go}" data-f="${filter}"><span class="k-ic ${cls}">${ic(icon)}</span><div><span>${h(label)}</span><b class="num">${h(value)}</b></div></button>`;
  }
  function feed(items, withName = true) {
    if (!items.length) return '<div class="empty">No activity yet.</div>';
    const icn = { add: 'plus', edit: 'pencil-simple', delete: 'trash', restore: 'arrow-counter-clockwise', settings: 'gear', sync: 'cloud' };
    return `<ul class="feed">${items.map(e => `<li><span class="f-ic ${h(e.act)}">${ic(icn[e.act] || 'dot')}</span><div>
      ${withName ? `<b>${h(nameOf(e.uid))}</b>` : ''}<p>${h(e.text)}</p>
      <small>${fmtTime(e.t)}${e.who ? ' · ' + h(e.who) : ''}${e.dev ? ' · ' + h(e.dev) : ''}</small></div></li>`).join('')}</ul>`;
  }
  function allRecent() {
    const out = [];
    for (const [uid, p] of Object.entries(S.profiles)) for (const e of Object.values((p && p.recent) || {})) if (e && typeof e === 'object' && e.t) out.push({ ...e, uid });
    return out.sort((a, b) => b.t - a.t);
  }
  function split(map) {
    const tot = Object.values(map).reduce((a, b) => a + b, 0) || 1;
    return Object.entries(map).sort((a, b) => b[1] - a[1]).map(([k, v]) => `<div style="margin:8px 0">
      <div style="display:flex;justify-content:space-between;font-size:14px"><span>${h(k)}</span><b class="num">${v}</b></div>
      <div style="height:8px;border-radius:9px;background:var(--sunken);overflow:hidden;margin-top:4px"><div style="width:${Math.round(v / tot * 100)}%;height:100%;background:var(--accent)"></div></div></div>`).join('') || '<p class="note">No data yet.</p>';
  }
  const VIEWS = {};
  VIEWS.overview = () => {
    const list = dairies(), now = Date.now(), midnight = new Date().setHours(0, 0, 0, 0);
    const by = k => list.filter(d => d.plan.key === k).length;
    const plat = {}, vers = {};
    for (const d of list) {
      for (const v of Object.values(d.devs)) if (v && typeof v === 'object' && now - (+v.seen || 0) < 30 * DAY) { const k = v.plat === 'android' ? 'Android app' : v.plat === 'windows' ? 'Windows app' : 'Website'; plat[k] = (plat[k] || 0) + 1; }
      if (d.ver && now - d.seen < 30 * DAY) vers['Version ' + d.ver] = (vers['Version ' + d.ver] || 0) + 1;
    }
    const clicks = Object.values(S.hbstats).reduce((a, x) => a + (+(x && x.clicks) || 0), 0);
    const newest = [...list].filter(d => d.plan.trial > 1).sort((a, b) => b.plan.trial - a.plan.trial).slice(0, 6);
    return `<div class="kpis">
        ${kpi('users', 'Dairies', list.length, '', 'dairies', 'all')}
        ${kpi('pulse', 'Using now', list.filter(d => d.live).length, '', 'dairies', 'live')}
        ${kpi('calendar-check', 'Used today', list.filter(d => d.seen >= midnight).length, 'info', 'dairies', 'today')}
        ${kpi('calendar-dots', 'Used in 7 days', list.filter(d => now - d.seen < 7 * DAY).length, 'info', 'dairies', 'week')}
      </div><div class="kpis">
        ${kpi('hourglass', 'On free trial', by('trial'), 'info', 'dairies', 'trial')}
        ${kpi('seal-check', 'Paid', by('paid'), '', 'dairies', 'paid')}
        ${kpi('warning', 'Expired', by('expired') + by('blocked'), 'warn', 'dairies', 'expired')}
        ${kpi('cursor-click', 'Ad clicks', clicks, '', 'ads', '')}
      </div>
      <div class="grid g2"><div class="card"><h2>${ic('clock-counter-clockwise')}Latest activity<span class="sp"></span><button class="btn sm" data-act="view" data-v="activity">See all</button></h2>${feed(allRecent().slice(0, 12))}</div>
      <div><div class="card"><h2>${ic('device-mobile')}Where they use it <small class="note">(last 30 days)</small></h2>${split(plat)}</div>
        <div class="card"><h2>${ic('arrows-clockwise')}App versions in use</h2>${split(vers)}<p class="note">New website versions reach everyone the next time they open the app. No reinstall needed.</p></div>
        <div class="card flush"><h2 style="padding:16px 18px 0">${ic('user-plus')}Newest dairies</h2>${newest.length ? `<table class="tbl"><tbody>${newest.map(d => `<tr class="tap" data-act="open" data-v="${h(d.uid)}"><td><b>${h(d.name || 'No name')}</b><small>${h(d.email || '')}</small></td><td class="r"><small>Joined ${fmtDate(d.plan.trial)}</small></td></tr>`).join('')}</tbody></table>` : '<div class="empty">None yet.</div>'}</div>
      </div></div>`;
  };

  /* ---------- dairies ---------- */
  const FILTERS = [['all', 'All'], ['live', 'Using now'], ['today', 'Today'], ['week', '7 days'], ['trial', 'Trial'], ['paid', 'Paid'], ['expired', 'Expired'], ['ending', 'Ending in 7 days']];
  function filtered() {
    const now = Date.now(), midnight = new Date().setHours(0, 0, 0, 0), q = S.q.trim().toLowerCase();
    return dairies().filter(d => {
      const f = S.filter;
      if (f === 'live' && !d.live) return false;
      if (f === 'today' && d.seen < midnight) return false;
      if (f === 'week' && now - d.seen >= 7 * DAY) return false;
      if (['trial', 'paid'].includes(f) && d.plan.key !== f) return false;
      if (f === 'expired' && !['expired', 'blocked'].includes(d.plan.key)) return false;
      if (f === 'ending' && !(d.plan.end > now && d.plan.end - now < 7 * DAY)) return false;
      return !q || [d.name, d.email, d.uid, d.dev].some(v => String(v || '').toLowerCase().includes(q));
    });
  }
  VIEWS.dairies = () => {
    const list = filtered();
    return `<div class="tools"><input type="search" class="search" id="q" placeholder="Search name, email or account id" value="${h(S.q)}">
        <button class="btn" data-act="exportDairies">${ic('download-simple')}Export CSV</button></div>
      <div class="chips">${FILTERS.map(([k, l]) => `<button class="chip${S.filter === k ? ' on' : ''}" data-act="filter" data-v="${k}">${l}</button>`).join('')}</div>
      <div class="card flush"><div class="tblwrap">${list.length ? `<table class="tbl"><thead><tr><th>Dairy</th><th>Plan</th><th class="r">Farmers</th><th class="r">Entries</th><th>Last used</th><th>Device</th></tr></thead><tbody>
      ${list.map(d => `<tr class="tap" data-act="open" data-v="${h(d.uid)}">
        <td><b>${h(d.name || 'No name yet')}</b><small>${h(d.email || d.uid)}</small></td>
        <td><span class="badge ${d.plan.cls}">${d.plan.label}</span><small>${d.plan.end ? (d.plan.end > Date.now() ? 'till ' : 'ended ') + fmtDate(d.plan.end) : ''}</small></td>
        <td class="r num">${h(d.farmers ?? '—')}</td><td class="r num">${h(d.milk ?? '—')}</td>
        <td><span class="dot${d.live ? ' live' : ''}"></span> ${ago(d.seen)}</td>
        <td><small>${ic(platIcon(d.plat))} ${h(d.dev || '—')}${d.ver ? ' · v' + h(d.ver) : ''}</small></td></tr>`).join('')}
      </tbody></table>` : '<div class="empty">No dairies match.</div>'}</div></div>`;
  };

  /* ---------- one dairy (side drawer) ---------- */
  function drawer() {
    const uid = S.open, p = dairies().find(d => d.uid === uid) || { uid, devs: {} }, s = S.subs[uid] || {}, pl = planOf(uid), now = Date.now();
    const devs = Object.values(p.devs || {}).filter(d => d && typeof d === 'object').sort((a, b) => (b.seen || 0) - (a.seen || 0));
    const codes = Object.entries(s.codes || {});
    const log = S.log ? S.log.filter(e => !S.logQ || String(e.text).toLowerCase().includes(S.logQ.toLowerCase())) : null;
    return `<div class="scrim" data-act="close"></div><aside class="drawer">
      <div class="dh"><div style="flex:1;min-width:0"><h2>${h(p.name || 'No name yet')}</h2><small>${h(p.email || '')}</small><small class="num">ID: ${h(uid)}</small></div>
        <button class="btn sm" data-act="close" aria-label="Close">${ic('x')}</button></div>
      <div class="card"><h2>${ic('seal-check')}Plan <span class="badge ${pl.cls}">${pl.label}</span></h2>
        <dl class="kv"><dt>Trial started</dt><dd>${pl.trial > 1 ? fmtDate(pl.trial) : '—'}</dd>
          <dt>Paid until</dt><dd>${pl.until > 1 ? fmtDate(pl.until) : '—'}</dd>
          <dt>Can edit until</dt><dd>${pl.end ? fmtDate(pl.end) + (pl.end > now ? ` (${Math.ceil((pl.end - now) / DAY)} days left)` : ' (ended)') : '—'}</dd>
          <dt>Codes used</dt><dd>${codes.length ? codes.map(([c, t]) => `${codeShow(c)} <small class="note">${fmtDate(t)}</small>`).join('<br>') : 'None'}</dd></dl>
        <p class="note" style="margin:14px 0 8px">Add time (counts from the later of today and the current end date):</p>
        <div class="btns">${[1, 3, 6, 12].map(m => `<button class="btn sm" data-act="addTime" data-v="${m}">+${m} month${m > 1 ? 's' : ''}</button>`).join('')}</div>
        <div class="tools" style="margin:12px 0 0"><label class="f" style="flex:1">Set end date<input type="date" id="endDate" value="${pl.until > now ? isoDay(pl.until) : ''}"></label>
          <button class="btn sm" data-act="setEnd" style="align-self:flex-end">Save date</button></div>
        <div class="btns" style="margin-top:12px"><button class="btn sm bad" data-act="block">${ic('lock')}Stop now (view-only)</button>
          <button class="btn sm" data-act="noticeTo">${ic('bell')}Send a notification</button></div></div>
      <div class="card"><h2>${ic('info')}Account</h2><dl class="kv">
        <dt>Last used</dt><dd>${fmtTime(p.seen)} (${ago(p.seen)})</dd><dt>Farmers</dt><dd>${h(p.farmers ?? '—')}</dd>
        <dt>Milk entries</dt><dd>${h(p.milk ?? '—')}</dd><dt>Last entry</dt><dd>${h(p.lastEntry || '—')}</dd>
        <dt>Language</dt><dd>${h(p.lang || '—')}</dd><dt>App version</dt><dd>${h(p.ver || '—')}</dd></dl></div>
      <div class="card"><h2>${ic('device-mobile')}Devices</h2>${devs.length ? `<ul class="feed">${devs.map(d => `<li><span class="f-ic">${ic(platIcon(d.plat))}</span><div><b>${h(d.name || 'Device')}</b><small>${h(d.plat || '')} · v${h(d.ver || '?')} · ${ago(d.seen)}</small></div></li>`).join('')}</ul>` : '<p class="note">No devices reported yet.</p>'}</div>
      <div class="card"><h2>${ic('note-pencil')}Private note</h2><textarea id="note" placeholder="Only admins see this. Payment received, phone number, anything.">${h(S.notes[uid] || '')}</textarea>
        <div class="btns" style="margin-top:8px"><button class="btn sm pri" data-act="saveNote">Save note</button></div></div>
      <div class="card"><h2>${ic('clock-counter-clockwise')}Full edit history</h2>
        <div class="tools"><select id="logMonth">${S.logMonths.length ? S.logMonths.map(m => `<option${m === S.logMonth ? ' selected' : ''}>${h(m)}</option>`).join('') : '<option>No history in the cloud</option>'}</select>
          <input type="search" class="search" id="logQ" placeholder="Search this month" value="${h(S.logQ)}"></div>
        ${log == null ? '<p class="note">Loading…</p>' : feed(log.slice(0, 400), false)}
        ${log && log.length > 400 ? `<p class="note">Showing the newest 400 of ${log.length}. Search to narrow down.</p>` : ''}</div>
    </aside>`;
  }
  async function openDairy(uid) {
    Object.assign(S, { open: uid, log: null, logMonths: [], logMonth: '', logQ: '' });
    render();
    try {
      const months = Object.keys(await api(`dairies/${uid}/log`, {}, 'shallow=true&') || {}).sort().reverse();
      S.logMonths = months; S.logMonth = months[0] || '';
      await loadLog();
    } catch (e) { S.log = []; render(); }
  }
  async function loadLog() {
    if (!S.open) return;
    S.log = null; render();
    const m = S.logMonth ? await api(`dairies/${S.open}/log/${S.logMonth}`).catch(() => null) : null;
    S.log = Object.values(m || {}).filter(e => e && e.t).sort((a, b) => b.t - a.t);
    render();
  }
  const planBase = uid => { const p = planOf(uid); return Math.max(Date.now(), p.end || 0, p.until || 0); };

  /* ---------- activity across all dairies ---------- */
  VIEWS.activity = () => {
    const q = S.q.trim().toLowerCase(), list = allRecent().filter(e => !q || (e.text + ' ' + nameOf(e.uid)).toLowerCase().includes(q));
    return `<div class="tools"><input type="search" class="search" id="q" placeholder="Search activity or dairy" value="${h(S.q)}"></div>
      <div class="card">${feed(list.slice(0, 300))}</div>
      <p class="note">The last 10 changes of every dairy, newest first. Open a dairy to see its full history month by month.</p>`;
  };

  /* ---------- plans & codes ---------- */
  VIEWS.codes = () => {
    const q = S.codeQ.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
    const all = Object.entries(S.coupons).map(([c, x]) => ({ c, ...(x || {}) })).sort((a, b) => (a.m - b.m) || a.c.localeCompare(b.c));
    const list = all.filter(x => (S.codeFilter === 'all' || (S.codeFilter === 'used') === !!x.usedBy) && (!q || x.c.includes(q) || nameOf(x.usedBy).toUpperCase().includes(q)));
    const unused = {}; for (const x of all) if (!x.usedBy) unused[x.m] = (unused[x.m] || 0) + 1;
    return `<div class="grid g2" style="align-items:start">
      <div class="card"><h2>${ic('plus-circle')}Make new codes</h2><div class="form"><div class="row">
        <label class="f">How many<input type="number" id="gN" min="1" max="200" value="10"></label>
        <label class="f">Months each<select id="gM">${[1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].map(m => `<option value="${m}">${m} month${m > 1 ? 's' : ''}</option>`).join('')}</select></label></div>
        <button class="btn pri" data-act="genCodes">${ic('key')}Make codes</button>
        <p class="note">Each code works once, for one account. The dairy enters it on the Plan page; the time is added to their account.</p></div></div>
      <div class="card"><h2>${ic('stack')}Unused codes</h2>${split(Object.fromEntries(Object.entries(unused).map(([m, n]) => [m + ' month' + (m > 1 ? 's' : ''), n])))}</div></div>
      <div class="tools"><input type="search" class="search" id="codeQ" placeholder="Search code or dairy" value="${h(S.codeQ)}">
        <button class="btn" data-act="exportCodes">${ic('download-simple')}Export CSV</button></div>
      <div class="chips">${[['unused', 'Unused'], ['used', 'Used'], ['all', 'All']].map(([k, l]) => `<button class="chip${S.codeFilter === k ? ' on' : ''}" data-act="codeFilter" data-v="${k}">${l}</button>`).join('')}</div>
      <div class="card flush"><div class="tblwrap">${list.length ? `<table class="tbl"><thead><tr><th>Code</th><th>Time</th><th>Used by</th><th>Used on</th><th></th></tr></thead><tbody>
        ${list.map(x => `<tr><td class="num"><b>${codeShow(x.c)}</b></td><td>${x.m} month${x.m > 1 ? 's' : ''}</td>
          <td>${x.usedBy ? `<a href="#" data-act="open" data-v="${h(x.usedBy)}">${h(nameOf(x.usedBy))}</a>` : '<span class="badge good">Unused</span>'}</td>
          <td>${x.usedAt ? fmtDate(x.usedAt) : '—'}</td>
          <td class="r">${x.usedBy ? '' : `<button class="btn sm" data-act="copy" data-v="${h(codeShow(x.c))}">Copy</button> <button class="btn sm bad" data-act="delCode" data-v="${h(x.c)}">Delete</button>`}</td></tr>`).join('')}
      </tbody></table>` : '<div class="empty">No codes here.</div>'}</div></div>`;
  };
  const ALPHA = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  function newCode(m) {
    const r = crypto.getRandomValues(new Uint8Array(8));
    return 'MD' + String(m).padStart(2, '0') + [...r].map(b => ALPHA[b % ALPHA.length]).join('');
  }

  /* ---------- ads ---------- */
  VIEWS.ads = () => {
    const a = S.pub.ads || {}, list = Object.entries(a.list || {}).map(([id, x]) => ({ id, ...x })).sort((p, q) => (p.order || 0) - (q.order || 0));
    const now = Date.now(), PLACE = { dairy: 'Dairy app', farmer: 'Farmer app', both: 'Both apps' };
    return `<div class="card"><div class="tools" style="margin:0"><label class="switch"><input type="checkbox" data-act="bnsOn"${a.on ? ' checked' : ''}>Show ads in the apps</label>
        <span class="sp" style="flex:1"></span><button class="btn pri" data-act="editBn">${ic('plus')}New ad</button></div>
        <p class="note" style="margin-top:8px">Turn this off to hide every ad at once. Ads appear as a slider on the home screen, marked "AD". A tap opens the ad's website.</p></div>
      ${list.length ? `<div class="bnlist">${list.map(x => {
        const live = a.on && x.on && (!x.from || now >= x.from) && (!x.to || now <= x.to);
        return `<div class="bncard"><div class="pic">${x.img ? `<img src="${h(x.img)}" alt="">` : ''}<span class="badge ${live ? 'good' : ''}">${live ? 'Showing' : !a.on ? 'All ads off' : x.on ? 'Outside its dates' : 'Off'}</span></div>
          <div class="body"><b>${h(x.title || 'Untitled ad')}</b><a href="${h(x.link)}" target="_blank" rel="noopener">${h(x.link)}</a>
            <small class="note">${PLACE[x.place] || x.place} · ${x.from ? fmtDate(x.from) : 'now'} → ${x.to ? fmtDate(x.to) : 'no end'} · ${+((S.hbstats[x.id] || {}).clicks) || 0} clicks</small>
            <div class="btns"><label class="switch"><input type="checkbox" data-act="bnOn" data-v="${h(x.id)}"${x.on ? ' checked' : ''}>On</label>
              <span style="flex:1"></span><button class="btn sm" data-act="editBn" data-v="${h(x.id)}">Edit</button><button class="btn sm bad" data-act="delBn" data-v="${h(x.id)}">Delete</button></div></div></div>`;
      }).join('')}</div>` : '<div class="card empty">No ads yet. Add one with "New ad".</div>'}`;
  };
  let bnImg = '';
  function bnForm(id) {
    const x = id ? ((S.pub.ads || {}).list || {})[id] || {} : { place: 'both', on: true, order: 1 };
    bnImg = x.img || '';
    showDialog(`<h2>${id ? 'Edit ad' : 'New ad'}</h2><div class="form" style="margin-top:12px">
      <div class="preview" id="bnPrev">${bnImg ? `<img src="${bnImg}" alt="">` : 'Picture: wide, 1200 × 500 is best'}</div>
      <label class="f">Picture<input type="file" id="bnFile" accept="image/png,image/jpeg,image/webp"></label>
      <label class="f">Name (for you, and for screen readers)<input type="text" id="bnTitle" maxlength="80" value="${h(x.title || '')}"></label>
      <label class="f">Website it opens (https://…)<input type="url" id="bnLink" value="${h(x.link || '')}" placeholder="https://"></label>
      <div class="row"><label class="f">Show in<select id="bnPlace">${[['both', 'Both apps'], ['dairy', 'Dairy app'], ['farmer', 'Farmer app']].map(([k, l]) => `<option value="${k}"${x.place === k ? ' selected' : ''}>${l}</option>`).join('')}</select></label>
        <label class="f">Order<input type="number" id="bnOrder" value="${+x.order || 1}"></label></div>
      <div class="row"><label class="f">From (optional)<input type="date" id="bnFrom" value="${x.from ? isoDay(x.from) : ''}"></label>
        <label class="f">Until (optional)<input type="date" id="bnTo" value="${x.to ? isoDay(x.to) : ''}"></label></div>
      <div class="btns"><button class="btn" data-close>Cancel</button><button class="btn pri" data-act="saveBn" data-v="${h(id || '')}">Save ad</button></div></div>`);
  }
  function fitImage(file) {
    return new Promise((res, rej) => {
      const img = new Image();
      img.onload = () => {
        const W = 1200, H = 500, c = document.createElement('canvas'); c.width = W; c.height = H;
        const s = Math.max(W / img.width, H / img.height), w = img.width * s, hh = img.height * s;
        const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, W, H); g.drawImage(img, (W - w) / 2, (H - hh) / 2, w, hh);
        URL.revokeObjectURL(img.src);
        for (const q of [0.82, 0.7, 0.55, 0.4]) {
          let d = c.toDataURL('image/webp', q);
          if (!d.startsWith('data:image/webp')) d = c.toDataURL('image/jpeg', q);
          if (d.length < 400000) return res(d);
        }
        rej(new Error('Picture is too detailed. Try a simpler one.'));
      };
      img.onerror = () => rej(new Error('Could not read this picture.'));
      img.src = URL.createObjectURL(file);
    });
  }
  const dayStart = v => v ? new Date(v + 'T00:00:00').getTime() : 0;
  const dayEnd = v => v ? new Date(v + 'T23:59:59').getTime() : 0;

  /* ---------- notifications ---------- */
  const AUD = [['all', 'Everyone (dairies and farmers)'], ['dairy', 'All dairies'], ['farmer', 'All farmers'], ['trial', 'Dairies on free trial'], ['active', 'Paid dairies'], ['expired', 'Dairies whose plan ended']];
  const audLabel = to => String(to || 'all').startsWith('uid:') ? 'Only ' + nameOf(to.slice(4)) : (AUD.find(a => a[0] === (to || 'all')) || [0, to])[1];
  VIEWS.notices = () => {
    const list = Object.entries(S.pub.notices || {}).map(([id, x]) => ({ id, ...x })).sort((a, b) => (b.t || 0) - (a.t || 0));
    const opts = AUD.map(([k, l]) => `<option value="${k}"${S.noticeTo === k ? ' selected' : ''}>${l}</option>`).join('')
      + dairies().map(d => `<option value="uid:${h(d.uid)}"${S.noticeTo === 'uid:' + d.uid ? ' selected' : ''}>Only: ${h(d.name || d.email || d.uid)}</option>`).join('');
    return `<div class="grid g2" style="align-items:start"><div class="card"><h2>${ic('paper-plane-tilt')}New notification</h2><div class="form">
        <label class="f">Send to<select id="nTo">${opts}</select></label>
        <label class="f">Title<input type="text" id="nTitle" maxlength="80" placeholder="New feature: farmer app"></label>
        <label class="f">Message<textarea id="nBody" maxlength="600" placeholder="Write the message"></textarea></label>
        <label class="f">Link (optional, https://…)<input type="url" id="nLink" placeholder="https://"></label>
        <button class="btn pri" data-act="sendNotice">${ic('paper-plane-tilt')}Send</button>
        <p class="note"><b>Anyone can read what is sent here</b>, also a message for one dairy only: never put activation codes, phone numbers or other private details in it. The Android app shows it too, so do not write a price or how to pay.</p>
        <p class="note">Shows as a pop-up when they open the app. Android phones also get it in the notification bar, within about 15 minutes, even when the app is closed. Windows shows it while the app is open. Each person sees it once; it stops showing after 30 days.</p></div></div>
      <div class="card"><h2>${ic('eye')}Preview</h2><div class="nprev"><div class="b">${ic('bell')}</div><h3 id="pvT">Title</h3><p id="pvB">Your message appears here.</p></div></div></div>
      <div class="card flush"><h2 style="padding:16px 18px 0">${ic('bell')}Sent</h2>${list.length ? `<table class="tbl"><thead><tr><th>Notification</th><th>Sent to</th><th>Sent</th><th></th></tr></thead><tbody>
        ${list.map(x => `<tr><td><b>${h(x.title)}</b><small>${h(String(x.body || '').slice(0, 120))}</small></td><td>${h(audLabel(x.to))}</td><td><small>${fmtTime(x.t)}</small></td>
          <td class="r"><button class="btn sm bad" data-act="delNotice" data-v="${h(x.id)}">Delete</button></td></tr>`).join('')}</tbody></table>` : '<div class="empty">Nothing sent yet.</div>'}</div>`;
  };

  /* ---------- admins ---------- */
  VIEWS.admins = () => `<div class="card"><h2>${ic('shield-check')}People who can open this panel</h2>
    <table class="tbl"><tbody>${Object.keys(S.admins).filter(k => S.admins[k] === true).map(k => { const e = k.replace(/,/g, '.'); return `<tr><td><b>${h(e)}</b></td>
      <td class="r">${keyOf(user.email) === k ? '<span class="badge">You</span>' : `<button class="btn sm bad" data-act="delAdmin" data-v="${h(k)}">Remove</button>`}</td></tr>`; }).join('')}</tbody></table>
    <div class="tools" style="margin:14px 0 0"><input type="email" id="newAdmin" class="search" placeholder="Google email of the new admin"><button class="btn pri" data-act="addAdmin">Add admin</button></div>
    <p class="note">Admins can see every dairy's activity and change plans, codes, ads and notifications. Add only people you trust.</p></div>`;

  /* ---------- actions ---------- */
  const ACT = {
    google, signout: () => fa.signOut(),
    view: el => { S.view = el.dataset.v; S.q = ''; render(); window.scrollTo(0, 0); },
    go: el => { if (!el.dataset.v) return; S.view = el.dataset.v; if (el.dataset.f) S.filter = el.dataset.f; S.q = ''; render(); },
    filter: el => { S.filter = el.dataset.v; render(); },
    codeFilter: el => { S.codeFilter = el.dataset.v; render(); },
    refresh: () => act(async () => { if (S.open) await loadLog(); }, 'Updated'),
    open: (el, e) => { e.preventDefault(); if (okUid(el.dataset.v)) openDairy(el.dataset.v); },
    close: () => { S.open = null; render(); },
    addTime: el => {
      const uid = S.open, m = +el.dataset.v, until = planBase(uid) + m * MONTH;
      return ask(`Add ${m} month${m > 1 ? 's' : ''}?`, `${nameOf(uid)} can use the app until ${fmtDate(until)}.`, 'Add time').then(ok => ok && act(() => api(`subs/${uid}/until`, { method: 'PUT', body: until }), 'Time added'));
    },
    setEnd: () => {
      const v = $('#endDate').value; if (!v) return toast('Pick a date first', true);
      const until = dayEnd(v);
      return ask('Change the end date?', `${nameOf(S.open)} can use the app until ${fmtDate(until)}.`, 'Save').then(ok => ok && act(() => api(`subs/${S.open}/until`, { method: 'PUT', body: until }), 'End date saved'));
    },
    block: () => ask('Stop this account now?', `${nameOf(S.open)} will only be able to view their data until you add time again. Nothing is deleted.`, 'Stop now', true)
      .then(ok => ok && act(() => api(`subs/${S.open}`, { method: 'PATCH', body: { trial: 1, until: 1 } }), 'Account is view-only now')),
    saveNote: () => act(() => api(`adminNotes/${S.open}`, { method: 'PUT', body: $('#note').value.trim() || null }), 'Note saved'),
    noticeTo: () => { S.noticeTo = 'uid:' + S.open; S.open = null; S.view = 'notices'; render(); },
    exportDairies: () => download('my-dairy-accounts.csv', csv([['Dairy', 'Email', 'Account id', 'Plan', 'Can edit until', 'Farmers', 'Entries', 'Last used', 'Device', 'Version', 'Note'],
      ...filtered().map(d => [d.name, d.email, d.uid, d.plan.label, d.plan.end ? fmtDate(d.plan.end) : '', d.farmers, d.milk, d.seen ? fmtTime(d.seen) : '', d.dev, d.ver, S.notes[d.uid] || ''])])),
    genCodes: () => {
      const n = Math.min(200, Math.max(1, +$('#gN').value || 0)), m = +$('#gM').value, made = {};
      while (Object.keys(made).length < n) { const c = newCode(m); if (!S.coupons[c]) made[c] = { m, ms: m * MONTH }; }
      return act(async () => {
        await api('coupons', { method: 'PATCH', body: made });
        const text = Object.keys(made).map(codeShow).join('\n');
        setTimeout(() => showDialog(`<h2>${n} new code${n > 1 ? 's' : ''} · ${m} month${m > 1 ? 's' : ''}</h2><div class="codes">${h(text)}</div>
          <div class="btns" style="margin-top:14px"><button class="btn" data-act="copy" data-v="${h(text)}">Copy all</button><button class="btn" data-act="dlNew">Download CSV</button><button class="btn pri" data-close>Done</button></div>`), 50);
        S.lastMade = Object.keys(made);
      }, 'Codes made');
    },
    dlNew: () => download('my-dairy-new-codes.csv', csv([['Code', 'Months'], ...(S.lastMade || []).map(c => [codeShow(c), +c.slice(2, 4)])])),
    exportCodes: () => download('my-dairy-codes.csv', csv([['Code', 'Months', 'Used by', 'Email', 'Used on'],
      ...Object.entries(S.coupons).map(([c, x]) => [codeShow(c), x.m, x.usedBy ? nameOf(x.usedBy) : '', x.usedBy ? (S.profiles[x.usedBy] || {}).email || '' : '', x.usedAt ? fmtDate(x.usedAt) : ''])])),
    copy: el => navigator.clipboard.writeText(el.dataset.v).then(() => toast('Copied'), () => toast('Could not copy', true)),
    delCode: el => ask('Delete this code?', `${codeShow(el.dataset.v)} will stop working.`, 'Delete', true).then(ok => ok && act(() => api('coupons/' + el.dataset.v, { method: 'DELETE' }), 'Code deleted')),
    bnsOn: el => act(() => api('pub/ads/on', { method: 'PUT', body: el.checked }), el.checked ? 'Ads are on' : 'All ads are off'),
    bnOn: el => act(() => api(`pub/ads/list/${el.dataset.v}/on`, { method: 'PUT', body: el.checked }), el.checked ? 'Ad is on' : 'Ad is off'),
    editBn: el => bnForm(el.dataset.v || ''),
    saveBn: el => {
      const link = $('#bnLink').value.trim();
      if (!bnImg) return toast('Choose a picture', true);
      if (!/^https:\/\/[^\s"'<>]+\.[^\s"'<>]+$/.test(link)) return toast('The link must start with https://', true);
      const id = el.dataset.v || 'b' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
      const ad = { title: $('#bnTitle').value.trim().slice(0, 80), img: bnImg, link, place: $('#bnPlace').value, order: +$('#bnOrder').value || 0,
        from: dayStart($('#bnFrom').value) || null, to: dayEnd($('#bnTo').value) || null, on: el.dataset.v ? !!(((S.pub.ads || {}).list || {})[id] || {}).on : true };
      $('#dlg').close();
      return act(async () => { await api(`pub/ads/list/${id}`, { method: 'PUT', body: ad }); if (!(S.pub.ads || {}).on && !el.dataset.v) toast('Saved. Turn on "Show ads in the apps" to show it.'); }, 'Ad saved');
    },
    delBn: el => ask('Delete this ad?', 'It disappears from all apps.', 'Delete', true).then(ok => ok && act(async () => { await api(`pub/ads/list/${el.dataset.v}`, { method: 'DELETE' }); await api(`hbstats/${el.dataset.v}`, { method: 'DELETE' }); }, 'Ad deleted')),
    sendNotice: () => {
      const title = $('#nTitle').value.trim(), body = $('#nBody').value.trim(), link = $('#nLink').value.trim(), to = $('#nTo').value;
      if (!title) return toast('Write a title', true);
      if (link && !/^https:\/\/\S+\.\S+$/.test(link)) return toast('The link must start with https://', true);
      return ask('Send this notification?', `"${title}" to ${audLabel(to)}.`, 'Send').then(ok => ok && act(async () => {
        const id = 'n' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
        await api(`pub/notices/${id}`, { method: 'PUT', body: { title, body, link: link || null, to, t: { '.sv': 'timestamp' } } });
        S.noticeTo = '';
      }, 'Sent'));
    },
    delNotice: el => ask('Delete this notification?', 'People who have not seen it yet will not get it.', 'Delete', true).then(ok => ok && act(() => api(`pub/notices/${el.dataset.v}`, { method: 'DELETE' }), 'Deleted')),
    addAdmin: () => {
      const e = $('#newAdmin').value.trim().toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) return toast('Enter a valid email', true);
      return ask('Add this admin?', `${e} will see every dairy's data and can change plans, codes, ads and notifications.`, 'Add').then(ok => ok && act(() => api('admins/' + keyOf(e), { method: 'PUT', body: true }), 'Admin added'));
    },
    delAdmin: el => ask('Remove this admin?', el.dataset.v.replace(/,/g, '.') + ' will lose access.', 'Remove', true).then(ok => ok && act(() => api('admins/' + el.dataset.v, { method: 'DELETE' }), 'Admin removed'))
  };

  document.addEventListener('click', e => {
    const el = e.target.closest('[data-act]');
    if (!el || el.tagName === 'INPUT') return;
    const f = ACT[el.dataset.act]; if (f) f(el, e);
  });
  document.addEventListener('change', async e => {
    const el = e.target;
    if (el.matches('input[type=checkbox][data-act]')) return ACT[el.dataset.act](el);
    if (el.id === 'logMonth') { S.logMonth = el.value; S.logQ = ''; return loadLog(); }
    if (el.id === 'bnFile' && el.files[0]) {
      try { bnImg = await fitImage(el.files[0]); $('#bnPrev').innerHTML = `<img src="${bnImg}" alt="">`; }
      catch (err) { toast(err.message, true); }
    }
  });
  let typeT = 0;
  document.addEventListener('input', e => {
    const el = e.target;
    if (el.id === 'nTitle' || el.id === 'nBody') { $('#pvT').textContent = $('#nTitle').value || 'Title'; $('#pvB').textContent = $('#nBody').value || 'Your message appears here.'; return; }
    if (el.id === 'nTo') return;
    const k = { q: 'q', codeQ: 'codeQ', logQ: 'logQ' }[el.id];
    if (!k) return;
    S[k] = el.value; clearTimeout(typeT);
    typeT = setTimeout(() => { const pos = el.selectionStart; render(); const n = $('#' + el.id); if (n) { n.focus(); n.setSelectionRange(pos, pos); } }, 200);
  });
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && S.open && !$('#dlg').open) ACT.close(); });
  // keep "using now" fresh while the panel is open
  setInterval(() => { if (user && document.visibilityState === 'visible' && !$('#dlg').open && !document.activeElement.matches('input,textarea,select')) loadAll().then(render).catch(() => {}); }, 60000);

  /* ---------- start ---------- */
  if (!BASE || !window.firebase) { $('#app').innerHTML = '<div class="boot">Cloud settings are missing.</div>'; return; }
  const sameSite = /\.(web\.app|firebaseapp\.com)$/.test(location.hostname);
  firebase.initializeApp({ apiKey: cfg.apiKey, authDomain: sameSite ? location.hostname : cfg.authDomain, projectId: cfg.projectId, appId: cfg.appId });
  fa = firebase.auth();
  if (cfg.emulator) fa.useEmulator(cfg.emulator, { disableWarnings: true });
  fa.getRedirectResult().catch(e => loginView('Sign-in failed: ' + (e.message || e.code)));
  fa.onAuthStateChanged(onUser);
})();
