// Offline queue in IndexedDB: recordings or typed entries made without
// internet are kept on the device and processed when the connection returns.
const DB = 'classvoice';
const STORE = 'queue';

function open() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: 'id' });
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function run(mode, fn) {
  const db = await open();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, mode);
    const out = fn(tx.objectStore(STORE));
    tx.oncomplete = () => resolve(out?.result ?? out);
    tx.onerror = () => reject(tx.error);
  });
}

export const queue = {
  add: (item) => run('readwrite', (s) => s.put({ id: crypto.randomUUID(), createdAt: Date.now(), ...item })),
  all: () => run('readonly', (s) => s.getAll()),
  remove: (id) => run('readwrite', (s) => s.delete(id)),
};
