'use strict';
/* Storage for the app. Values are kept in memory and written through to IndexedDB, which allows
   hundreds of megabytes (localStorage stops near 5 MB). Falls back to localStorage if IndexedDB is unavailable.
   Wait for Store.ready before the first get(). Values are strings, as with localStorage. */
const Store = (() => {
  const PREFIX = 'milkCollection.v2';
  const mem = new Map();
  let idb = null, onFail = () => {};
  // Whether the newest value of each key reached the disk. Sync waits for this before it records "this was synced",
  // so a failed save can never later be mistaken for a deletion.
  const jobs = new Set(), seq = new Map(), bad = new Set();
  const FLAG = 'milkCollection.idb';   // set once this device has kept its data in IndexedDB
  let broken = false;

  const open = () => new Promise((res, rej) => {
    const r = indexedDB.open('milk-collection', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('kv');
    r.onsuccess = () => { const d = r.result; d.onversionchange = () => { try { d.close(); } catch (e) { /* ignore */ } }; res(d); };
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
      try { localStorage.setItem(FLAG, '1'); } catch (e) { /* ignore */ }
    } catch (e) {
      console.error(e); idb = null; mem.clear();
      // The data is in IndexedDB but it could not be opened or read this time. Starting with an empty register here
      // would look like everything was lost (and a sync could act on it), so the app stops and asks to be reopened.
      let had = false; try { had = localStorage.getItem(FLAG) === '1'; } catch (e2) { /* ignore */ }
      if (had) { broken = true; return; }
    }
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
    if (idb) {
      const n = (seq.get(k) || 0) + 1; seq.set(k, n);
      const job = (async () => {
        try { await tx('readwrite', st => st.put(v, k)); }
        catch (e1) {   // the connection may have been closed by the browser: open it again and write the newest value once more
          console.error(e1);
          try { try { idb.close(); } catch (e) { /* ignore */ } idb = await open(); await tx('readwrite', st => st.put(mem.has(k) ? mem.get(k) : v, k)); }
          catch (e2) { console.error(e2); if (seq.get(k) === n) bad.add(k); onFail(e2); return; }
        }
        if (seq.get(k) === n) bad.delete(k);
      })();
      jobs.add(job); job.finally(() => jobs.delete(job));
      return true;
    }
    try { localStorage.setItem(k, v); return true; } catch (e) { onFail(e); return false; }
  }
  function remove(k) {
    mem.delete(k);
    if (idb) tx('readwrite', st => st.delete(k)).catch(e => console.error(e));
    else try { localStorage.removeItem(k); } catch (e) { /* ignore */ }
  }
  /** Rough size of everything stored, in bytes. */
  const size = () => { let n = 0; for (const [k, v] of mem) n += k.length + v.length; return n; };

  /** Resolves when every write so far has finished: true if all of them are safely on disk. */
  const settled = async () => { while (jobs.size) await Promise.allSettled([...jobs]); return bad.size === 0; };
  return { ready, get, set, remove, size, settled, failing: () => bad.size > 0, get broken() { return broken; }, big: () => !!idb, set onFail(fn) { onFail = fn; } };
})();
