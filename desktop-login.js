'use strict';
/* Google sign-in for the My Dairy Windows app. Google refuses sign-in inside app windows, so the app opens
   this page in the normal browser. After sign-in the Google ID token is posted straight back to the app,
   which listens only on this computer (127.0.0.1), and nowhere else. */
(async () => {
  const $ = s => document.getElementById(s);
  const KEY = 'milkDesktopLogin';
  const h = new URLSearchParams(location.hash.slice(1));
  if (h.get('port')) { sessionStorage.setItem(KEY, JSON.stringify({ port: h.get('port'), state: h.get('state') })); history.replaceState(null, '', location.pathname); }
  if (h.get('android')) { sessionStorage.setItem(KEY, JSON.stringify({ android: true, state: h.get('state') })); history.replaceState(null, '', location.pathname); }
  let ctx = null; try { ctx = JSON.parse(sessionStorage.getItem(KEY) || 'null'); } catch (e) { ctx = null; }
  const say = (title, msg) => { $('dlTitle').textContent = title; if (msg != null) $('dlMsg').textContent = msg; };
  const okCtx = ctx && (ctx.android ? /^[a-f0-9]{40}$/.test(ctx.state || '') : /^\d{2,5}$/.test(ctx.port) && /^[a-f0-9]{32,64}$/.test(ctx.state || ''));
  if (!okCtx) return say('Open this from the app', 'Tap "Continue with Google" in the My Dairy app.');
  const cfg = typeof SYNC_CONFIG === 'object' && SYNC_CONFIG ? SYNC_CONFIG : {};
  firebase.initializeApp({ apiKey: cfg.apiKey, authDomain: location.hostname.endsWith('.web.app') || location.hostname.endsWith('.firebaseapp.com') ? location.hostname : cfg.authDomain, projectId: cfg.projectId, appId: cfg.appId });
  const fa = firebase.auth();
  const provider = () => { const p = new firebase.auth.GoogleAuthProvider(); p.setCustomParameters({ prompt: 'select_account' }); return p; };
  async function send(cred) {
    const tok = cred && cred.idToken;
    if (!tok) return say('Could not sign in', 'Please try again.');
    try { await fa.signOut(); } catch (e) { /* the browser need not stay signed in */ }
    sessionStorage.removeItem(KEY);
    if (ctx.android) return sendAndroid(tok);
    say('Signed in', 'Going back to the My Dairy app…');
    const f = $('dlForm'); f.action = `http://127.0.0.1:${ctx.port}/done`; f.state.value = ctx.state; f.tok.value = tok;
    try { f.submit(); } catch (e) { console.error(e); }
    // If the browser holds the hand-back (it can ask about reaching apps on this computer), offer a button.
    setTimeout(() => { say('Almost done', 'Click the button to finish signing in to the My Dairy app.'); $('dlBack').hidden = false; }, 3000);
    $('dlBack').onclick = () => f.submit();
  }
  // Android app: leave the token under the one-time code the app is waiting for, then go back to the app.
  async function sendAndroid(tok) {
    say('Signing in…', '');
    try {
      const r = await fetch(`${cfg.databaseURL}/handoff/${ctx.state}.json`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ t: tok, at: { '.sv': 'timestamp' } }) });
      if (!r.ok) throw new Error('save ' + r.status);
    } catch (e) { console.error(e); return say('Could not sign in', 'Please check the internet and try again from the My Dairy app.'); }
    say('Signed in', 'Go back to the My Dairy app to finish.');
    const back = `intent://${location.hostname.replace('firebaseapp.com', 'web.app')}/#Intent;scheme=https;package=com.mydairy.milkregister;end`;
    $('dlBack').hidden = false; $('dlBack').onclick = () => { location.href = back; };
    setTimeout(() => { try { location.href = back; } catch (e) { /* the button is there */ } }, 400);
  }
  const go = async () => {
    $('dlGo').hidden = true; say('Signing in…');
    try { const r = await fa.signInWithPopup(provider()); return send(r.credential); }
    catch (e) {
      if (e && (e.code === 'auth/popup-blocked' || e.code === 'auth/operation-not-supported-in-this-environment')) { sessionStorage.setItem(KEY + '.r', '1'); return fa.signInWithRedirect(provider()); }
      say('Sign in was not finished', 'Click the button to try again.'); $('dlGo').hidden = false;
    }
  };
  $('dlGo').onclick = go;
  try {
    const r = await fa.getRedirectResult();
    if (r && r.credential) return send(r.credential);
  } catch (e) { console.error(e); }
  if (sessionStorage.getItem(KEY + '.r')) { sessionStorage.removeItem(KEY + '.r'); say('Sign in was not finished', 'Click the button to try again.'); $('dlGo').hidden = false; return; }
  // A fresh page has no click yet, so pop-ups may be blocked: go straight to Google instead.
  sessionStorage.setItem(KEY + '.r', '1'); fa.signInWithRedirect(provider());
})();
