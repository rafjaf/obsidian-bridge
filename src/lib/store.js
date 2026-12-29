// IndexedDB key-value store, needed because folder handles can only be kept
// there. Settings live in chrome.storage.local.

const db = new Promise((resolve, reject) => {
  const req = indexedDB.open('obsidian-bridge', 1);
  req.onupgradeneeded = () => req.result.createObjectStore('kv');
  req.onsuccess = () => resolve(req.result);
  req.onerror = () => reject(req.error);
});

async function run(mode, fn) {
  const tx = (await db).transaction('kv', mode);
  const req = fn(tx.objectStore('kv'));
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve(req.result);
    tx.onabort = tx.onerror = () => reject(tx.error);
  });
}

export const get = (key) => run('readonly', (s) => s.get(key));
export const set = (key, value) => run('readwrite', (s) => s.put(value, key));
export const del = (key) => run('readwrite', (s) => s.delete(key));

/** Remember the Selected Folder. Another folder makes the cache and undo history void. */
export async function setFolder(handle) {
  const old = await get('folder');
  if (!old || !(await old.isSameEntry(handle).catch(() => false))) {
    await del('index');
    await del('undo');
    await chrome.storage.local.remove(['vault', 'base']);
  }
  await set('folder', handle);
  await notify();
}

/** Tell all open side bars that the folder, its access or the history changed. */
export const notify = () => chrome.storage.local.set({ revision: crypto.randomUUID() });
