(function () {
  const DB_NAME = 'zyx_tracker';
  const STORE = 'wal';
  let dbPromise = null;
  let dbUnavailable = typeof indexedDB === 'undefined';
  const memoryStore = new Map();

  function openDB() {
    if (dbPromise) return dbPromise;
    if (dbUnavailable) return Promise.reject(new Error('IndexedDB unavailable'));
    dbPromise = new Promise((resolve, reject) => {
      let req;
      try {
        req = indexedDB.open(DB_NAME, 1);
      } catch (error) {
        dbUnavailable = true;
        reject(error);
        return;
      }
      req.onupgradeneeded = (e) => {
        const db = e.target.result;
        if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: 'event_id' });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => { dbPromise = null; dbUnavailable = true; reject(req.error); };
    });
    return dbPromise;
  }

  async function put(event) {
    if (!event) return false;
    try {
      const db = await openDB();
      return await new Promise((resolve, reject) => {
        const tx = db.transaction(STORE, 'readwrite');
        tx.objectStore(STORE).put(event);
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => reject(tx.error);
      });
    } catch (e) {
      dbUnavailable = true;
      memoryStore.set(event.event_id, event);
      return true;
    }
  }

  async function remove(eventId) {
    memoryStore.delete(eventId);
    if (dbUnavailable) return true;
    try {
      const db = await openDB();
      return await new Promise((resolve, reject) => {
        const tx = db.transaction(STORE, 'readwrite');
        tx.objectStore(STORE).delete(eventId);
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => reject(tx.error);
      });
    } catch (e) {
      dbUnavailable = true;
      return true;
    }
  }

  async function removeMany(eventIds) {
    if (!eventIds || !eventIds.length) return true;
    eventIds.forEach(id => memoryStore.delete(id));
    if (dbUnavailable) return true;
    try {
      const db = await openDB();
      return await new Promise((resolve, reject) => {
        const tx = db.transaction(STORE, 'readwrite');
        const store = tx.objectStore(STORE);
        eventIds.forEach(id => store.delete(id));
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => reject(tx.error);
      });
    } catch (e) {
      dbUnavailable = true;
      return true;
    }
  }

  async function all() {
    if (dbUnavailable) return Array.from(memoryStore.values());
    try {
      const db = await openDB();
      const records = await new Promise((resolve, reject) => {
        const tx = db.transaction(STORE, 'readonly');
        const req = tx.objectStore(STORE).getAll();
        req.onsuccess = () => resolve(req.result || []);
        req.onerror = () => reject(req.error);
      });
      return records.concat(Array.from(memoryStore.values()));
    } catch (e) {
      dbUnavailable = true;
      return Array.from(memoryStore.values());
    }
  }

  async function count() {
    return (await all()).length;
  }

  window.__zyxQueue = { put, remove, removeMany, all, count };
})();
