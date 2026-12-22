'use strict';
/* Cloud sync. Sign-in uses the Firebase Auth library (vendor/); data goes over the Realtime Database REST API.
   Every phone keeps its full copy and works offline. A sync fetches the cloud copy, merges
   record by record against what this phone last saw, then uploads only what changed here.
   Uses globals from app.js: db, ui, $, t, ic, locale, persist, render, normalize. */
const Sync = (() => {
  const AUTH_KEY = 'milkCollection.v2.auth', BASE_KEY = 'milkCollection.v2.base', LAST_UID_KEY = 'milkCollection.v2.lastUid', PORTAL_KEY = 'milkCollection.v2.portal';
  const cfg = typeof SYNC_CONFIG === 'object' && SYNC_CONFIG ? SYNC_CONFIG : {};
  const CORE = ['farmers', 'txns', 'expenses', 'sales', 'ptx', 'oadv', 'loans', 'stock'];   // history ('log') has its own path, see below
  const LOCAL_SETTINGS = ['theme', 'lastBackup'];   // stay on this phone only
  const CHUNK = 400;

  const read = k => { try { return JSON.parse(Store.get(k) || 'null'); } catch (e) { return null; } };
  const write = (k, v) => { if (v == null) Store.remove(k); else Store.set(k, JSON.stringify(v)); };

  let auth = null;               // { uid, label, last }: remembered so the screen is right before the library wakes up
  let fa = null, user = null, otp = null, verifier = null;
  let state = 'idle';            // idle | syncing | offline | error
  let running = false, again = false, timer = 0, pendingRender = false;

  const configured = () => !!(cfg.apiKey && cfg.databaseURL && typeof firebase !== 'undefined');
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
    if (!user) { const e = new TypeError('not ready'); throw e; }   // library still starting, or offline at launch
    return user.getIdToken();
  }
  const dbUrl = (path, tok) => `${cfg.databaseURL.replace(/\/$/, '')}/dairies/${auth.uid}${path}.json?${cfg.dbQuery || ''}auth=${encodeURIComponent(tok)}`;

  /* ---------- plan: 7-day free trial, then time added by activation codes ----------
     Kept in the cloud at subs/<uid> and checked there by the database rules: the trial start is the server's
     time and can be set only once, and a code can be used only once, by one account. An account whose time has
     run out can still read everything, but the cloud refuses changes until a code is entered. */
  const PLAN_KEY = 'milk.plan', LTRIAL_KEY = 'milk.trialLocal', TRIAL = 7 * 864e5;
  const rootUrl = (path, tok) => `${cfg.databaseURL.replace(/\/$/, '')}/${path}.json?${cfg.dbQuery || ''}auth=${encodeURIComponent(tok)}`;
  const TS = JSON.stringify({ '.sv': 'timestamp' });
  async function planLoad(tok) {
    let p = await call(rootUrl('subs/' + auth.uid, tok)) || {};
    if (!p.trial) { await call(rootUrl(`subs/${auth.uid}/trial`, tok), { method: 'PUT', body: TS }); p = await call(rootUrl('subs/' + auth.uid, tok)) || {}; }
    write(PLAN_KEY, { uid: auth.uid, trial: +p.trial || 0, until: +p.until || 0, codes: p.codes || {} });
  }
  /** { local, pending, trial, until, end, active, inTrial, daysLeft } */
  function plan() {
    let p;
    if (!auth) {
      let t0 = +Store.get(LTRIAL_KEY) || 0;
      if (!t0) { t0 = Date.now(); Store.set(LTRIAL_KEY, String(t0)); }
      p = { local: true, trial: t0, until: 0 };
    } else {
      p = read(PLAN_KEY);
      if (!p || p.uid !== auth.uid) return { pending: true, active: true };   // not checked yet: allowed until the first sync
    }
    const tEnd = p.trial + TRIAL, end = Math.max(tEnd, p.until || 0), now = Date.now();
    return { ...p, end, active: now < end, inTrial: now < tEnd && !(p.until > now), daysLeft: Math.max(0, Math.ceil((end - now) / 864e5)) };
  }
  async function redeem(raw) {
    const code = String(raw || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (!/^[A-Z0-9]{8,24}$/.test(code)) throw { code: 'bad' };
    const tok = await token();
    const cp = await call(rootUrl('coupons/' + code, tok));
    if (!cp || !cp.ms) throw { code: 'bad' };
    if (cp.usedBy) throw { code: 'used' };
    await planLoad(tok);
    await call(rootUrl(`subs/${auth.uid}/ping`, tok), { method: 'PUT', body: TS });
    const now = +await call(rootUrl(`subs/${auth.uid}/ping`, tok)), p = read(PLAN_KEY);
    const until = Math.max(now, p.until || 0, p.trial + TRIAL) + cp.ms;
    await call(rootUrl('', tok), { method: 'PATCH', body: JSON.stringify({
      [`coupons/${code}/usedBy`]: auth.uid, [`coupons/${code}/usedAt`]: { '.sv': 'timestamp' },
      [`subs/${auth.uid}/last`]: code, [`subs/${auth.uid}/codes/${code}`]: cp.m || 0, [`subs/${auth.uid}/until`]: until }) });
    await planLoad(tok);
    touch();
    return until;
  }
  /** Delete this account and its cloud register (Play Store rule). The plan record is kept so a trial is not given twice. */
  async function deleteAccount() {
    const tok = await token(), uid = auth.uid;
    const sent = read(PORTAL_KEY) || {};   // farmers' read-only copies published by this dairy
    for (const id in sent) await call((id.startsWith('g:') ? fportalUrl : portalUrl)(sent[id].path, tok), { method: 'DELETE' }).catch(() => {});
    write(PORTAL_KEY, null);
    await call(rootUrl('dairies/' + uid, tok), { method: 'DELETE' });
    await user.delete();          // may ask for a fresh sign-in: auth/requires-recent-login
    write(BASE_KEY, null); write(PLAN_KEY, null); Store.remove(LAST_UID_KEY);
    signOut();
  }

  /* ---------- profile for the owner's admin panel ----------
     Dairy name, devices, app version, last active time, counts and the latest history lines.
     Readable only by this account and by admins (database rules). */
  const PROF_KEY = 'milk.profSent';
  async function sendProfile(tok) {
    const d = device(), plat = window.MilkDesktop ? 'windows' : window.MilkNative ? 'android' : 'web';
    const prof = { name: db.settings.dairyName || '', email: auth.label || '', ver: APP_VERSION, lang: db.settings.lang, farmers: db.farmers.length, milk: db.milk.length,
      lastEntry: db.milk.reduce((m, x) => x.date > m ? x.date : m, ''), recent: db.log.slice(-10).map(e => ({ t: e.t, act: e.act, kind: e.kind, text: String(e.text || '').slice(0, 160), who: e.who || '', dev: e.dev || '' })) };
    const hh = hash({ prof, d: d.name }), last = read(PROF_KEY) || {};
    if (last.uid === auth.uid && last.h === hh && Date.now() - last.t < 5 * 60000) return;
    await call(rootUrl('profiles/' + auth.uid, tok), { method: 'PATCH', body: JSON.stringify({ ...prof, plat, dev: d.name, seen: { '.sv': 'timestamp' }, [`devs/${d.id}`]: { name: d.name, plat, ver: APP_VERSION, seen: { '.sv': 'timestamp' } } }) });
    write(PROF_KEY, { uid: auth.uid, h: hh, t: Date.now() });
  }

  /* ---------- sign in / out ---------- */
  function init() {
    if (!configured()) return;
    const sameSite = /\.(web\.app|firebaseapp\.com)$/.test(location.hostname);
    firebase.initializeApp({ apiKey: cfg.apiKey, authDomain: sameSite ? location.hostname : cfg.authDomain, projectId: cfg.projectId, appId: cfg.appId });
    fa = firebase.auth();
    if (cfg.emulator) fa.useEmulator(cfg.emulator, { disableWarnings: true });
    fa.useDeviceLanguage();
    fa.onAuthStateChanged(onUser);
    if (window.MilkNative && typeof GHand !== 'undefined') GHand.resume(tok => window.milkGoogleToken(tok));
    if (typeof GNative !== 'undefined' && GNative.ok()) GNative.resume(tok => window.milkGoogleToken(tok));
    if (window.MilkNative) {
      nativeHandlers();
      let t0 = 0; try { t0 = +sessionStorage.getItem(G_PEND) || 0; sessionStorage.removeItem(G_PEND); } catch (e) { /* ignore */ }
      if (t0 && Date.now() - t0 < 120000 && !(typeof GHand !== 'undefined' && GHand.waiting())) setTimeout(() => { if (!user) window.dispatchEvent(new CustomEvent('milk-auth-error', { detail: { m: 'authFail', code: 'auth/native-reloaded' } })); }, 6000);
    }
    fa.getRedirectResult().catch(e => { const m = authMsg(e); if (m) notify(t(m), 'error'); });
  }
  async function onUser(u) {
    if (!u) {
      user = null;
      if (auth) { setAuth(null); state = 'idle'; refresh(); }
      return;
    }
    const prev = Store.get(LAST_UID_KEY);
    if (prev && prev !== u.uid && (db.farmers.length || db.milk.length)) {
      // This phone still holds another account's register: never mix two dairies without asking.
      if (!await ask({ title: t('otherAccount'), text: t('otherAccountText'), ok: t('continue'), danger: true })) { fa.signOut(); return; }
    }
    user = u;
    const label = u.email || u.phoneNumber || u.displayName || '';
    if (!auth || auth.uid !== u.uid) setAuth({ uid: u.uid, label, last: 0 });
    Store.set(LAST_UID_KEY, u.uid);
    refresh();
    run(false);
  }
  const emailIn = (email, pw) => fa.signInWithEmailAndPassword(email, pw);
  const emailUp = (email, pw) => fa.createUserWithEmailAndPassword(email, pw);
  const sendReset = email => fa.sendPasswordResetEmail(email);
  // Inside the Android app Google sign-in is done by the phone itself, which hands back an ID token.
  // The token handler is always in place, so a token still signs in if the page was reloaded while the account picker was open.
  const G_PEND = 'milk.gPending';
  let gWait = null;
  const gDone = () => { try { sessionStorage.removeItem(G_PEND); } catch (e) { /* ignore */ } if (gWait) { clearTimeout(gWait.timer); document.removeEventListener('visibilitychange', gWait.vis); } };
  /** Signs in to Firebase with a Google ID token. Errors here are about the token, never a wrong password: keep their real code visible. */
  const gToken = tok => fa.signInWithCredential(firebase.auth.GoogleAuthProvider.credential(tok))
    .catch(e => { throw /network-request-failed/.test(e && e.code) ? e : { code: 'auth/gtoken:' + String(e && e.code || e && e.message || 'error').replace(/^auth\//, '').replace(/-/g, '_').slice(0, 60) }; });
  function nativeHandlers() {
    window.milkGoogleToken = tok => {
      const w = gWait; gDone(); gWait = null;
      const p = gToken(tok);
      if (w) p.then(w.res, w.rej);
      else p.catch(e => { console.error(e); const m = authMsg(e); if (m) window.dispatchEvent(new CustomEvent('milk-auth-error', { detail: { m, code: e && e.code } })); });
    };
    window.milkGoogleError = code => { const w = gWait; gDone(); gWait = null; if (w) w.rej({ code: code === 'cancel' ? 'auth/popup-closed-by-user' : 'auth/native-' + code }); };
  }
  const nativeGoogle = () => new Promise((res, rej) => {
    nativeHandlers();
    if (gWait) gDone();
    // When the app comes back from the account picker and no answer arrives, say so instead of doing nothing.
    const vis = () => { if (document.visibilityState === 'visible' && gWait) { clearTimeout(gWait.timer); gWait.timer = setTimeout(() => { const w = gWait; gDone(); gWait = null; if (w) w.rej({ code: 'auth/native-no-reply' }); }, 12000); } };
    gWait = { res, rej, vis, timer: 0 };
    document.addEventListener('visibilitychange', vis);
    try { sessionStorage.setItem(G_PEND, String(Date.now())); } catch (e) { /* ignore */ }
    (window.MilkNative || window.MilkDesktop).googleSignIn();
  });
  async function google() {
    if (typeof GNative !== 'undefined' && GNative.ok()) return gToken(await GNative.start());   // Android app 10.3+: Google's account chooser inside the app
    if (window.MilkNative && typeof GHand !== 'undefined') { GHand.start(); window.dispatchEvent(new CustomEvent('milk-auth-wait')); return; }   // older Android app: sign in through Chrome
    if (window.MilkNative || window.MilkDesktop) return nativeGoogle();   // phone app, or Windows app (signs in through the normal browser)
    const p = new firebase.auth.GoogleAuthProvider();
    p.setCustomParameters({ prompt: 'select_account' });
    // In the installed app a pop-up window is not available, so go through a full-page redirect.
    if (matchMedia('(display-mode: standalone)').matches || document.referrer.startsWith('android-app://')) return fa.signInWithRedirect(p);
    try { await fa.signInWithPopup(p); }
    catch (e) {
      if (e && (e.code === 'auth/popup-blocked' || e.code === 'auth/operation-not-supported-in-this-environment')) return fa.signInWithRedirect(p);
      throw e;
    }
  }
  async function phoneSend(number) {
    if (!verifier) verifier = new firebase.auth.RecaptchaVerifier('recap', { size: 'invisible' });
    try { otp = await fa.signInWithPhoneNumber(number, verifier); }
    catch (e) { try { verifier.clear(); } catch (x) { /* ignore */ } verifier = null; throw e; }
  }
  async function phoneVerify(code) { if (!otp) throw Object.assign(new Error('no otp'), { code: 'auth/invalid-verification-code' }); await otp.confirm(code); otp = null; }
  function signOut() {
    clearTimeout(timer); user = null; otp = null;
    setAuth(null); state = 'idle'; paint();
    if (fa) fa.signOut().catch(() => {});
  }
  /** Forget what was synced, so the next sync merges instead of deleting (used after a restore). */
  function reset() { write(BASE_KEY, null); }
  /** Message key for a sign-in error, or '' when the person simply closed the window. */
  function authMsg(e) {
    const c = String(e && e.code || '');
    if (/popup-closed|cancelled-popup|user-cancelled|redirect-cancelled/.test(c)) return '';
    if (/network-request-failed/.test(c) || e instanceof TypeError) return 'syncOffline';
    if (/email-already-in-use/.test(c)) return 'authExists';
    if (/weak-password/.test(c)) return 'authWeak';
    if (/invalid-credential|wrong-password|user-not-found|invalid-email|invalid-login/.test(c)) return 'authBad';
    if (/operation-not-allowed|billing-not-enabled|unauthorized-domain/.test(c)) return 'authOff';
    if (/invalid-phone-number|missing-phone-number/.test(c)) return 'phoneBad';
    if (/invalid-verification-code|missing-verification-code|code-expired/.test(c)) return 'otpBad';
    if (/too-many-requests|quota-exceeded/.test(c)) return 'tooMany';
    return 'authFail';
  }

  /* ---------- farmer pages ---------- */
  // Each farmer with a login gets a read-only copy at /portal/<secret link id>/<hash of link id + PIN>.
  async function sha(s) {
    const b = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
    return [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, '0')).join('');
  }
  const fportalUrl = (path, tok) => `${cfg.databaseURL.replace(/\/$/, '')}/fportal/${path}.json?${cfg.dbQuery || ''}auth=${encodeURIComponent(tok)}`;
  const portalUrl = (path, tok) => `${cfg.databaseURL.replace(/\/$/, '')}/portal/${path}.json?${cfg.dbQuery || ''}auth=${encodeURIComponent(tok)}`;
  async function publishPortals(tok) {
    const sent = read(PORTAL_KEY) || {}, next = {};
    const json = { 'Content-Type': 'application/json' };
    for (const f of db.farmers) {
      const p = f.portal;
      if (!p || !/^[a-f0-9]{16,80}$/.test(p.token || '') || !p.pin) continue;
      const path = `${p.token}/${(await sha(p.token + ':' + p.pin)).slice(0, 40)}`, payload = portalPayload(f), h = hash(payload);
      const was = sent[f.id];
      if (!was || was.path !== path || was.h !== h) {
        await call(portalUrl(path, tok), { method: 'PUT', headers: json, body: JSON.stringify({ ...payload, owner: auth.uid, updated: Date.now() }) });
        if (was && was.path !== path) await call(portalUrl(was.path, tok), { method: 'DELETE' }).catch(() => {});
      }
      next[f.id] = { path, h };
      write(PORTAL_KEY, { ...sent, ...next });
    }
    // Farmers with a Gmail on file read their copy after signing in with Google: fportal/<email>/<dairy>_<farmer>.
    for (const f of db.farmers) {
      const em = String(f.gmail || '').trim().toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(em) || /[#$\[\]\/]/.test(em)) continue;
      const path = `${em.replace(/\./g, ',')}/${auth.uid}_${f.id}`, payload = portalPayload(f), h = hash(payload), k = 'g:' + f.id, was = sent[k];
      if (!was || was.path !== path || was.h !== h) {
        await call(fportalUrl(path, tok), { method: 'PUT', headers: json, body: JSON.stringify({ ...payload, owner: auth.uid, updated: Date.now() }) });
        if (was && was.path !== path) await call(fportalUrl(was.path, tok), { method: 'DELETE' }).catch(() => {});
      }
      next[k] = { path, h };
      write(PORTAL_KEY, { ...sent, ...next });
    }
    for (const id in sent) if (!next[id]) await call((id.startsWith('g:') ? fportalUrl : portalUrl)(sent[id].path, tok), { method: 'DELETE' }).catch(() => {});
    write(PORTAL_KEY, next);
  }

  /* ---------- the sync itself ---------- */
  async function run(full) {
    if (!configured() || !auth) return;
    if (running) { again = true; return; }
    running = true; setState('syncing');
    try {
      const tok = await token();
      await planLoad(tok).catch(e => console.error(e));
      const canWrite = plan().active;
      // What this phone last synced is remembered per account, even across sign-out, so that signing back in
      // still knows which records were deleted elsewhere. A different account starts from nothing.
      let base = read(BASE_KEY) || {};
      if (!base.uid && base.done && Store.get(LAST_UID_KEY) === auth.uid) base.uid = auth.uid;   // saved by a version before 4.1.1
      if (base.uid !== auth.uid) base = {};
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
      const remoteLog = {};
      if (months) {
        const d = new Date(), ym = x => `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}`;
        await Promise.all([ym(d), ym(new Date(d.getFullYear(), d.getMonth() - 1, 1))].map(async k => { remoteLog[k] = await call(dbUrl('/log/' + k, tok)); }));
      } else Object.assign(remoteLog, await call(dbUrl('/log', tok)) || {});
      const rm = {};   // id -> { rec, ym }
      const addMonth = (k, obj) => { for (const id in (obj || {})) if (obj[id] && typeof obj[id] === 'object') rm[id] = { rec: { ...obj[id], id }, ym: k }; };
      if (months) await Promise.all([...months].map(async k => addMonth(k, await call(dbUrl('/milk/' + k, tok)))));
      else { const all = await call(dbUrl('/milk', tok)) || {}; for (const k in all) addMonth(k, all[k]); }

      // ----- merge: no awaits from here until the data is applied -----
      const patch = {}, undo = [], nb = { done: 1, uid: auth.uid, milk: {} };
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

      const ls = strip(db.settings), rs = core.settings && typeof core.settings === 'object' ? core.settings : null;
      const sd = decide(ls, rs, base.settings);
      if (sd === 'takeR') { db.settings = { ...db.settings, ...strip(rs) }; db = normalize(db); nb.settings = hash(strip(db.settings)); changed = true; }
      else if (sd === 'same') nb.settings = hash(ls);
      else { nb.settings = hash(ls); push('core/settings', ls, 'settings', null); }

      // ----- edit history: kept by month at log/<yyyy-mm>/<id>. Entries are only ever added, never changed or
      // deleted in the cloud, so the full history stays there even if a phone loses or trims its copy. -----
      const lym = e => { const d = new Date(e.t || 0); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`; };
      const haveLog = new Set(db.log.map(x => x.id)), addLog = e => { if (e && typeof e === 'object' && safeId(e.id) && !haveLog.has(e.id)) { db.log.push(e); haveLog.add(e.id); changed = true; } };
      for (const ym in remoteLog) for (const id in (remoteLog[ym] || {})) addLog({ ...remoteLog[ym][id], id });
      if (core.log && typeof core.log === 'object') { for (const id in core.log) addLog({ ...core.log[id], id }); patch['core/log'] = null; }   // older versions kept it in core
      if (changed) { db.log.sort((p, q) => (p.t || 0) - (q.t || 0)); if (db.log.length > LOG_MAX) db.log = db.log.slice(-LOG_MAX); }
      const upd = new Set(base.logUp || []);
      for (const e of db.log) if (safeId(e.id) && !upd.has(e.id)) patch[`log/${lym(e)}/${e.id}`] = e;
      nb.logUp = db.log.map(e => e.id);

      if (changed) { persist(); markSettings(); showChanges(); }
      // ----- data applied; now upload this phone's changes -----
      const entries = canWrite ? Object.entries(patch) : [];
      if (!canWrite && Object.keys(patch).length) {   // plan ended: keep this phone's changes and send them after activation
        for (const [c, id] of undo) {
          if (c === 'settings') { if (base.settings === undefined) delete nb.settings; else nb.settings = base.settings; }
          else if (base[c] && base[c][id] !== undefined) nb[c][id] = base[c][id]; else delete nb[c][id];
        }
        nb.logUp = base.logUp || [];
      }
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
        nb.done = base.done; nb.logUp = base.logUp || [];
        write(BASE_KEY, nb);
        throw e;
      }
      write(BASE_KEY, nb);
      if (canWrite) {
        await publishPortals(tok).catch(e => console.error(e));
        await cloudCopy(tok).catch(e => console.error(e));
      }
      await sendProfile(tok).catch(e => console.error(e));
      setAuth({ ...auth, last: Date.now() });
      setState('idle');
    } catch (e) {
      console.error(e);
      if (/user-token-expired|user-disabled|user-not-found/.test(String(e.code || ''))) signOut();   // account removed or password changed elsewhere
      else setState(e instanceof TypeError || !navigator.onLine ? 'offline' : 'error');
      clearTimeout(timer); if (auth) timer = setTimeout(() => run(false), 60000);
    } finally {
      running = false;
      if (again) { again = false; touch(); }
    }
  }

  /* ---------- daily cloud copies ----------
     Once a day, after a sync, the whole register (compressed) is saved at snaps/<date>; 30 days are kept.
     A wrong delete or edit that reaches every phone can still be undone from one of these. */
  const COPY_KEY = 'milkCollection.v2.cloudCopy';
  const strip = s => { const o = { ...s }; for (const k of LOCAL_SETTINGS) delete o[k]; return o; };
  async function cloudCopy(tok) {
    const day = today(), mark = auth.uid + '|' + day;
    if (Store.get(COPY_KEY) === mark || (!db.farmers.length && !db.milk.length)) return;
    const o = { ...db, settings: strip(db.settings) };
    await call(dbUrl('/snaps/' + day, tok), { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ t: Date.now(), dev: device().name, n: counts(o), z: await pack(JSON.stringify(o)) }) });
    Store.set(COPY_KEY, mark);
    const keys = Object.keys(await call(dbUrl('/snaps', tok) + '&shallow=true') || {}), cut = addDays(day, -30);
    for (const k of keys) if (k < cut) await call(dbUrl('/snaps/' + k, tok), { method: 'DELETE' }).catch(() => {});
  }
  /** Cloud copies, newest first: [{ d, t, n }]. */
  async function copies() {
    const tok = await token();
    const keys = Object.keys(await call(dbUrl('/snaps', tok) + '&shallow=true') || {}).sort().reverse();
    return Promise.all(keys.map(async d => { const [tt, n] = await Promise.all([call(dbUrl(`/snaps/${d}/t`, tok)), call(dbUrl(`/snaps/${d}/n`, tok))]); return { d, t: tt, n }; }));
  }
  async function copy(d) { const tok = await token(); return unpack(await call(dbUrl(`/snaps/${d}/z`, tok))); }

  /* ---------- screen ---------- */
  function busyTyping() {
    const a = document.activeElement;
    return $('#dlg').open || $('#ask').open || (a && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName)) ||
      (ui.tab === 'entry' && ($('#eQty')?.value || $('#eCode')?.value));
  }
  function showChanges() { if (busyTyping()) pendingRender = true; else render(); }
  /** Sign-in state changed: redraw unless the person is in the middle of typing an entry. */
  function refresh() { if ($('#dlg').open || $('#ask').open || (ui.tab === 'entry' && ($('#eQty')?.value || $('#eCode')?.value))) { pendingRender = true; paint(); } else render(); }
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
    auth = read(AUTH_KEY);
    paint();
    if (!configured()) return;
    init();
    window.addEventListener('online', () => run(false));
    document.addEventListener('visibilitychange', () => { if (!document.hidden && Date.now() - (auth && auth.last || 0) > 30000) run(false); });
    setInterval(() => { if (!document.hidden && auth) { if (pendingRender && !busyTyping()) render(); run(false); } }, 120000);
  }

  return { uid: () => auth && auth.uid, who: () => (user && user.displayName) || '', plan, redeem, deleteAccount, copies, copy, configured, signedIn, emailIn, emailUp, google, phoneSend, phoneVerify, sendReset, signOut, reset, authMsg, run, touch, start, paint, statusText,
    phoneOn: () => !!cfg.phone, email: () => auth && auth.label };
})();
