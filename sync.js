'use strict';
/* Cloud sync over the Firebase REST APIs (Authentication + Realtime Database). No SDK.
   Every phone keeps its full copy and works offline. A sync fetches the cloud copy, merges
   record by record against what this phone last saw, then uploads only what changed here.
   Uses globals from app.js: db, ui, $, t, ic, locale, persist, render, normalize. */
const Sync = (() => {
  const AUTH_KEY = 'milkCollection.v2.auth', BASE_KEY = 'milkCollection.v2.base';
  const cfg = typeof SYNC_CONFIG === 'object' && SYNC_CONFIG ? SYNC_CONFIG : {};
  const authURL = cfg.authURL || 'https://identitytoolkit.googleapis.com/v1';
  const tokenURL = cfg.tokenURL || 'https://securetoken.googleapis.com/v1/token';
  const CORE = ['farmers', 'txns', 'expenses', 'sales'];
  const LOCAL_SETTINGS = ['theme', 'lastBackup'];   // stay on this phone only
  const CHUNK = 400;

  const read = k => { try { return JSON.parse(localStorage.getItem(k) || 'null'); } catch (e) { return null; } };
  const write = (k, v) => { try { if (v == null) localStorage.removeItem(k); else localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* best effort */ } };

  let auth = read(AUTH_KEY);
  let state = 'idle';            // idle | syncing | offline | error
  let running = false, again = false, timer = 0, pendingRender = false;

  const configured = () => !!(cfg.apiKey && cfg.databaseURL);
  const signedIn = () => !!auth;

  /* ---------- comparing records ---------- */
  // Same shape the database returns: keys sorted, empty values dropped.
  const canon = v => v === null || typeof v !== 'object' ? v
    : Array.isArray(v) ? v.map(canon)
      : Object.keys(v).sort().reduce((o, k) => { if (v[k] != null) o[k] = canon(v[k]); return o; }, {});
  const hash = v => {
    const s = JSON.stringify(canon(v)); let h = 2166136261;
    for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
    return (h >>> 0).toString(36) + s.length.toString(36);
  };
  const month = m => /^\d{4}-\d{2}/.test(m.date || '') ? m.date.slice(0, 7) : '0000-00';
  const safeId = id => typeof id === 'string' && id !== '' && !/[.$#\[\]\/]/.test(id);

  /** l = this phone, r = cloud, b = hash both had after the last sync. */
  function decide(l, r, b) {
    const hl = l && hash(l), hr = r && hash(r);
    if (l && r) return hl === hr ? 'same' : hl === b ? 'takeR' : b === undefined ? 'takeR' : 'pushL';
    if (l) return b !== undefined && hl === b ? 'delLocal' : 'pushL';
    if (r) return b !== undefined && hr === b ? 'delRemote' : 'takeR';
    return 'drop';
  }

  /* ---------- network ---------- */
  async function call(url, opt) {
    const res = await fetch(url, opt);
    const j = await res.json().catch(() => null);
    if (!res.ok) {
      const e = new Error((j && j.error && (j.error.message || j.error)) || 'HTTP ' + res.status);
      e.status = res.status; throw e;
    }
    return j;
  }
  function setAuth(a) { auth = a; write(AUTH_KEY, a); }
  async function token() {
    if (auth.token && Date.now() < auth.exp) return auth.token;
    const j = await call(`${tokenURL}?key=${encodeURIComponent(cfg.apiKey)}`, {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: 'grant_type=refresh_token&refresh_token=' + encodeURIComponent(auth.refresh)
    });
    setAuth({ ...auth, token: j.id_token, refresh: j.refresh_token || auth.refresh, exp: Date.now() + (+j.expires_in - 60) * 1000 });
    return auth.token;
  }
  const dbUrl = (path, tok) => `${cfg.databaseURL.replace(/\/$/, '')}/dairies/${auth.uid}${path}.json?auth=${encodeURIComponent(tok)}`;

  /* ---------- sign in / out ---------- */
  async function sign(kind, email, password) {
    const j = await call(`${authURL}/accounts:${kind}?key=${encodeURIComponent(cfg.apiKey)}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password, returnSecureToken: true })
    });
    setAuth({ email: j.email, uid: j.localId, refresh: j.refreshToken, token: j.idToken, exp: Date.now() + (+j.expiresIn - 60) * 1000, last: 0 });
    write(BASE_KEY, null);
    await run(true);
  }
  const sendReset = email => call(`${authURL}/accounts:sendOobCode?key=${encodeURIComponent(cfg.apiKey)}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ requestType: 'PASSWORD_RESET', email })
  });
  function signOut() { clearTimeout(timer); setAuth(null); write(BASE_KEY, null); state = 'idle'; paint(); }
  /** Forget what was synced, so the next sync merges instead of deleting (used after a restore). */
  function reset() { write(BASE_KEY, null); }
  function authMsg(e) {
    const m = String(e && e.message || '');
    if (e instanceof TypeError) return 'syncOffline';
    if (m.includes('EMAIL_EXISTS')) return 'authExists';
    if (m.includes('WEAK_PASSWORD')) return 'authWeak';
    return 'authBad';
  }

  /* ---------- the sync itself ---------- */
  async function run(full) {
    if (!configured() || !auth) return;
    if (running) { again = true; return; }
    running = true; setState('syncing');
    try {
      const tok = await token();
      const base = read(BASE_KEY) || {};
      const bm = base.milk || {};
      if (!base.done) full = true;

      // Routine syncs fetch only this month, last month and any month with changes on this phone.
      let months = null;
      if (!full) {
        const d = new Date(), ym = x => `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}`;
        months = new Set([ym(d), ym(new Date(d.getFullYear(), d.getMonth() - 1, 1))]);
        const seen = new Set();
        for (const m of db.milk) {
          seen.add(m.id); const b = bm[m.id];
          if (!b || b !== month(m) + '|' + hash(m)) { months.add(month(m)); if (b) months.add(b.split('|')[0]); }
        }
        for (const id in bm) if (!seen.has(id)) months.add(bm[id].split('|')[0]);
      }

      const core = await call(dbUrl('/core', tok)) || {};
      const rm = {};   // id -> { rec, ym }
      const addMonth = (k, obj) => { for (const id in (obj || {})) if (obj[id] && typeof obj[id] === 'object') rm[id] = { rec: { ...obj[id], id }, ym: k }; };
      if (months) await Promise.all([...months].map(async k => addMonth(k, await call(dbUrl('/milk/' + k, tok)))));
      else { const all = await call(dbUrl('/milk', tok)) || {}; for (const k in all) addMonth(k, all[k]); }

      // ----- merge: no awaits from here until the data is applied -----
      const patch = {}, undo = [], nb = { done: 1, milk: {} };
      let changed = false;
      const push = (path, val, coll, id) => { patch[path] = val; undo.push([coll, id]); };

      for (const c of CORE) {
        const b = base[c] || {}, R = core[c] && typeof core[c] === 'object' ? core[c] : {};
        const L = new Map(db[c].map(x => [x.id, x])), out = [];
        nb[c] = {};
        for (const id of new Set([...L.keys(), ...Object.keys(R), ...Object.keys(b)])) {
          const l = L.get(id), r = R[id] && typeof R[id] === 'object' ? { ...R[id], id } : null;
          if (l && !safeId(id)) { out.push(l); continue; }
          switch (decide(l, r, b[id])) {
            case 'same': out.push(l); nb[c][id] = hash(l); break;
            case 'takeR': out.push(r); nb[c][id] = hash(r); changed = true; break;
            case 'pushL': out.push(l); nb[c][id] = hash(l); push(`core/${c}/${id}`, l, c, id); break;
            case 'delLocal': changed = true; break;
            case 'delRemote': push(`core/${c}/${id}`, null, c, id); break;
          }
        }
        db[c] = out;
      }

      const inScope = k => !months || months.has(k);
      const Lm = new Map(db.milk.map(x => [x.id, x])), outM = [];
      for (const id of new Set([...Lm.keys(), ...Object.keys(rm), ...Object.keys(bm)])) {
        const l = Lm.get(id), rr = rm[id], be = bm[id], lym = l && month(l);
        const bym = be && be.split('|')[0], bh = be ? be.split('|')[1] : undefined;
        if ((l && !safeId(id)) || !((l && inScope(lym)) || rr || (be && inScope(bym)))) {   // outside this sync: leave alone
          if (l) outM.push(l); if (be) nb.milk[id] = be; continue;
        }
        const r = rr && rr.rec;
        switch (decide(l, r, bh)) {
          case 'same': outM.push(l); nb.milk[id] = lym + '|' + hash(l); break;
          case 'takeR': outM.push(r); nb.milk[id] = rr.ym + '|' + hash(r); changed = true; break;
          case 'pushL':
            outM.push(l); nb.milk[id] = lym + '|' + hash(l); push(`milk/${lym}/${id}`, l, 'milk', id);
            if (rr && rr.ym !== lym) patch[`milk/${rr.ym}/${id}`] = null;
            break;
          case 'delLocal': changed = true; break;
          case 'delRemote': push(`milk/${rr.ym}/${id}`, null, 'milk', id); break;
        }
      }
      db.milk = outM;

      const strip = s => { const o = { ...s }; for (const k of LOCAL_SETTINGS) delete o[k]; return o; };
      const ls = strip(db.settings), rs = core.settings && typeof core.settings === 'object' ? core.settings : null;
      const sd = decide(ls, rs, base.settings);
      if (sd === 'takeR') { db.settings = { ...db.settings, ...strip(rs) }; db = normalize(db); nb.settings = hash(strip(db.settings)); changed = true; }
      else if (sd === 'same') nb.settings = hash(ls);
      else { nb.settings = hash(ls); push('core/settings', ls, 'settings', null); }

      if (changed) { persist(); showChanges(); }
      // ----- data applied; now upload this phone's changes -----
      const entries = Object.entries(patch);
      try {
        for (let i = 0; i < entries.length; i += CHUNK) {
          await call(dbUrl('', tok), { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(Object.fromEntries(entries.slice(i, i + CHUNK))) });
        }
      } catch (e) {
        // Upload failed: remember everything except what still has to go up, so it is retried.
        for (const [c, id] of undo) {
          if (c === 'settings') { if (base.settings === undefined) delete nb.settings; else nb.settings = base.settings; }
          else if (base[c] && base[c][id] !== undefined) nb[c][id] = base[c][id]; else delete nb[c][id];
        }
        nb.done = base.done;
        write(BASE_KEY, nb);
        throw e;
      }
      write(BASE_KEY, nb);
      setAuth({ ...auth, last: Date.now() });
      setState('idle');
    } catch (e) {
      console.error(e);
      if (e.status === 400 && /TOKEN|USER_/.test(e.message)) { signOut(); }   // account removed or password changed elsewhere
      else setState(e instanceof TypeError || !navigator.onLine ? 'offline' : 'error');
      clearTimeout(timer); if (auth) timer = setTimeout(() => run(false), 60000);
    } finally {
      running = false;
      if (again) { again = false; touch(); }
    }
  }

  /* ---------- screen ---------- */
  function busyTyping() {
    const a = document.activeElement;
    return $('#dlg').open || $('#ask').open || (a && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName)) ||
      (ui.tab === 'entry' && ($('#eQty')?.value || $('#eCode')?.value));
  }
  function showChanges() { if (busyTyping()) pendingRender = true; else render(); }
  function setState(s) { state = s; paint(); }
  function statusText() {
    if (state === 'syncing') return t('syncing');
    if (state === 'offline') return t('syncOffline');
    if (state === 'error') return t('syncError');
    if (!auth || !auth.last) return t('syncing');
    return `${t('lastSync')}: ${new Intl.DateTimeFormat(locale(), { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }).format(new Date(auth.last))}`;
  }
  function paint(fromRender) {
    if (fromRender === true) pendingRender = false;
    const b = $('#syncBtn'); if (!b) return;
    b.hidden = !auth;
    b.className = 'btn btn-icon sync-' + state;
    b.innerHTML = ic({ idle: 'cloud', syncing: 'refresh-cw', offline: 'cloud-off', error: 'cloud-alert' }[state]);
    const s = $('#syncStatus'); if (s) s.textContent = statusText();
  }

  /* ---------- triggers ---------- */
  function touch() { if (!configured() || !auth) return; clearTimeout(timer); timer = setTimeout(() => run(false), 2500); }
  function start() {
    paint();
    if (!configured() || !auth) return;
    run(false);
    window.addEventListener('online', () => run(false));
    document.addEventListener('visibilitychange', () => { if (!document.hidden && Date.now() - (auth && auth.last || 0) > 30000) run(false); });
    setInterval(() => { if (!document.hidden && auth) { if (pendingRender && !busyTyping()) render(); run(false); } }, 120000);
  }

  return { configured, signedIn, sign, sendReset, signOut, reset, authMsg, run, touch, start, paint, statusText, email: () => auth && auth.email };
})();
