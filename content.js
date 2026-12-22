/* Content the owner sends from the admin panel (admin.html): ads, notices, and the "new version ready" check.
   Shared by the dairy app (index.html) and the farmer app (farmer.html). Everything comes from the public
   "pub" branch of the database, which only admins can write. */
const WEB_VERSION = '10.3.1';
const Pub = (() => {
  const KEY = 'milk.pub', SEEN = 'milk.seenNotices', FIRST = 'milk.firstRun';
  const cfg = typeof SYNC_CONFIG !== 'undefined' ? SYNC_CONFIG : {};
  const base = () => String(cfg.databaseURL || '').replace(/\/$/, '');
  const q = cfg.dbQuery ? '?' + String(cfg.dbQuery).replace(/&$/, '') : '';
  const IMG = /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/;
  const tt = k => { const L = typeof I18N !== 'undefined' ? I18N : { en: {} }; return (L[document.documentElement.lang] || L.en)[k] || L.en[k] || k; };
  const h = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const store = { get: k => { try { return localStorage.getItem(k); } catch (e) { return null; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch (e) { /* full or private */ } } };
  let pub = (() => { try { return JSON.parse(store.get(KEY) || 'null') || {}; } catch (e) { return {}; } })();
  let ctx = () => ({ role: 'dairy' }), onChange = () => {}, showing = false, updateShown = false;
  if (!store.get(FIRST)) store.set(FIRST, String(Date.now()));
  const native = () => window.MilkNative || null, desktop = () => window.MilkDesktop || null;

  async function load() {
    if (!base()) return;
    try {
      const r = await fetch(`${base()}/pub.json${q}`, { cache: 'no-store' });
      if (r.ok) {
        const j = await r.json() || {}, s = JSON.stringify(j);
        if (s !== store.get(KEY)) { store.set(KEY, s); pub = j; onChange(); }
      }
    } catch (e) { /* offline: keep the saved copy */ }
    try { const n = native(); if (n && n.noticeCtx) n.noticeCtx(JSON.stringify(ctx())); } catch (e) { /* older app */ }
    notices();
    checkVersion();
  }

  /* ---------- ads ---------- */
  function ads(place) {
    const a = pub.ads || {}, now = Date.now();
    if (!a.on) return [];
    return Object.entries(a.list || {}).map(([id, x]) => ({ ...x, id }))
      .filter(x => x.on && IMG.test(x.img || '') && /^https:\/\/[^\s"'<>]+$/.test(x.link || '') && (x.place === 'both' || x.place === place) && (!x.from || now >= x.from) && (!x.to || now <= x.to))
      .sort((p, r) => (p.order || 0) - (r.order || 0));
  }
  function adsHtml(place, cls = '') {
    const l = ads(place);
    if (!l.length) return '';
    return `<div class="hbx ${cls}"><div class="htrk">${l.map(x => `<a class="hsl" href="${h(x.link)}" target="_blank" rel="noopener" data-hb="${h(x.id)}" aria-label="${h(x.title || 'Offer')}"><img src="${x.img}" alt="${h(x.title || '')}" loading="lazy" decoding="async"><span class="htag">AD</span></a>`).join('')}</div>
      ${l.length > 1 ? `<div class="hdots">${l.map((x, i) => `<i${i ? '' : ' class="on"'}></i>`).join('')}</div>` : ''}</div>`;
  }
  document.addEventListener('click', e => {
    const a = e.target.closest && e.target.closest('a[data-hb]');
    if (!a || !base()) return;
    const id = a.dataset.hb;
    if (/^[A-Za-z0-9_-]{4,40}$/.test(id)) fetch(`${base()}/hbstats/${id}/clicks.json${q}`, { method: 'PUT', body: JSON.stringify({ '.sv': { increment: 1 } }), keepalive: true }).catch(() => {});
  });
  // slides move on their own every few seconds; the dots follow the slide on screen
  let touched = 0;
  document.addEventListener('touchstart', e => { if (e.target.closest && e.target.closest('.htrk')) touched = Date.now(); }, { passive: true });
  document.addEventListener('scroll', e => {
    const tr = e.target; if (!tr.classList || !tr.classList.contains('htrk')) return;
    const i = Math.round(tr.scrollLeft / Math.max(1, tr.clientWidth)), dots = tr.parentElement.querySelectorAll('.hdots i');
    dots.forEach((d, k) => d.classList.toggle('on', k === i));
  }, true);
  setInterval(() => {
    if (document.hidden || Date.now() - touched < 8000) return;
    for (const tr of document.querySelectorAll('.htrk')) {
      const n = tr.children.length; if (n < 2) continue;
      const i = Math.round(tr.scrollLeft / Math.max(1, tr.clientWidth));
      tr.scrollTo({ left: ((i + 1) % n) * tr.clientWidth, behavior: 'smooth' });
    }
  }, 4500);

  /* ---------- notices ---------- */
  function match(to, c) {
    if (!to || to === 'all') return true;
    if (to === c.role) return true;
    return c.role === 'dairy' && (to === c.status || to === 'uid:' + c.uid);
  }
  function pending() {
    let seen; try { seen = new Set(JSON.parse(store.get(SEEN) || '[]')); } catch (e) { seen = new Set(); }
    const first = +store.get(FIRST) || 0, now = Date.now(), c = ctx();
    return Object.entries(pub.notices || {}).map(([id, x]) => ({ ...x, id }))
      .filter(x => x && x.title && !seen.has(x.id) && x.t >= first - 3 * 864e5 && now - x.t < 30 * 864e5 && match(x.to, c))
      .sort((p, r) => p.t - r.t);
  }
  function markSeen(id) {
    let seen; try { seen = JSON.parse(store.get(SEEN) || '[]'); } catch (e) { seen = []; }
    seen.push(id); store.set(SEEN, JSON.stringify(seen.slice(-200)));
    try { const n = native(); if (n && n.noticeSeen) n.noticeSeen(id); } catch (e) { /* older app */ }
  }
  function notices() {
    if (showing || document.querySelector('dialog[open]') || document.body.classList.contains('starting')) return;
    const x = pending()[0]; if (!x) return;
    showing = true;
    const away = document.hidden || !document.hasFocus();
    try { if (away && desktop() && desktop().notify) desktop().notify(x.title, x.body || ''); } catch (e) { /* ignore */ }
    let d = document.getElementById('pubDlg');
    if (!d) { d = document.createElement('dialog'); d.id = 'pubDlg'; d.className = 'modal pubdlg'; document.body.appendChild(d); }
    const link = /^https:\/\/[^\s"'<>]+$/.test(x.link || '') ? x.link : '';
    d.innerHTML = `<div class="pub-ic">${typeof ic === 'function' ? ic('bell') : ''}</div><h2>${h(x.title)}</h2>${x.body ? `<p>${h(x.body).replace(/\n/g, '<br>')}</p>` : ''}
      <div class="actions">${link ? `<a class="btn btn-primary" href="${h(link)}" target="_blank" rel="noopener" data-close>${h(tt('openLink'))}</a>` : ''}<button class="btn${link ? '' : ' btn-primary'}" data-close>${h(tt('okGotIt'))}</button></div>`;
    const done = () => { if (d.open) d.close(); };
    d.querySelectorAll('[data-close]').forEach(b => b.addEventListener('click', done));
    d.onclose = () => { markSeen(x.id); showing = false; setTimeout(notices, 400); };
    d.showModal();
  }

  /* ---------- new version ---------- */
  async function checkVersion() {
    if (updateShown || !/^https?:/.test(location.protocol)) return;
    try {
      const r = await fetch('version.json?t=' + Date.now(), { cache: 'no-store' });
      const j = await r.json();
      if (j && j.v && j.v !== WEB_VERSION) {
        updateShown = true;
        const b = document.createElement('div'); b.className = 'updbar';
        b.innerHTML = `<span>${h(tt('newVersion'))}</span><button class="btn btn-sm btn-primary">${h(tt('refreshNow'))}</button>`;
        b.querySelector('button').onclick = () => location.reload();
        document.body.appendChild(b);
      }
    } catch (e) { /* offline */ }
  }

  function start(context, changed) {
    if (context) ctx = context; if (changed) onChange = changed;
    load();
    setInterval(() => { if (!document.hidden) load(); }, 10 * 60000);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) load(); });
  }
  return { start, load, adsHtml, notices };
})();

/* Google sign-in for the Android app through Chrome. Google sign-in inside the app did not hand its answer back
   on some phones, so the app opens the sign-in page in Chrome instead (the way the Windows app does). That page
   leaves the Google ID token in the database under a one-time random code that only this phone knows; the app
   picks it up, deletes it, and signs in. Nothing else can list or guess those codes. */
const GHand = (() => {
  const KEY = 'milk.gHand', MAX = 10 * 60 * 1000;
  const cfg = typeof SYNC_CONFIG !== 'undefined' ? SYNC_CONFIG : {};
  const dbUrl = () => cfg.databaseURL || '';
  let timer = 0, cb = null;
  const get = () => { try { const p = JSON.parse(localStorage.getItem(KEY) || 'null'); return p && /^[a-f0-9]{40}$/.test(p.s) && Date.now() - p.t < MAX ? p : null; } catch (e) { return null; } };
  const clear = () => { try { localStorage.removeItem(KEY); } catch (e) { /* ignore */ } clearTimeout(timer); timer = 0; };
  async function check() {
    timer = 0;
    const p = get(); if (!p) return clear();
    if (document.visibilityState === 'visible') {
      try {
        const r = await fetch(`${dbUrl()}/handoff/${p.s}.json?${cfg.dbQuery || ''}`, { cache: 'no-store' });
        const v = r.ok ? await r.json() : null;
        if (v && typeof v.t === 'string') {
          clear();
          fetch(`${dbUrl()}/handoff/${p.s}.json?${cfg.dbQuery || ''}`, { method: 'DELETE' }).catch(() => {});
          if (cb) cb(v.t);
          return;
        }
      } catch (e) { /* offline for a moment: try again */ }
    }
    timer = setTimeout(check, 2500);
  }
  /** Start Google sign-in in Chrome. */
  function start() {
    const s = [...crypto.getRandomValues(new Uint8Array(20))].map(b => b.toString(16).padStart(2, '0')).join('');
    try { localStorage.setItem(KEY, JSON.stringify({ s, t: Date.now() })); } catch (e) { /* ignore */ }
    const host = cfg.authDomain || 'milk-register-54b35d.firebaseapp.com';   // not the app's own address, so it opens in Chrome
    location.href = `https://${host}/desktop-login.html?v=3#android=1&state=${s}`;
    if (!timer) timer = setTimeout(check, 4000);
  }
  /** Keep waiting for a sign-in started earlier (also after the page reloads); onToken gets the Google ID token. */
  function resume(onToken) { cb = onToken; if (get() && !timer) timer = setTimeout(check, 500); document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && get() && !timer) check(); }); }
  return { start, resume, waiting: () => !!get() };
})();

