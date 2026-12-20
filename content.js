/* Content the owner sends from the admin panel (admin.html): ads, notices, and the "new version ready" check.
   Shared by the dairy app (index.html) and the farmer app (farmer.html). Everything comes from the public
   "pub" branch of the database, which only admins can write. */
const WEB_VERSION = '10.1.3';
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
    return `<div class="adbox ${cls}"><div class="adtrack">${l.map(x => `<a class="adslide" href="${h(x.link)}" target="_blank" rel="noopener sponsored" data-ad="${h(x.id)}" aria-label="${h(x.title || 'Ad')}"><img src="${x.img}" alt="${h(x.title || '')}" loading="lazy" decoding="async"><span class="adtag">AD</span></a>`).join('')}</div>
      ${l.length > 1 ? `<div class="addots">${l.map((x, i) => `<i${i ? '' : ' class="on"'}></i>`).join('')}</div>` : ''}</div>`;
  }
  document.addEventListener('click', e => {
    const a = e.target.closest && e.target.closest('a[data-ad]');
    if (!a || !base()) return;
    const id = a.dataset.ad;
    if (/^[A-Za-z0-9_-]{4,40}$/.test(id)) fetch(`${base()}/adstats/${id}/clicks.json${q}`, { method: 'PUT', body: JSON.stringify({ '.sv': { increment: 1 } }), keepalive: true }).catch(() => {});
  });
  // slides move on their own every few seconds; the dots follow the slide on screen
  let touched = 0;
  document.addEventListener('touchstart', e => { if (e.target.closest && e.target.closest('.adtrack')) touched = Date.now(); }, { passive: true });
  document.addEventListener('scroll', e => {
    const tr = e.target; if (!tr.classList || !tr.classList.contains('adtrack')) return;
    const i = Math.round(tr.scrollLeft / Math.max(1, tr.clientWidth)), dots = tr.parentElement.querySelectorAll('.addots i');
    dots.forEach((d, k) => d.classList.toggle('on', k === i));
  }, true);
  setInterval(() => {
    if (document.hidden || Date.now() - touched < 8000) return;
    for (const tr of document.querySelectorAll('.adtrack')) {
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
