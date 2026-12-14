// Tiny IndexedDB key-value store. Values may be anything structured-cloneable,
// including the Drive folder handle.
let dbPromise;
function db() {
  dbPromise ??= new Promise((resolve, reject) => {
    const r = indexedDB.open('unterrichts-cockpit', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('kv');
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
  return dbPromise;
}

export async function get(key) {
  const r = (await db()).transaction('kv').objectStore('kv').get(key);
  return new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

// Writes several keys in one transaction, so data and metadata never get out of step.
export async function put(entries) {
  const tx = (await db()).transaction('kv', 'readwrite');
  for (const [k, v] of Object.entries(entries)) tx.objectStore('kv').put(v, k);
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = tx.onabort = () => reject(tx.error);
  });
}
