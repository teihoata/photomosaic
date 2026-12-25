/**
 * A small in-memory stand-in for IndexedDB: just what project-store.js uses.
 * Writes are applied only when a transaction commits, as in a browser.
 * `quota` is the most blob bytes it will hold. `refusesBlobs` is Safari's
 * private browsing: a transaction that would keep a Blob fails.
 */
export function fakeIndexedDB({ quota = Infinity, refusesBlobs = false } = {}) {
  const stores = new Map();
  const idb = { stores, transactions: [], quota };
  const later = (fn) => queueMicrotask(fn);

  // As in a browser, transactions over the same stores run one after another.
  let turn = Promise.resolve();

  function transaction(names, mode) {
    let draft = null;
    let done;
    const mine = turn;
    turn = new Promise((resolve) => (done = resolve));
    const queue = [];
    let over = false;
    const tx = {
      error: null,
      abort() {
        if (over) return;
        over = true;
        mine.then(() => {
          done();
          tx.onabort?.();
        });
      },
      objectStore(name) {
        let data = null;
        const request = (work) => {
          const r = {};
          queue.push(() => {
            data = draft.get(name);
            r.result = work();
            r.onsuccess?.({ target: r });
          });
          return r;
        };
        return {
          get: (key) => request(() => data.get(key)),
          getAllKeys: () => request(() => [...data.keys()]),
          put: (value, key) => request(() => void data.set(key, copy(value))),
          delete: (key) => request(() => void data.delete(key)),
          clear: () => request(() => data.clear()),
        };
      },
    };
    const step = () => {
      if (over) return;
      const next = queue.shift();
      if (next) {
        next();
        return later(step);
      }
      over = true;
      done();
      const kept = [...(draft.get("blobs")?.values() || [])];
      if (mode === "readwrite" && refusesBlobs && kept.some((b) => b instanceof Blob)) {
        tx.error = new DOMException("Error preparing Blob/File data", "UnknownError");
        return tx.onabort?.();
      }
      const bytes = kept.reduce((n, b) => n + (b.size ?? b.bytes.byteLength), 0);
      if (mode === "readwrite" && bytes > idb.quota) {
        tx.error = new DOMException("Full", "QuotaExceededError");
        return tx.onabort?.();
      }
      if (mode === "readwrite") {
        for (const [n, data] of draft) stores.set(n, data);
        idb.transactions.push(names);
      }
      tx.oncomplete?.();
    };
    mine.then(() => {
      draft = new Map(names.map((n) => [n, new Map(stores.get(n))]));
      step();
    });
    return tx;
  }

  const db = {
    createObjectStore: (name) => stores.set(name, new Map()),
    transaction,
    close() {},
  };
  let made = false;
  idb.open = () => {
    const request = { result: db };
    later(() => {
      if (!made) request.onupgradeneeded?.();
      made = true;
      request.onsuccess?.();
    });
    return request;
  };
  return idb;
}

// Blobs are immutable, so they can be kept as they are.
const copy = (value) => (value instanceof Blob ? value : structuredClone(value));
