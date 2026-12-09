/* Unified Multi-User Data, Auth & Media Client:
 * - Auth: HttpOnly session cookies via /api/auth/*
 * - Database: User-partitioned Neon Postgres (/api/journals, /api/pages)
 * - Storage: User-partitioned Cloudflare R2 (/api/upload, /api/media/users/<uid>/...)
 * - Offline cache: Partitioned per-user IndexedDB (mocha-cache-<userId>)
 */
window.PaperAPI = (() => {
  const DB_VER = 1;
  let dbCacheName = null;
  let dbPromise = null;
  let dbConfigured = false;
  let storageReady = false;
  let currentUser = null;

  function openIDB() {
    const targetName = currentUser ? `mocha-cache-${currentUser.id}` : 'mocha-cache-local';
    if (dbPromise && dbCacheName === targetName) return dbPromise;
    dbCacheName = targetName;
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(targetName, DB_VER);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains('journals')) db.createObjectStore('journals', { keyPath: 'id' });
        if (!db.objectStoreNames.contains('pages')) {
          db.createObjectStore('pages', { keyPath: 'id' }).createIndex('journalId', 'journalId');
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    return dbPromise;
  }

  async function idbTx(storeName, mode, fn) {
    const db = await openIDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, mode);
      const req = fn(tx.objectStore(storeName));
      tx.oncomplete = () => resolve(req ? req.result : undefined);
      tx.onerror = () => reject(tx.error);
    });
  }

  const Local = {
    getAllJournals: () => idbTx('journals', 'readonly', (s) => s.getAll()),
    putJournal: (j) => idbTx('journals', 'readwrite', (s) => s.put(j)),
    async deleteJournal(id) {
      const pages = await Local.getPages(id);
      const db = await openIDB();
      return new Promise((resolve, reject) => {
        const tx = db.transaction(['journals', 'pages'], 'readwrite');
        tx.objectStore('journals').delete(id);
        const ps = tx.objectStore('pages');
        pages.forEach((p) => ps.delete(p.id));
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    },
    async getPages(journalId) {
      const list = await idbTx('pages', 'readonly', (s) => s.index('journalId').getAll(journalId));
      return (list || []).sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
    },
    putPage: (p) => idbTx('pages', 'readwrite', (s) => s.put(p)),
    deletePage: (id) => idbTx('pages', 'readwrite', (s) => s.delete(id))
  };

  async function apiFetch(path, opts = {}) {
    const res = await fetch(path, { credentials: 'same-origin', ...opts });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(data.error || `HTTP ${res.status}`);
      err.status = res.status;
      throw err;
    }
    return data;
  }

  const API = {
    isCloudSynced: () => Boolean(dbConfigured && currentUser),
    hasR2Storage: () => storageReady,
    isDbConfigured: () => dbConfigured,
    getUser: () => currentUser,
    requiresAuth: () => Boolean(dbConfigured && !currentUser),

    async init() {
      try {
        if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
      } catch {}

      try {
        const me = await apiFetch('/api/auth/me');
        dbConfigured = Boolean(me.db);
        storageReady = Boolean(me.storage);
        currentUser = me.user || null;
      } catch {
        dbConfigured = false;
        storageReady = false;
        currentUser = null;
      }
      return { cloud: dbConfigured && Boolean(currentUser), db: dbConfigured, storage: storageReady, user: currentUser };
    },

    async signup({ name, email, password }) {
      const data = await apiFetch('/api/auth/signup', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name, email, password })
      });
      currentUser = data.user;
      dbConfigured = data.db !== undefined ? Boolean(data.db) : true;
      if (data.storage !== undefined) storageReady = Boolean(data.storage);
      dbPromise = null;
      return data.user;
    },

    async login({ email, password }) {
      const data = await apiFetch('/api/auth/login', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email, password })
      });
      currentUser = data.user;
      dbConfigured = data.db !== undefined ? Boolean(data.db) : true;
      if (data.storage !== undefined) storageReady = Boolean(data.storage);
      dbPromise = null;
      return data.user;
    },

    async logout() {
      try {
        await apiFetch('/api/auth/logout', { method: 'POST' });
      } catch {}
      currentUser = null;
      dbPromise = null;
    },

    async getCachedJournals() {
      try {
        return (await Local.getAllJournals()) || [];
      } catch {
        return [];
      }
    },

    async getAllJournals() {
      if (dbConfigured) {
        if (!currentUser) return [];
        const { journals } = await apiFetch('/api/journals');
        Promise.all(journals.map((j) => Local.putJournal(j))).catch(() => {});
        return journals;
      }
      return Local.getAllJournals();
    },

    async saveJournal(journal) {
      if (dbConfigured) {
        const { journal: saved } = await apiFetch('/api/journals', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(journal)
        });
        await Local.putJournal(saved);
        return saved;
      }
      await Local.putJournal(journal);
      return journal;
    },

    async deleteJournal(id) {
      if (dbConfigured) {
        await apiFetch(`/api/journals/${encodeURIComponent(id)}`, { method: 'DELETE' });
      }
      await Local.deleteJournal(id);
    },

    async getPages(journalId) {
      if (dbConfigured) {
        if (!currentUser) return [];
        const { pages } = await apiFetch(`/api/journals/${encodeURIComponent(journalId)}/pages`);
        for (const p of pages) await Local.putPage(p);
        return pages;
      }
      return Local.getPages(journalId);
    },

    async savePage(page) {
      if (dbConfigured) {
        const { page: saved } = await apiFetch('/api/pages', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(page)
        });
        await Local.putPage(saved);
        return saved;
      }
      await Local.putPage(page);
      return page;
    },

    async reorderPages(journalId, pages) {
      for (let i = 0; i < pages.length; i++) {
        pages[i].order = i;
        await Local.putPage(pages[i]);
      }
      if (dbConfigured) {
        await apiFetch('/api/pages/reorder', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ journalId, orderedIds: pages.map((p) => p.id) })
        });
      }
    },

    async deletePage(id) {
      if (dbConfigured) {
        await apiFetch(`/api/pages/${encodeURIComponent(id)}`, { method: 'DELETE' });
      }
      await Local.deletePage(id);
    },

    async uploadMedia(blob, folder = 'photos') {
      if (storageReady) {
        const res = await fetch(`/api/upload?folder=${encodeURIComponent(folder)}`, {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'content-type': blob.type || 'image/webp' },
          body: blob
        });
        if (res.ok) {
          const data = await res.json();
          return { url: data.url, storedIn: 'r2' };
        }
        if (res.status === 401) throw new Error('Please sign in first.');
      }
      const dataUrl = await window.WebPConverter.blobToDataURL(blob);
      return { url: dataUrl, storedIn: 'local' };
    },

    async exportBackup() {
      const journals = await API.getAllJournals();
      const pages = [];
      for (const j of journals) pages.push(...(await API.getPages(j.id)));
      return JSON.stringify({ version: 2, exportedAt: new Date().toISOString(), journals, pages });
    },

    async importBackup(jsonText) {
      const data = JSON.parse(jsonText);
      if (!data || !Array.isArray(data.journals) || !Array.isArray(data.pages)) {
        throw new Error('Invalid backup file');
      }
      // Re-ID imported journals/pages cleanly for the current user account so IDs never collide
      const idMap = new Map();
      for (const j of data.journals) {
        const newId = `j-${crypto.randomUUID ? crypto.randomUUID().slice(0, 12) : Date.now().toString(36) + Math.random().toString(36).slice(2, 6)}`;
        idMap.set(j.id, newId);
        await API.saveJournal({ ...j, id: newId });
      }
      for (const p of data.pages) {
        const newJid = idMap.get(p.journalId);
        if (!newJid) continue;
        const newPid = `p-${crypto.randomUUID ? crypto.randomUUID().slice(0, 12) : Date.now().toString(36) + Math.random().toString(36).slice(2, 6)}`;
        await API.savePage({ ...p, id: newPid, journalId: newJid });
      }
      return { journals: data.journals.length, pages: data.pages.length };
    }
  };

  return API;
})();
