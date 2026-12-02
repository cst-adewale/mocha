/* Unified Data & Media Client:
 * - Primary: Cloudflare Worker API -> Neon Postgres (DB) + Cloudflare R2 (WebP Storage)
 * - Automatic offline / unconfigured fallback: local IndexedDB (PWA offline support)
 */
window.PaperAPI = (() => {
  const DB_NAME = 'paper-offline-cache';
  const DB_VER = 1;
  let dbPromise = null;
  let cloudReady = false;
  let storageReady = false;

  function openIDB() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VER);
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
    deletePage: (id) => idbTx('pages', 'readwrite', (s) => s.delete(id)),
    getAllPages: () => idbTx('pages', 'readonly', (s) => s.getAll())
  };

  async function apiFetch(path, opts = {}) {
    const res = await fetch(path, opts);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json();
  }

  const API = {
    isCloudSynced: () => cloudReady,
    hasR2Storage: () => storageReady,

    async init() {
      try {
        if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
      } catch {}

      try {
        const health = await apiFetch('/api/health');
        cloudReady = Boolean(health.db);
        storageReady = Boolean(health.storage);
      } catch {
        cloudReady = false;
        storageReady = false;
      }
      return { cloud: cloudReady, storage: storageReady };
    },

    async getAllJournals() {
      if (cloudReady) {
        try {
          const { journals } = await apiFetch('/api/journals');
          // Mirror locally for instant offline access
          for (const j of journals) await Local.putJournal(j);
          return journals;
        } catch {
          cloudReady = false;
        }
      }
      return Local.getAllJournals();
    },

    async saveJournal(journal) {
      await Local.putJournal(journal);
      if (cloudReady) {
        try {
          const { journal: saved } = await apiFetch('/api/journals', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(journal)
          });
          return saved;
        } catch {
          cloudReady = false;
        }
      }
      return journal;
    },

    async deleteJournal(id) {
      await Local.deleteJournal(id);
      if (cloudReady) {
        try {
          await apiFetch(`/api/journals/${encodeURIComponent(id)}`, { method: 'DELETE' });
        } catch {
          cloudReady = false;
        }
      }
    },

    async getPages(journalId) {
      if (cloudReady) {
        try {
          const { pages } = await apiFetch(`/api/journals/${encodeURIComponent(journalId)}/pages`);
          for (const p of pages) await Local.putPage(p);
          return pages;
        } catch {
          cloudReady = false;
        }
      }
      return Local.getPages(journalId);
    },

    async savePage(page) {
      await Local.putPage(page);
      if (cloudReady) {
        try {
          const { page: saved } = await apiFetch('/api/pages', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(page)
          });
          return saved;
        } catch {
          cloudReady = false;
        }
      }
      return page;
    },

    async reorderPages(journalId, pages) {
      for (let i = 0; i < pages.length; i++) {
        pages[i].order = i;
        await Local.putPage(pages[i]);
      }
      if (cloudReady) {
        try {
          await apiFetch('/api/pages/reorder', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ journalId, orderedIds: pages.map((p) => p.id) })
          });
        } catch {
          cloudReady = false;
        }
      }
    },

    async deletePage(id) {
      await Local.deletePage(id);
      if (cloudReady) {
        try {
          await apiFetch(`/api/pages/${encodeURIComponent(id)}`, { method: 'DELETE' });
        } catch {
          cloudReady = false;
        }
      }
    },

    // Upload lightweight WebP blob to Cloudflare R2; falls back to inline WebP dataURL if offline
    async uploadMedia(blob, folder = 'photos') {
      if (storageReady) {
        try {
          const res = await fetch(`/api/upload?folder=${encodeURIComponent(folder)}`, {
            method: 'POST',
            headers: { 'content-type': blob.type || 'image/webp' },
            body: blob
          });
          if (res.ok) {
            const data = await res.json();
            return { url: data.url, storedIn: 'r2' };
          }
        } catch {}
      }
      const dataUrl = await window.WebPConverter.blobToDataURL(blob);
      return { url: dataUrl, storedIn: 'local' };
    },

    async exportBackup() {
      const journals = await API.getAllJournals();
      const pages = [];
      for (const j of journals) {
        const ps = await API.getPages(j.id);
        pages.push(...ps);
      }
      return JSON.stringify({ version: 2, exportedAt: new Date().toISOString(), journals, pages });
    },

    async importBackup(jsonText) {
      const data = JSON.parse(jsonText);
      if (!data || !Array.isArray(data.journals) || !Array.isArray(data.pages)) {
        throw new Error('Invalid backup file');
      }
      for (const j of data.journals) await API.saveJournal(j);
      for (const p of data.pages) await API.savePage(p);
      return { journals: data.journals.length, pages: data.pages.length };
    }
  };

  return API;
})();
