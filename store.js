'use strict';
/* Storage for the app. Values are kept in memory and written through to IndexedDB, which allows
   hundreds of megabytes (localStorage stops near 5 MB). Falls back to localStorage if IndexedDB is unavailable.
   Wait for Store.ready before the first get(). Values are strings, as with localStorage. */
const Store = (() => {
  const PREFIX = 'milkCollection.v2';
  const mem = new Map();
  let idb = null, onFail = () => {};

  const open = () => new Promise((res, rej) => {
    const r = indexedDB.open('milk-collection', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('kv');
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
    r.onblocked = () => rej(new Error('blocked'));
  });
  const tx = (mode, fn) => new Promise((res, rej) => {
    const t = idb.transaction('kv', mode);
    fn(t.objectStore('kv'));
    t.oncomplete = () => res(); t.onerror = () => rej(t.error); t.onabort = () => rej(t.error);
  });

  const ready = (async () => {
    try {
      idb = await open();
      await tx('readonly', st => { st.openCursor().onsuccess = e => { const c = e.target.result; if (c) { mem.set(c.key, c.value); c.continue(); } }; });
    } catch (e) { console.error(e); idb = null; }
    // Bring across anything saved by earlier versions in localStorage, then free that space.
    const old = [];
    try { for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); if (k && k.startsWith(PREFIX)) old.push(k); } } catch (e) { /* ignore */ }
    if (!idb) { for (const k of old) mem.set(k, localStorage.getItem(k)); return; }
    const move = old.filter(k => !mem.has(k));
    for (const k of move) mem.set(k, localStorage.getItem(k));
    try {
      if (move.length) await tx('readwrite', st => { for (const k of move) st.put(mem.get(k), k); });
      for (const k of old) localStorage.removeItem(k);
    } catch (e) { console.error(e); }
  })();

  function get(k) { return mem.has(k) ? mem.get(k) : null; }
  function set(k, v) {
    v = String(v); mem.set(k, v);
    if (idb) { tx('readwrite', st => st.put(v, k)).catch(e => { console.error(e); onFail(e); }); return true; }
    try { localStorage.setItem(k, v); return true; } catch (e) { onFail(e); return false; }
  }
  function remove(k) {
    mem.delete(k);
    if (idb) tx('readwrite', st => st.delete(k)).catch(e => console.error(e));
    else try { localStorage.removeItem(k); } catch (e) { /* ignore */ }
  }
  /** Rough size of everything stored, in bytes. */
  const size = () => { let n = 0; for (const [k, v] of mem) n += k.length + v.length; return n; };

  return { ready, get, set, remove, size, big: () => !!idb, set onFail(fn) { onFail = fn; } };
})();
