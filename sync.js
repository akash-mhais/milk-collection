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
  let running = false, again = false, againFull = false, timer = 0, pendingRender = false;
  let dirty = true, fails = 0, portalDay = '';   // dirty: something was saved here since the last sync (true at start, to be sure)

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
    const res = await fetch(url, { ...opt, ...(typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? { signal: AbortSignal.timeout(90000) } : {}) });
    if (!res.ok) {
      const j = await res.json().catch(() => null);
      const e = new Error((j && j.error && (j.error.message || j.error)) || 'HTTP ' + res.status);
      e.status = res.status; throw e;
    }
    // A download that breaks off half-way must fail here. Read as "nothing in the cloud" it would make this phone
    // remove its own records.
    return res.json();
  }
  const netDown = e => e instanceof TypeError || (e && (e.name === 'TimeoutError' || e.name === 'AbortError' || e.name === 'SyntaxError')) || !navigator.onLine;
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
    // Google refuses to delete an account that signed in a while ago. Find that out before anything is removed,
    // or the cloud register would be gone while the account lives on.
    const at = Date.parse((await user.getIdTokenResult()).authTime || 0);
    if (!(Date.now() - at < 4 * 60000)) { const e = new Error('recent sign-in needed'); e.code = 'auth/requires-recent-login'; throw e; }
    // Farmers' read-only copies: those this phone published, and those any phone of this dairy may have published.
    const paths = new Map();
    const sent = read(PORTAL_KEY) || {};
    for (const id in sent) if (sent[id] && sent[id].path) paths.set((id.startsWith('g:') ? 'g:' : 'p:') + sent[id].path, 1);
    const cloudF = await call(dbUrl('/core/farmers', tok)).catch(() => null);   // another phone may have set up pages this one has not seen yet
    const allF = [...db.farmers, ...Object.entries(cloudF && typeof cloudF === 'object' ? cloudF : {}).map(([k, f]) => ({ ...(f && typeof f === 'object' ? f : {}), id: k }))];
    for (const f of allF) {
      const q = f.portal;
      if (q && /^[a-f0-9]{16,80}$/.test(q.token || '') && q.pin) paths.set('p:' + `${q.token}/${(await sha(q.token + ':' + q.pin)).slice(0, 40)}`, 1);
      const em = String(f.gmail || '').trim().toLowerCase();
      if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(em) && !/[#$\[\]\/]/.test(em) && safeId(f.id)) paths.set('g:' + `${em.replace(/\./g, ',')}/${uid}_${f.id}`, 1);
    }
    for (const k of paths.keys()) await call((k.startsWith('g:') ? fportalUrl : portalUrl)(k.slice(2), tok), { method: 'DELETE' }).catch(() => {});
    write(PORTAL_KEY, null);
    await call(rootUrl('profiles/' + uid, tok), { method: 'DELETE' }).catch(() => {});
    await call(rootUrl('dairies/' + uid, tok), { method: 'DELETE' });
    write(BASE_KEY, null);        // from here on nothing on this phone may be read as "deleted elsewhere"
    await user.delete();
    write(PLAN_KEY, null); Store.remove(LAST_UID_KEY);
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
    if (typeof GNative !== 'undefined' && GNative.ok()) GNative.resume(tok => window.milkGoogleToken(tok));
    if (window.MilkNative) {
      nativeHandlers();
      let t0 = 0; try { t0 = +sessionStorage.getItem(G_PEND) || 0; sessionStorage.removeItem(G_PEND); } catch (e) { /* ignore */ }
      if (t0 && Date.now() - t0 < 120000) setTimeout(() => { if (!user) window.dispatchEvent(new CustomEvent('milk-auth-error', { detail: { m: 'authFail', code: 'auth/native-reloaded' } })); }, 6000);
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
    const mine = gWait;
    setTimeout(() => { if (gWait === mine) { gDone(); gWait = null; rej({ code: 'auth/native-no-reply' }); } }, 180000);
    document.addEventListener('visibilitychange', vis);
    try { sessionStorage.setItem(G_PEND, String(Date.now())); } catch (e) { /* ignore */ }
    (window.MilkNative || window.MilkDesktop).googleSignIn();
  });
  async function google() {
    if (typeof GNative !== 'undefined' && GNative.ok()) return gToken(await GNative.start());   // Android app 10.3+: Google's account chooser inside the app
    if (window.MilkNative) { const e = new Error('update the app'); e.code = 'auth/update-app'; throw e; }   // an older Android app: its Google sign-in is no longer offered
    if (window.MilkDesktop) return nativeGoogle();   // phone app, or Windows app (signs in through the normal browser)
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
  function reset() { write(BASE_KEY, null); dirty = true; }
  /** Message key for a sign-in error, or '' when the person simply closed the window. */
  function authMsg(e) {
    const c = String(e && e.code || '');
    if (/popup-closed|cancelled-popup|user-cancelled|redirect-cancelled/.test(c)) return '';
    if (/update-app/.test(c)) return 'updateApp';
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
    const drop = async (kind, path) => {   // remove an old copy; if that fails it is remembered and tried again next time
      try { await call((kind === 'g' ? fportalUrl : portalUrl)(path, tok), { method: 'DELETE' }); }
      catch (e) { next[`x:${kind}:${path}`] = { path, del: kind }; }
    };
    for (const id in sent) if (sent[id] && sent[id].del) await drop(sent[id].del, sent[id].path);
    const put = async (key, kind, path, f) => {
      try {
        const payload = portalPayload(f), h = hash(payload), was = sent[key];
        if (!was || was.path !== path || was.h !== h) {
          await call((kind === 'g' ? fportalUrl : portalUrl)(path, tok), { method: 'PUT', headers: json, body: JSON.stringify({ ...payload, owner: auth.uid, updated: Date.now() }) });
          if (was && was.path !== path) await drop(kind, was.path);
        }
        next[key] = { path, h };
      } catch (e) { console.error(e); if (sent[key] && !sent[key].del) next[key] = sent[key]; }   // keep what is known; try again next sync
    };
    for (const f of db.farmers) {
      // Each farmer with a login gets a read-only copy at /portal/<secret link id>/<hash of link id + PIN>.
      const p = f.portal;
      if (p && /^[a-f0-9]{16,80}$/.test(p.token || '') && p.pin) await put(f.id, 'p', `${p.token}/${(await sha(p.token + ':' + p.pin)).slice(0, 40)}`, f);
      // Farmers with a Gmail on file read their copy after signing in with Google: fportal/<email>/<dairy>_<farmer>.
      const em = String(f.gmail || '').trim().toLowerCase();
      if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(em) && !/[#$\[\]\/]/.test(em) && safeId(f.id)) await put('g:' + f.id, 'g', `${em.replace(/\./g, ',')}/${auth.uid}_${f.id}`, f);
    }
    for (const id in sent) if (!next[id] && sent[id] && !sent[id].del) await drop(id.startsWith('g:') ? 'g' : 'p', sent[id].path);
    write(PORTAL_KEY, next);
  }

  /* ---------- the sync itself ----------
     Every upload also writes a small marker at revs/<this device>. A phone that finds all markers as it last saw them
     knows nothing changed in the cloud, so it does not download the register again: it only sends its own changes
     (fastPush). Once a day it still compares everything, and once a week every month of milk. */
  const logMonth = e => { const d = new Date(e.t || 0); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`; };
  const revKey = o => JSON.stringify(canon(o && typeof o === 'object' ? o : {}));
  const newRev = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  const baseSafe = async (nb, live) => { if (live() && (!Store.settled || await Store.settled()) && live()) write(BASE_KEY, nb); };   // only once the register itself is safely on disk
  async function patchUp(tok, entries) {
    for (let i = 0; i < entries.length; i += CHUNK) {
      await call(dbUrl('', tok), { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(Object.fromEntries(entries.slice(i, i + CHUNK))) });
    }
  }
  /** Sends this phone's changes when the cloud is known to be unchanged. Nothing on this phone is touched here. */
  async function fastPush(tok, base, revs, myDev, canWrite, live, wasDirty) {
    if (!wasDirty) return 'clean';
    const bm = base.milk || {}, patch = {}, set = [], del = [];
    for (const c of CORE) {
      const b = base[c] || {}, seen = new Set();
      for (const l of db[c]) {
        if (!safeId(l.id)) continue;
        seen.add(l.id); const h = hash(l);
        if (b[l.id] !== h) { patch[`core/${c}/${l.id}`] = l; set.push([c, l.id, h]); }
      }
      for (const id in b) if (!seen.has(id)) { patch[`core/${c}/${id}`] = null; del.push([c, id]); }
    }
    const ms = db.milk, n = ms.length, seenM = new Set();
    for (let i = 0; i < n; i++) {
      const l = ms[i]; if (!l || !safeId(l.id)) continue;
      seenM.add(l.id); const ym = month(l), cur = ym + '|' + hash(l), be = bm[l.id];
      if (be !== cur) { patch[`milk/${ym}/${l.id}`] = l; if (be && be.split('|')[0] !== ym) patch[`milk/${be.split('|')[0]}/${l.id}`] = null; set.push(['milk', l.id, cur]); }
      if (i % 4000 === 3999) {   // a big register: let the screen breathe
        await new Promise(r => setTimeout(r));
        if (!live()) return 'stale';
        if (db.milk !== ms) return 'again';
      }
    }
    for (const id in bm) if (!seenM.has(id)) { patch[`milk/${bm[id].split('|')[0]}/${id}`] = null; del.push(['milk', id]); }
    const ls = JSON.parse(JSON.stringify(strip(db.settings))), hs = hash(ls), setS = hs !== base.settings;
    if (setS) patch['core/settings'] = ls;
    const upd = new Set(base.logUp || []), sentLog = [];
    for (const e of db.log) if (safeId(e.id) && !upd.has(e.id)) { patch[`log/${logMonth(e)}/${e.id}`] = e; sentLog.push(e.id); }
    const entries = Object.entries(patch);
    if (!entries.length) return 'clean';
    if (!canWrite) return 'held';      // plan ended: the changes stay on this phone and go up after activation
    const rev = newRev(), touched = {};
    for (const [k] of entries) { const mm = /^milk\/([^/]+)\//.exec(k); if (mm) touched[mm[1]] = rev; }
    for (const ym in touched) entries.push([`mrev/${ym}`, rev]);
    entries.push([`revs/${myDev}`, rev]);   // last, so the marker only moves when everything before it went up
    await patchUp(tok, entries);
    if (!live()) return 'stale';
    const after = await call(dbUrl('/revs', tok)) || {};
    if (!live()) return 'stale';
    const expect = { ...revs, [myDev]: rev }, alone = revKey(after) === revKey(expect);
    const nb = base;
    for (const [c, id, h] of set) (nb[c] = nb[c] || {})[id] = h;
    for (const [c, id] of del) if (nb[c]) delete nb[c][id];
    if (setS) { nb.settings = hs; nb.settingsCopy = ls; }
    nb.logUp = [...(base.logUp || []), ...sentLog];
    nb.revs = alone ? expect : null;   // another phone uploaded at the same moment: compare everything next time
    if (alone) nb.mrev = { ...(base.mrev || {}), ...touched };
    await baseSafe(nb, live);
    return alone ? 'pushed' : 'again';
  }
  /** Both phones changed the settings: keep what this phone changed and take the rest from the cloud. */
  function mergeSettings(ls, rs, bc) {
    const out = { ...rs }, same = (a, b) => JSON.stringify(canon(a == null ? null : a)) === JSON.stringify(canon(b == null ? null : b));
    for (const k of new Set([...Object.keys(ls), ...Object.keys(bc)])) {
      if (same(ls[k], bc[k])) continue;
      if (k === 'rates' && ls.rates && rs.rates && bc.rates) { out.rates = { ...rs.rates }; for (const ty of ['cow', 'buffalo']) if (!same(ls.rates[ty], bc.rates[ty])) out.rates[ty] = ls.rates[ty]; }
      else if (ls[k] === undefined) delete out[k]; else out[k] = ls[k];
    }
    return out;
  }
  async function run(full) {
    if (!configured() || !auth || window.milkStale) return;
    if (running) { again = true; againFull = againFull || !!full; return; }
    running = true; setState('syncing');
    // Signing out, or signing in to another account, while this run is waiting for the network: it must stop there.
    const uid = auth.uid, live = () => !!auth && auth.uid === uid;
    const stale = () => { const e = new Error('account changed during sync'); e.code = 'sync/stale'; return e; };
    const wasDirty = dirty; dirty = false;
    try {
      const tok = await token();
      await planLoad(tok).catch(e => console.error(e));
      if (!live()) throw stale();
      const canWrite = plan().active;
      // What this phone last synced is remembered per account, even across sign-out, so that signing back in
      // still knows which records were deleted elsewhere. A different account starts from nothing.
      let base = read(BASE_KEY) || {};
      if (!base.uid && base.done && Store.get(LAST_UID_KEY) === auth.uid) base.uid = auth.uid;   // saved by a version before 4.1.1
      if (base.uid !== auth.uid) base = {};
      const bm = base.milk || {};
      if (!base.done || Date.now() - (base.fullAt || 0) > 30 * 864e5) full = true;   // every month of milk at least once a month, as a safety net
      const myDev = safeId(device().id) ? device().id : 'device';
      const revs = await call(dbUrl('/revs', tok)) || {};
      if (!live()) throw stale();
      const quiet = !full && base.done && base.revs && revKey(revs) === revKey(base.revs) && Date.now() - (base.at || 0) < 864e5;
      let outcome = '';
      if (quiet) {
        outcome = await fastPush(tok, base, revs, myDev, canWrite, live, wasDirty);
        if (outcome === 'stale') throw stale();
        if (outcome === 'again') { again = true; dirty = true; }
        if (outcome === 'held') dirty = true;
      } else {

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

      // Each upload marks the months of milk it changed (mrev/<yyyy-mm>). A month whose mark moved is compared too,
      // so an old entry corrected on another phone arrives here on the next ordinary sync.
      const mrev = await call(dbUrl('/mrev', tok)) || {};
      if (months) { const bmr = base.mrev || {}; for (const k in mrev) if (/^\d{4}-\d{2}$/.test(k) && mrev[k] !== bmr[k]) months.add(k); }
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
      if (!live()) throw stale();
      // This phone has synced many records and the cloud now shows none at all. That is not a normal deletion:
      // forget the sync record and start over, which only ever adds, instead of emptying this phone.
      if (base.done && CORE.reduce((k, c) => k + Object.keys(base[c] || {}).length, 0) > 20 && !CORE.some(c => core[c] && typeof core[c] === 'object' && Object.keys(core[c]).length)) {
        write(BASE_KEY, null); again = true; againFull = true; dirty = true;
        return;
      }

      // ----- merge: no awaits from here until the data is applied -----
      const patch = {}, undo = [], nb = { done: 1, uid: auth.uid, milk: {}, revs, at: Date.now(), fullAt: full ? Date.now() : base.fullAt || 0 };
      let changed = false, removed = 0;
      const goneF = new Map();   // farmers removed here because another phone deleted them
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
            case 'delLocal': changed = true; removed++; if (c === 'farmers') goneF.set(id, l); break;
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
          case 'delLocal': changed = true; removed++; break;
          case 'delRemote': push(`milk/${rr.ym}/${id}`, null, 'milk', id); break;
        }
      }
      db.milk = outM;
      // A farmer deleted on another phone who still has entries here (made offline on this phone) is kept, and sent back.
      if (goneF.size) {
        const used = new Set(); for (const m of db.milk) used.add(m.farmer); for (const x of db.txns) used.add(x.farmer);
        for (const [id, l] of goneF) if (used.has(id)) { db.farmers.push(l); nb.farmers[id] = hash(l); push(`core/farmers/${id}`, l, 'farmers', id); removed--; }
      }

      const ls = strip(db.settings), rs = core.settings && typeof core.settings === 'object' ? core.settings : null;
      const sd = decide(ls, rs, base.settings);
      if (sd === 'takeR') { db.settings = { ...db.settings, ...strip(rs) }; db = normalize(db); nb.settings = hash(strip(db.settings)); changed = true; }
      else if (sd === 'same') nb.settings = hash(ls);
      else if (rs && base.settingsCopy && base.settings !== undefined && hash(rs) !== base.settings) {
        // changed on both phones: key by key, so one phone's new rate chart is not undone by another phone's language change
        const m = mergeSettings(ls, strip(rs), base.settingsCopy), local = {};
        for (const k of LOCAL_SETTINGS) if (db.settings[k] !== undefined) local[k] = db.settings[k];
        db.settings = { ...m, ...local }; db = normalize(db);
        const ms = strip(db.settings); nb.settings = hash(ms); push('core/settings', ms, 'settings', null); changed = true;
      }
      else { nb.settings = hash(ls); push('core/settings', ls, 'settings', null); }
      nb.settingsCopy = JSON.parse(JSON.stringify(strip(db.settings)));

      // ----- edit history: kept by month at log/<yyyy-mm>/<id>. Entries are only ever added, never changed or
      // deleted in the cloud, so the full history stays there even if a phone loses or trims its copy. -----
      // What this phone has not sent yet is listed first, before anything from the cloud is added or the list is
      // shortened, so an entry made offline can never be dropped unsent.
      const upd = new Set(base.logUp || []), unsent = new Set();
      for (const e of db.log) if (safeId(e.id) && !upd.has(e.id)) { patch[`log/${logMonth(e)}/${e.id}`] = e; unsent.add(e.id); }
      const haveLog = new Set(db.log.map(x => x.id)), fresh = [];
      const addLog = e => { if (e && typeof e === 'object' && safeId(e.id) && !haveLog.has(e.id)) { fresh.push(e); haveLog.add(e.id); } };
      for (const ym in remoteLog) for (const id in (remoteLog[ym] || {})) addLog({ ...remoteLog[ym][id], id });
      if (core.log && typeof core.log === 'object') { for (const id in core.log) addLog({ ...core.log[id], id }); patch['core/log'] = null; }   // older versions kept it in core
      const known = [...haveLog];
      if (fresh.length) {
        let all = [...db.log, ...fresh].sort((p, q) => (p.t || 0) - (q.t || 0)), over = all.length - LOG_MAX;
        if (over > 0) all = all.filter(e => !(over > 0 && !unsent.has(e.id) && over--));   // oldest first, never an unsent one
        const had = new Set(db.log.map(e => e.id));
        if (all.length !== db.log.length || all.some(e => !had.has(e.id))) { db.log = all; changed = true; }   // only a real addition counts as a change
      }
      nb.logUp = known;
      if (changed && typeof tidyRecords === 'function') tidyRecords(db);   // what arrived is brought to the types the screens rely on
      if (removed >= 25 && typeof keepCopy === 'function') keepCopy('sync');   // many records removed by another phone: keep a copy of the register as it was (Backup > Saved copies)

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
      nb.mrev = mrev;
      if (entries.length) {
        const rev = newRev(), touched = {};
        for (const [k] of entries) { const mm = /^milk\/([^/]+)\//.exec(k); if (mm) touched[mm[1]] = rev; }
        for (const ym in touched) entries.push([`mrev/${ym}`, rev]);
        entries.push([`revs/${myDev}`, rev]);   // last, so the marker only moves when everything before it went up
        nb.revs = { ...revs, [myDev]: rev }; nb.mrev = { ...mrev, ...touched };
      }
      try {
        await patchUp(tok, entries);
      } catch (e) {
        // Upload failed: remember everything except what still has to go up, so it is retried.
        for (const [c, id] of undo) {
          if (c === 'settings') { if (base.settings === undefined) delete nb.settings; else nb.settings = base.settings; }
          else if (base[c] && base[c][id] !== undefined) nb[c][id] = base[c][id]; else delete nb[c][id];
        }
        nb.done = base.done; nb.logUp = base.logUp || []; nb.revs = revs; nb.mrev = base.mrev || {}; nb.fullAt = base.fullAt || 0;
        await baseSafe(nb, live);
        throw e;
      }
      if (!canWrite && Object.keys(patch).length) dirty = true;
      await baseSafe(nb, live);
      }   // end of the full comparison
      if (!live()) throw stale();
      if (canWrite) {
        if (outcome !== 'clean' || portalDay !== today()) { await publishPortals(tok).catch(e => console.error(e)); portalDay = today(); }
        await cloudCopy(tok).catch(e => console.error(e));
      }
      if (!live()) throw stale();
      await sendProfile(tok).catch(e => console.error(e));
      if (!live()) throw stale();
      setAuth({ ...auth, last: Date.now() });
      fails = 0;
      setState('idle');
    } catch (e) {
      dirty = true;
      if (e && e.code === 'sync/stale') return;   // the account changed under this run: nothing more to do, the new account syncs itself
      console.error(e);
      if (/user-token-expired|user-disabled|user-not-found/.test(String(e.code || ''))) signOut();   // account removed or password changed elsewhere
      else setState(netDown(e) ? 'offline' : 'error');
      // try again, but not every minute for ever: after 1, 2, 5, then every 15 minutes
      clearTimeout(timer); if (auth) timer = setTimeout(() => run(false), [60, 120, 300, 900][Math.min(fails++, 3)] * 1000);
    } finally {
      running = false;
      if (again) { const f = againFull; again = false; againFull = false; if (f) setTimeout(() => run(true), 300); else touch(); }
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
    const keys = Object.keys(await call(dbUrl('/snaps', tok) + '&shallow=true') || {}).filter(k => /^\d{4}-\d{2}-\d{2}$/.test(k)).sort();
    for (const k of keys.slice(0, Math.max(0, keys.length - 30))) await call(dbUrl('/snaps/' + k, tok), { method: 'DELETE' }).catch(() => {});   // the 30 newest stay, whatever this phone's clock says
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
  function touch() { dirty = true; if (!configured() || !auth) return; clearTimeout(timer); timer = setTimeout(() => run(false), 2500); }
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