/* Google sign-in inside the Android app (app version 10.3.0 and later). The app asks Google Play services for its
   account chooser and hands back the Google ID token, or Google's own error. The answer is kept by the app until
   this page says it has it, so it cannot get lost. Older app versions use GHand (Chrome) above. */
const GNative = (() => {
  const N = () => window.MilkNative;
  const ok = () => !!(N() && typeof N().googleCheck === 'function');
  let wait = null, seen = 0, late = null;
  const stop = () => { if (wait) { clearInterval(wait.poll); clearTimeout(wait.timer); } wait = null; };
  // A plain "cancelled by the user" is not an error; anything else Google says is shown with its code.
  const asError = r => r.e === 'cancel' && (!r.d || /cancel|user/i.test(r.d.split(' / ')[0])) ? { code: 'auth/popup-closed-by-user' }
    : { code: 'auth/native-' + (r.e === 'cancel' ? 'g16' : r.e), detail: r.d || '' };
  window.milkGoogleReply = json => {
    let r = null; try { r = JSON.parse(json); } catch (e) { return; }
    try { N().googleAck(); } catch (e) { /* ignore */ }
    if (!r || r.id === seen) return;
    seen = r.id;
    const w = wait; stop();
    if (w) { if (r.t) w.res(r.t); else w.rej(asError(r)); }
    else if (r.t && late) late(r.t);   // the page was reloaded while the account chooser was open
  };
  /** Opens Google's account chooser in the app. Gives the Google ID token. */
  const start = () => new Promise((res, rej) => {
    stop();
    wait = { res, rej,
      poll: setInterval(() => { try { N().googleCheck(); } catch (e) { /* ignore */ } }, 900),
      timer: setTimeout(() => { const w = wait; stop(); if (w) w.rej({ code: 'auth/native-no-reply' }); }, 180000) };
    try { N().googleSignIn(); } catch (e) { stop(); rej({ code: 'auth/native-start' }); }
  });
  /** After a page reload: collect an answer that came while the page was away. */
  const resume = onToken => { late = onToken; if (ok()) try { N().googleCheck(); } catch (e) { /* ignore */ } };
  return { ok, start, resume };
})();
