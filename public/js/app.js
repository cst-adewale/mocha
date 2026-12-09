/* Paper PWA — App Controller (Neon DB + Cloudflare R2 Storage + Paper Exact Chrome) */
(() => {
  const $ = (id) => document.getElementById(id);
  const uid = (p) => `${p}-${crypto.randomUUID ? crypto.randomUUID().slice(0, 12) : Date.now().toString(36) + Math.random().toString(36).slice(2, 6)}`;

  const ICON_CLOUD_OK = '<svg viewBox="0 0 24 24"><path d="M6.5 17.5h11a4 4 0 0 0 .8-7.9A5.5 5.5 0 0 0 7.6 8.3 3.8 3.8 0 0 0 6.5 17.5z"/><path d="M9.8 13l1.7 1.7 3.3-3.5"/></svg>';
  const ICON_CLOUD_OFF = '<svg viewBox="0 0 24 24"><path d="M3 3l18 18"/><path d="M9.5 7.4A5.5 5.5 0 0 1 18.3 9.6 4 4 0 0 1 20.5 16"/><path d="M16 17.5H6.5a3.8 3.8 0 0 1-.8-7.5"/></svg>';

  let journals = [];
  let pagesCache = new Map();
  let sortMode = 0; // 0: Recent, 1: A-Z, 2: Pages
  let gridOpen = false;
  let bookView = null;
  let editor = null;
  let editingJournalId = null;
  let pendingCustomCoverUrl = null;
  let pendingCoverPromise = null;
  let deferredInstallPrompt = null;

  let toastTimer = null;
  function toast(msg) {
    const el = $('toast');
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), 2200);
  }

  let authMode = 'login'; // 'login' | 'signup'

  async function boot() {
    registerPWA();
    bookView = new window.Paper3D.Engine($('stage3d'), {
      onStateChange: syncChrome,
      onRequestOpenJournal: (idx) => openJournalByIndex(idx),
      onRequestCloseJournal: () => closeCurrentJournal(),
      onTapCoverBadge: (idx) => openJournalSettings(journals[idx]),
      onTapOpenSpread: (jIdx, pIdx) => openPageInEditor(journals[jIdx], pIdx)
    });

    editor = new window.PageEditor.Studio({
      onRequestAddPhoto: () => openPhotoImporter(),
      onSave: handleEditorSave
    });

    wireUI();
    wireAuthUI();

    const status = await window.PaperAPI.init();
    updateSyncStatusUI(status);

    if (window.PaperAPI.requiresAuth()) {
      showAuthGate('login');
      return;
    }

    await loadUserWorkspace();
  }

  const pagesPending = new Map();

  async function ensurePagesLoaded(journalId) {
    if (pagesCache.has(journalId)) return pagesCache.get(journalId);
    if (pagesPending.has(journalId)) return pagesPending.get(journalId);
    const req = window.PaperAPI.getPages(journalId)
      .then((ps) => {
        pagesCache.set(journalId, ps);
        const j = journals.find((item) => item.id === journalId);
        if (j) j.pageCount = ps.length;
        return ps;
      })
      .finally(() => pagesPending.delete(journalId));
    pagesPending.set(journalId, req);
    return req;
  }

  async function loadUserWorkspace() {
    pagesCache.clear();
    pagesPending.clear();

    // 1. Paint cached journals for this account immediately (zero blank screen on repeat sign-in)
    const cached = await window.PaperAPI.getCachedJournals();
    if (cached.length) {
      journals = cached;
      applySort();
      await bookView.setJournals(journals, journals[0]?.id);
      $('authOverlay').hidden = true;
    }

    // 2. Fetch authoritative journals from Neon (or seed starter journals in parallel for new accounts)
    let stored = await window.PaperAPI.getAllJournals();
    if (!stored.length) {
      const seeded = await seedDemoData();
      journals = seeded.journals;
      for (const j of journals) {
        const ps = seeded.pages.filter((p) => p.journalId === j.id).sort((a, b) => a.order - b.order);
        pagesCache.set(j.id, ps);
        j.pageCount = ps.length;
      }
    } else {
      journals = stored;
    }

    applySort();
    await bookView.setJournals(journals, journals[0]?.id);
    $('authOverlay').hidden = true;

    // 3. Prefetch pages in the background without blocking book rendering
    Promise.all(journals.map((j) => ensurePagesLoaded(j.id).catch(() => []))).then(() => {
      const cur = journals[bookView.getActiveJournalIndex()];
      if (cur && bookView.mode === 'carousel') {
        const count = cur.pageCount || 0;
        $('headerCount').textContent = `${count} ${count === 1 ? 'Page' : 'Pages'}`;
      }
    });
  }

  function showAuthGate(mode = 'login') {
    authMode = mode;
    const isSignup = mode === 'signup';
    $('tabLogin').classList.toggle('active', !isSignup);
    $('tabSignup').classList.toggle('active', isSignup);
    $('authNameField').hidden = !isSignup;
    $('authName').required = isSignup;
    $('authPassword').autocomplete = isSignup ? 'new-password' : 'current-password';
    $('authSubmit').textContent = isSignup ? 'Create Account' : 'Sign In';
    $('authSubtitle').textContent = isSignup
      ? 'Create your private Mocha journal space'
      : 'Sign in to open and create your journals';
    $('authError').hidden = true;
    $('authOverlay').hidden = false;
  }

  function requireSignedInForWrite() {
    if (window.PaperAPI.requiresAuth()) {
      showAuthGate('signup');
      toast('Sign in or create an account first');
      return false;
    }
    return true;
  }

  function wireAuthUI() {
    $('tabLogin').onclick = () => showAuthGate('login');
    $('tabSignup').onclick = () => showAuthGate('signup');
    $('authCloseBtn').onclick = () => { $('authOverlay').hidden = true; };
    $('authOverlay').addEventListener('click', (e) => {
      if (e.target === $('authOverlay')) $('authOverlay').hidden = true;
    });

    $('authForm').onsubmit = async (e) => {
      e.preventDefault();
      const errEl = $('authError');
      errEl.hidden = true;
      const btn = $('authSubmit');
      btn.disabled = true;
      btn.textContent = authMode === 'signup' ? 'Creating account…' : 'Signing in…';

      try {
        const email = $('authEmail').value.trim();
        const password = $('authPassword').value;
        if (authMode === 'signup') {
          await window.PaperAPI.signup({ name: $('authName').value.trim(), email, password });
        } else {
          await window.PaperAPI.login({ email, password });
        }
        $('authForm').reset();
        const user = window.PaperAPI.getUser();
        updateSyncStatusUI({
          cloud: window.PaperAPI.isCloudSynced(),
          db: window.PaperAPI.isDbConfigured(),
          storage: window.PaperAPI.hasR2Storage(),
          user
        });
        btn.textContent = 'Loading journals…';
        await loadUserWorkspace();
        toast(`Welcome, ${user.name}!`);
      } catch (err) {
        errEl.textContent = err.message || 'Authentication failed';
        errEl.hidden = false;
      } finally {
        btn.disabled = false;
        btn.textContent = authMode === 'signup' ? 'Create Account' : 'Sign In';
      }
    };

    async function performSignOut() {
      $('menuModal').hidden = true;
      if (bookView.mode === 'open') closeCurrentJournal();
      await window.PaperAPI.logout();
      journals = [];
      pagesCache.clear();
      await bookView.setJournals([]);
      updateSyncStatusUI({
        cloud: false,
        db: window.PaperAPI.isDbConfigured(),
        storage: window.PaperAPI.hasR2Storage(),
        user: null
      });
      showAuthGate('login');
      toast('Signed out');
    }

    $('menuSignOut').onclick = performSignOut;
    $('btnAuthAction').onclick = () => {
      if (window.PaperAPI.getUser()) performSignOut();
      else showAuthGate('login');
    };
  }

  function updateSyncStatusUI(status) {
    $('syncIcon').innerHTML = status.cloud ? ICON_CLOUD_OK : ICON_CLOUD_OFF;
    const user = status.user || window.PaperAPI.getUser();
    const pill = $('authStatusPill');
    if (user) {
      $('accountCard').hidden = false;
      $('acctName').textContent = user.name;
      $('acctEmail').textContent = user.email;
      pill.classList.add('signed-in');
      $('authLabel').textContent = user.name.split(/\s+/)[0] || 'Signed in';
      $('btnAuthAction').textContent = 'Sign out';
    } else {
      $('accountCard').hidden = true;
      pill.classList.remove('signed-in');
      $('authLabel').textContent = status.db ? 'Not signed in' : 'Local mode';
      $('btnAuthAction').textContent = 'Sign in';
    }

    if (status.cloud && status.storage) {
      $('syncStatusTitle').textContent = 'Cloud Sync Active';
      $('syncStatusDesc').textContent = 'Private account · Neon Postgres + Cloudflare R2';
    } else if (status.cloud) {
      $('syncStatusTitle').textContent = 'Account Synced · Local Media';
      $('syncStatusDesc').textContent = 'Connected to Neon Postgres (add R2 keys for cloud media)';
    } else if (status.db) {
      $('syncStatusTitle').textContent = 'Sign In Required';
      $('syncStatusDesc').textContent = 'Authenticate to sync with Neon + Cloudflare R2';
    } else {
      $('syncStatusTitle').textContent = 'Offline Local Mode';
      $('syncStatusDesc').textContent = 'Connect Neon + Cloudflare R2 for multi-user accounts';
    }
  }

  async function seedDemoData() {
    const starter = window.PaperTemplates.createStarterData();
    const savedJournals = await Promise.all(starter.journals.map((j) => window.PaperAPI.saveJournal(j)));
    const savedPages = await Promise.all(starter.pages.map((p) => window.PaperAPI.savePage(p)));
    return { journals: savedJournals, pages: savedPages };
  }

  function applySort() {
    if (sortMode === 0) journals.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    else if (sortMode === 1) journals.sort((a, b) => (a.title || '').localeCompare(b.title || ''));
    else journals.sort((a, b) => (b.pageCount || 0) - (a.pageCount || 0));
  }

  function syncChrome(st) {
    const isOpen = st.mode === 'open';
    const j = journals[st.journalIndex];
    if (!j) return;

    const count = isOpen ? st.pageCount : (j.pageCount || 0);
    $('headerTitle').textContent = j.title || 'Untitled';
    $('headerCount').textContent = `${count} ${count === 1 ? 'Page' : 'Pages'}`;

    $('btnLibrary').hidden = isOpen;
    $('btnSpreadView').hidden = !isOpen;
    $('btnGridView').hidden = !isOpen;
    $('btnSort').hidden = isOpen;

    $('btnSpreadView').classList.toggle('ring-active', isOpen && !gridOpen);
    $('btnGridView').classList.toggle('ring-active', isOpen && gridOpen);
    $('btnShare').disabled = count === 0;
  }

  async function openJournalByIndex(idx) {
    const j = journals[idx];
    if (!j) return;
    const pages = await ensurePagesLoaded(j.id);
    gridOpen = false;
    $('gridOverlay').hidden = true;
    await bookView.openJournal(idx, pages);
  }

  function closeCurrentJournal() {
    gridOpen = false;
    $('gridOverlay').hidden = true;
    bookView.closeJournal();
  }

  async function toggleGrid(show) {
    if (bookView.mode !== 'open') return;
    gridOpen = show;
    $('gridOverlay').hidden = !show;
    $('btnSpreadView').classList.toggle('ring-active', !gridOpen);
    $('btnGridView').classList.toggle('ring-active', gridOpen);
    if (gridOpen) await renderGridView();
  }

  async function renderGridView() {
    const j = journals[bookView.getActiveJournalIndex()];
    if (!j) return;
    const pages = pagesCache.get(j.id) || [];
    const grid = $('spreadGrid');
    grid.innerHTML = '';
    let dragFrom = -1;

    for (let i = 0; i < pages.length; i++) {
      const thumb = await window.PaperTemplates.renderSpreadCanvas(pages[i], 512, 352);
      const card = document.createElement('div');
      card.className = 'grid-card';
      card.draggable = true;
      card.innerHTML = `<img src="${thumb.toDataURL('image/webp', 0.85)}" alt="Page ${i + 1}" /><span class="grid-num">${i + 1}</span>`;
      card.onclick = () => { toggleGrid(false); bookView.focusPage(i); openPageInEditor(j, i); };

      card.addEventListener('dragstart', () => { dragFrom = i; card.classList.add('dragging'); });
      card.addEventListener('dragend', () => card.classList.remove('dragging'));
      card.addEventListener('dragover', (e) => { e.preventDefault(); card.classList.add('drag-over'); });
      card.addEventListener('dragleave', () => card.classList.remove('drag-over'));
      card.addEventListener('drop', async (e) => {
        e.preventDefault();
        card.classList.remove('drag-over');
        if (dragFrom < 0 || dragFrom === i) return;
        const [moved] = pages.splice(dragFrom, 1);
        pages.splice(i, 0, moved);
        await window.PaperAPI.reorderPages(j.id, pages);
        await bookView.setOpenPages(pages, i);
        await renderGridView();
        toast('Pages reordered');
      });
      grid.appendChild(card);
    }

    const add = document.createElement('button');
    add.className = 'grid-add';
    add.innerHTML = '<span style="font-size:26px;line-height:1">＋</span><span>New Page</span>';
    add.onclick = () => addNewPage();
    grid.appendChild(add);
  }

  async function openPageInEditor(journal, pageIdx) {
    if (!requireSignedInForWrite()) return;
    if (!journal) return;
    let pages = pagesCache.get(journal.id) || [];
    if (!pages.length) {
      await addNewPage();
      pages = pagesCache.get(journal.id) || [];
      pageIdx = 0;
    }
    await editor.open(pages[pageIdx] || pages[0], journal.bgOpen);
  }

  async function handleEditorSave(savedPage) {
    const j = journals[bookView.getActiveJournalIndex()];
    if (!j) return;
    const pages = pagesCache.get(j.id) || [];
    const idx = pages.findIndex((p) => p.id === savedPage.id);
    if (idx >= 0) pages[idx] = savedPage;
    await window.PaperAPI.savePage(savedPage);
    j.updatedAt = Date.now();
    await window.PaperAPI.saveJournal(j);
    await bookView.setOpenPages(pages, idx >= 0 ? idx : 0);
    if (gridOpen) await renderGridView();
    toast('Saved');
  }

  async function addNewPage() {
    if (!requireSignedInForWrite()) return;
    const j = journals[bookView.getActiveJournalIndex()];
    if (!j) return;
    const pages = pagesCache.get(j.id) || [];
    const p = { id: uid('p'), journalId: j.id, order: pages.length, template: 'cream', meta: {}, items: [], inkDataUrl: null };
    pages.push(p);
    pagesCache.set(j.id, pages);
    j.pageCount = pages.length;
    j.updatedAt = Date.now();
    await window.PaperAPI.savePage(p);
    await window.PaperAPI.saveJournal(j);
    await bookView.setOpenPages(pages, pages.length - 1);
    if (gridOpen) await renderGridView();
    toast('Page added');
  }

  async function addNewJournal() {
    if (!requireSignedInForWrite()) return;
    const themes = [
      ['#64B278', '#48995F', '#7E7C9E', '#444B6E'],
      ['#B5A37B', '#F5B82E', '#817E9C', '#444B6E'],
      ['#5B8AD4', '#3D69B0', '#7B8AA8', '#3B5682'],
      ['#E08468', '#BE6246', '#837E9C', '#464B6C']
    ];
    const t = themes[journals.length % themes.length];
    const j = {
      id: uid('j'),
      title: 'Journal',
      date: new Date().toISOString().slice(0, 10),
      desc: '',
      coverColor: t[0], spineColor: t[1], coverImage: null, showCoverTitle: false,
      bgShelf: t[2], bgOpen: t[3],
      pageCount: 0, createdAt: Date.now(), updatedAt: Date.now()
    };
    await window.PaperAPI.saveJournal(j);
    journals.unshift(j);
    pagesCache.set(j.id, []);
    await bookView.setJournals(journals, j.id);
    openJournalSettings(j, true);
  }

  function openJournalSettings(journal, isNew = false) {
    if (!journal) return;
    editingJournalId = journal.id;
    pendingCustomCoverUrl = null;
    pendingCoverPromise = null;
    $('journalModalTitle').textContent = isNew ? 'New Journal' : 'Journal Details';
    $('jmTitle').value = journal.title || '';
    $('jmDate').value = journal.date || new Date().toISOString().slice(0, 10);
    $('jmDesc').value = journal.desc || '';
    $('jmCoverCol').value = journal.coverColor || '#64B278';
    $('jmSpineCol').value = journal.spineColor || '#48995F';
    $('jmBgShelf').value = journal.bgShelf || '#7E7C9E';
    $('jmBgOpen').value = journal.bgOpen || '#444B6E';
    $('jmCoverStat').textContent = '';
    $('jmCoverPreviewRow').hidden = true;
    $('jmSave').disabled = false;
    $('jmSave').textContent = 'Save Changes';

    const sel = $('jmPresetCover');
    if (!journal.coverImage) {
      sel.value = 'solid';
      $('jmRemoveCover').hidden = true;
    } else if ([...sel.options].some((o) => o.value === journal.coverImage)) {
      sel.value = journal.coverImage;
      $('jmRemoveCover').hidden = true;
    } else {
      sel.value = 'custom';
      $('jmCoverPreviewImg').src = journal.coverImage;
      $('jmCoverStat').textContent = 'Current cover photo';
      $('jmCoverPreviewRow').hidden = false;
      $('jmRemoveCover').hidden = false;
    }
    $('journalModal').hidden = false;
  }

  async function saveJournalSettings() {
    const j = journals.find((x) => x.id === editingJournalId);
    if (!j) return;
    const saveBtn = $('jmSave');
    saveBtn.disabled = true;
    saveBtn.textContent = 'Saving…';

    try {
      // If user clicked Save while custom cover was still converting/uploading, wait for it!
      if (pendingCoverPromise) await pendingCoverPromise;

      j.title = $('jmTitle').value.trim() || 'Journal';
      j.date = $('jmDate').value;
      j.desc = $('jmDesc').value.trim();
      j.coverColor = $('jmCoverCol').value;
      j.spineColor = $('jmSpineCol').value;
      j.bgShelf = $('jmBgShelf').value;
      j.bgOpen = $('jmBgOpen').value;
      j.updatedAt = Date.now();

      const sel = $('jmPresetCover').value;
      if (sel === 'solid') j.coverImage = null;
      else if (sel === 'custom') {
        if (pendingCustomCoverUrl) j.coverImage = pendingCustomCoverUrl;
      } else {
        j.coverImage = sel;
      }

      await window.PaperAPI.saveJournal(j);
      await bookView.updateJournalCover(j.id, j);
      $('headerTitle').textContent = j.title;
      $('journalModal').hidden = true;
      toast('Saved');
    } catch (err) {
      toast('Save failed: ' + err.message);
    } finally {
      saveBtn.disabled = false;
      saveBtn.textContent = 'Save Changes';
    }
  }

  function openPhotoImporter() {
    $('convLog').innerHTML = '';
    $('photoModal').hidden = false;
  }

  async function processPhotoFiles(files) {
    const quality = Number($('convQuality').value);
    const maxSide = Number($('convMaxSide').value);
    const sharpen = $('convSharpen').checked;
    const frame = $('convFrame').value;

    for (const file of files) {
      const li = document.createElement('li');
      li.innerHTML = `<span class="fname">${esc(file.name)}</span><span class="fstat">Preparing…</span>`;
      $('convLog').prepend(li);
      await new Promise((r) => setTimeout(r, 10));

      try {
        const res = await window.WebPConverter.convert(file, { quality, maxSide, sharpen });
        li.querySelector('.fstat').textContent = 'Uploading…';
        const uploaded = await window.PaperAPI.uploadMedia(res.blob, 'photos');
        li.querySelector('.fstat').innerHTML = `<span class="saved">Added</span>`;

        editor.addPhotoItem({
          url: uploaded.url,
          width: res.width,
          height: res.height,
          frame,
          caption: file.name.replace(/\.[^.]+$/, '').slice(0, 32)
        });
      } catch (err) {
        li.querySelector('.fstat').innerHTML = `<span style="color:#c93b3b">${esc(err.message)}</span>`;
      }
    }
  }

  async function handleShare() {
    const j = journals[bookView.getActiveJournalIndex()];
    if (!j) return;
    const pages = await ensurePagesLoaded(j.id);
    if (!pages.length) return;

    if (bookView.mode === 'open') {
      const pIdx = bookView.getActivePageIndex();
      const c = await window.PaperTemplates.renderSpreadCanvas(pages[pIdx], 2048, 1408);
      c.toBlob((blob) => {
        if (!blob) return;
        downloadBlob(blob, `${slug(j.title)}-page-${pIdx + 1}.webp`);
        toast(`Exported Page ${pIdx + 1}`);
      }, 'image/webp', 0.92);
    } else {
      const imgs = [];
      for (const p of pages) {
        const c = await window.PaperTemplates.renderSpreadCanvas(p, 1536, 1056);
        imgs.push(c.toDataURL('image/webp', 0.9));
      }
      const w = window.open('', '_blank');
      if (!w) { toast('Allow popups to export PDF'); return; }
      w.document.write(`<!doctype html><html><head><title>${esc(j.title)}</title><style>body{margin:0}img{width:100%;display:block;page-break-after:always}@page{size:landscape;margin:0}</style></head><body>${imgs.map((s) => `<img src="${s}"/>`).join('')}<script>onload=()=>print()<\/script></body></html>`);
      w.document.close();
    }
  }

  async function handleDelete() {
    const jIdx = bookView.getActiveJournalIndex();
    const j = journals[jIdx];
    if (!j) return;

    if (bookView.mode === 'open') {
      const pages = pagesCache.get(j.id) || [];
      if (!pages.length) return;
      const pIdx = bookView.getActivePageIndex();
      if (!confirm(`Delete page ${pIdx + 1}?`)) return;
      const [removed] = pages.splice(pIdx, 1);
      await window.PaperAPI.deletePage(removed.id);
      j.pageCount = pages.length;
      await window.PaperAPI.saveJournal(j);
      await bookView.setOpenPages(pages, Math.min(pIdx, Math.max(0, pages.length - 1)));
      if (gridOpen) await renderGridView();
      toast('Page deleted');
    } else {
      if (journals.length <= 1) { toast('Keep at least one journal'); return; }
      if (!confirm(`Delete "${j.title}" and all its pages?`)) return;
      await window.PaperAPI.deleteJournal(j.id);
      journals.splice(jIdx, 1);
      pagesCache.delete(j.id);
      await bookView.setJournals(journals, journals[Math.min(jIdx, journals.length - 1)]?.id);
      toast('Journal deleted');
    }
  }

  function wireUI() {
    $('btnLibrary').onclick = () => bookView.focusJournal(0);
    $('btnSpreadView').onclick = () => {
      if (gridOpen) toggleGrid(false);
      else closeCurrentJournal();
    };
    $('btnGridView').onclick = () => toggleGrid(!gridOpen);

    $('btnSort').onclick = async () => {
      sortMode = (sortMode + 1) % 3;
      const curId = journals[bookView.getActiveJournalIndex()]?.id;
      applySort();
      await bookView.setJournals(journals, curId);
      toast(['Recent', 'Title A–Z', 'Page Count'][sortMode]);
    };

    $('btnSearch').onclick = () => {
      $('searchInput').value = '';
      renderSearch('');
      $('searchModal').hidden = false;
      setTimeout(() => $('searchInput').focus(), 40);
    };
    $('searchInput').oninput = (e) => renderSearch(e.target.value);
    $('btnMenu').onclick = () => { $('menuModal').hidden = false; };
    $('headerTitle').onclick = () => openJournalSettings(journals[bookView.getActiveJournalIndex()]);

    $('btnMore').onclick = () => openJournalSettings(journals[bookView.getActiveJournalIndex()]);
    $('btnShare').onclick = handleShare;
    $('btnDelete').onclick = handleDelete;
    $('btnAdd').onclick = () => (bookView.mode === 'open' ? addNewPage() : addNewJournal());

    $('jmPresetCover').onchange = (e) => {
      if (e.target.value !== 'custom') {
        pendingCustomCoverUrl = null;
        $('jmCoverPreviewRow').hidden = true;
        $('jmRemoveCover').hidden = true;
      }
    };
    $('jmRemoveCover').onclick = () => {
      pendingCustomCoverUrl = null;
      $('jmPresetCover').value = 'solid';
      $('jmCoverPreviewRow').hidden = true;
      $('jmRemoveCover').hidden = true;
      $('jmCoverStat').textContent = '';
    };
    $('jmCoverFile').onchange = (e) => {
      const f = e.target.files[0];
      if (!f) return;
      $('jmPresetCover').value = 'custom';
      $('jmCoverPreviewRow').hidden = false;
      $('jmRemoveCover').hidden = false;
      $('jmCoverStat').textContent = 'Uploading cover…';
      $('jmSave').disabled = true;
      $('jmSave').textContent = 'Uploading cover…';

      pendingCoverPromise = (async () => {
        try {
          const res = await window.WebPConverter.convert(f, { quality: 0.9, maxSide: 1200, sharpen: true });
          $('jmCoverPreviewImg').src = res.dataUrl;
          const up = await window.PaperAPI.uploadMedia(res.blob, 'covers');
          pendingCustomCoverUrl = up.url;
          window.PaperTemplates.primeImg(up.url, res.dataUrl);
          $('jmCoverStat').textContent = 'Cover ready';
        } catch (err) {
          $('jmCoverStat').textContent = 'Error: ' + err.message;
        } finally {
          $('jmSave').disabled = false;
          $('jmSave').textContent = 'Save Changes';
          pendingCoverPromise = null;
        }
      })();
      e.target.value = '';
    };
    $('jmSave').onclick = saveJournalSettings;

    $('convQuality').oninput = (e) => { $('convQVal').textContent = Math.round(e.target.value * 100) + '%'; };
    $('photoFileInput').onchange = (e) => { if (e.target.files.length) processPhotoFiles([...e.target.files]); e.target.value = ''; };
    const dz = $('photoDropzone');
    ['dragenter', 'dragover'].forEach((ev) => dz.addEventListener(ev, (e) => { e.preventDefault(); dz.classList.add('over'); }));
    ['dragleave', 'drop'].forEach((ev) => dz.addEventListener(ev, (e) => { e.preventDefault(); dz.classList.remove('over'); }));
    dz.addEventListener('drop', (e) => { if (e.dataTransfer.files.length) processPhotoFiles([...e.dataTransfer.files]); });
    document.addEventListener('paste', (e) => {
      if ($('photoModal').hidden && $('editorOverlay').hidden) return;
      const files = [...(e.clipboardData?.items || [])].filter((i) => i.kind === 'file').map((i) => i.getAsFile()).filter(Boolean);
      if (files.length) processPhotoFiles(files);
    });

    $('menuExportBackup').onclick = async () => {
      const json = await window.PaperAPI.exportBackup();
      downloadBlob(new Blob([json], { type: 'application/json' }), `mocha-backup-${new Date().toISOString().slice(0, 10)}.json`);
      toast('Backup exported');
    };
    $('menuImportFile').onchange = async (e) => {
      const f = e.target.files[0];
      if (!f) return;
      try {
        const res = await window.PaperAPI.importBackup(await f.text());
        toast(`Imported ${res.journals} journals`);
        setTimeout(() => location.reload(), 500);
      } catch (err) {
        toast('Import failed: ' + err.message);
      }
      e.target.value = '';
    };
    $('menuInstall').onclick = triggerInstall;

    document.querySelectorAll('[data-close]').forEach((b) => { b.onclick = () => { $(b.dataset.close).hidden = true; }; });
    document.querySelectorAll('.modal-backdrop').forEach((bd) => {
      bd.addEventListener('click', (e) => { if (e.target === bd) bd.hidden = true; });
    });

    window.addEventListener('keydown', (e) => {
      if (!$('authOverlay').hidden) {
        if (e.key === 'Escape') $('authOverlay').hidden = true;
        return;
      }
      if (!$('editorOverlay').hidden || document.querySelector('.modal-backdrop:not([hidden])')) return;
      if (e.key === 'ArrowRight') bookView.step(1);
      else if (e.key === 'ArrowLeft') bookView.step(-1);
      else if (e.key === 'Enter' && bookView.mode === 'carousel') openJournalByIndex(bookView.getActiveJournalIndex());
      else if (e.key === 'Escape' && bookView.mode === 'open') closeCurrentJournal();
    });
  }

  function renderSearch(q) {
    const term = q.trim().toLowerCase();
    const box = $('searchResults');
    box.innerHTML = '';
    const hits = journals.filter((j) =>
      !term || (j.title || '').toLowerCase().includes(term) || (j.desc || '').toLowerCase().includes(term) || (j.date || '').includes(term)
    );
    if (!hits.length) {
      box.innerHTML = '<div style="padding:14px;color:#6c7082;text-align:center">No matching journals</div>';
      return;
    }
    hits.forEach((j) => {
      const idx = journals.indexOf(j);
      const row = document.createElement('button');
      row.className = 'search-item';
      row.innerHTML = `<div><strong>${esc(j.title)}</strong><span>${esc(j.date || '')}${j.desc ? ' · ' + esc(j.desc) : ''}</span></div><span>${j.pageCount || 0} p</span>`;
      row.onclick = () => {
        $('searchModal').hidden = true;
        if (bookView.mode === 'open') closeCurrentJournal();
        bookView.focusJournal(idx);
      };
      box.appendChild(row);
    });
  }

  const isIOSSafari = () => {
    const ua = navigator.userAgent || '';
    const isIOS = /iPad|iPhone|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    return isIOS && /Safari/i.test(ua) && !/CriOS|FxiOS|EdgiOS/i.test(ua);
  };

  async function triggerInstall() {
    const promptEvt = deferredInstallPrompt || window.__mochaInstallPrompt;
    if (promptEvt) {
      $('menuModal').hidden = true;
      deferredInstallPrompt = null;
      window.__mochaInstallPrompt = null;
      try {
        await promptEvt.prompt();
        const { outcome } = await promptEvt.userChoice;
        $('menuInstall').hidden = true;
        if (outcome === 'accepted') toast('Mocha installed!');
      } catch {
        $('menuInstall').hidden = true;
      }
      return;
    }

    // Only iOS Safari lacks native beforeinstallprompt and requires Share -> Add to Home Screen
    if (isIOSSafari()) {
      $('menuModal').hidden = true;
      $('installStepsBody').innerHTML =
        `<p style="margin:0">Install <strong>Mocha</strong> to your Home Screen:</p>
         <ol>
           <li>Tap the <strong>Share</strong> icon at the bottom of Safari.</li>
           <li>Scroll down and tap <strong>Add to Home Screen</strong>.</li>
           <li>Tap <strong>Add</strong> in the top-right corner.</li>
         </ol>`;
      $('installModal').hidden = false;
      return;
    }

    toast('Install prompt is not ready yet — refresh once if Mocha is not already installed.');
  }

  function registerPWA() {
    const isStandalone = window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
    const syncInstallBtn = () => {
      if (isStandalone) {
        $('menuInstall').hidden = true;
        return;
      }
      if (window.__mochaInstallPrompt) {
        deferredInstallPrompt = window.__mochaInstallPrompt;
        $('menuInstall').hidden = false;
      } else if (isIOSSafari()) {
        $('menuInstall').hidden = false;
      } else {
        $('menuInstall').hidden = true;
      }
    };

    syncInstallBtn();
    window.addEventListener('mocha:install-ready', syncInstallBtn);

    if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
      navigator.serviceWorker.register('./sw.js').catch(() => {});
    }
    window.addEventListener('appinstalled', () => {
      deferredInstallPrompt = null;
      window.__mochaInstallPrompt = null;
      $('menuInstall').hidden = true;
      toast('Mocha installed!');
    });
  }

  function downloadBlob(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = filename; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  }
  function slug(s) { return (s || 'mocha').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'mocha'; }
  function esc(s = '') { return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }

  window.addEventListener('DOMContentLoaded', boot);
})();
