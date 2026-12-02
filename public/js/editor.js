/* Paper by WeTransfer Full-Screen HiDPI Canvas Editor
 * Tools: Move/Cutout, Fountain Pen, Pencil, Marker, Watercolor Brush, Fill/Roller, Eraser, Color Mixer
 * Supports Apple Pencil / Stylus pressure, Coalesced Pointer Events, Touch Pinch-to-Zoom & Pan
 */
window.PageEditor = (() => {
  const W = window.PaperTemplates.SPREAD_W;
  const H = window.PaperTemplates.SPREAD_H;

  const QUICK_COLORS = ['#1E1F26', '#FFFFFF', '#E2544F', '#F2B84B', '#5CA873', '#4E8CD4', '#8F6EC9'];
  const FULL_PALETTE = [
    '#1E1F26', '#4A4E5D', '#8C92A4', '#D6D8E0', '#F5EFE4', '#FFFFFF', '#D9B68C',
    '#C93B3B', '#E2544F', '#EB8460', '#F2B84B', '#F5DA72', '#C5D16B', '#6EB879',
    '#3F8F67', '#4E9BA8', '#528CD4', '#395FA8', '#5E5BA8', '#8F6EC9', '#C97BB0',
    '#D99AA5', '#A96B56', '#7A5442', '#4E392E', '#2B3E52', '#334E42', '#5F6B4B'
  ];

  const uid = () => 'it-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);

  class Studio {
    constructor(callbacks) {
      this.cb = callbacks || {};
      this.overlay = document.getElementById('editorOverlay');
      this.stage = document.getElementById('editorStage');
      this.viewport = document.getElementById('spreadViewport');
      this.sheet = document.getElementById('spreadSheet');
      this.selLayer = document.getElementById('selectionLayer');

      this.cPaper = document.getElementById('canvasPaper');
      this.cItems = document.getElementById('canvasItems');
      this.cInk = document.getElementById('canvasInk');
      this.cLive = document.getElementById('canvasLive');
      [this.cPaper, this.cItems, this.cInk, this.cLive].forEach((c) => { c.width = W; c.height = H; });

      this.ctxPaper = this.cPaper.getContext('2d');
      this.ctxItems = this.cItems.getContext('2d');
      this.ctxInk = this.cInk.getContext('2d', { willReadFrequently: true });
      this.ctxLive = this.cLive.getContext('2d');

      this.page = null;
      this.items = [];
      this.selectedId = null;

      this.tool = 'fountain';
      this.color = '#1E1F26';
      this.size = 6;
      this.zoom = 1;
      this.panX = 0;
      this.panY = 0;
      this.spaceDown = false;

      this.undoStack = [];
      this.redoStack = [];
      this.strokeState = null;
      this.activePointers = new Map();
      this.pinchStart = null;

      this._initUI();
      this._initMixer();
      this._bindInput();
    }

    _initUI() {
      const qs = document.getElementById('quickSwatches');
      qs.innerHTML = '';
      QUICK_COLORS.forEach((col) => {
        const b = document.createElement('button');
        b.className = 'q-swatch' + (col === this.color ? ' active' : '');
        b.style.background = col;
        b.title = col;
        b.onclick = () => this.setColor(col);
        qs.appendChild(b);
      });

      const fp = document.getElementById('fullPalette');
      fp.innerHTML = '';
      FULL_PALETTE.forEach((col) => {
        const b = document.createElement('button');
        b.className = 'p-dot';
        b.style.background = col;
        b.onclick = () => this.setColor(col);
        fp.appendChild(b);
      });

      document.getElementById('customColorInput').oninput = (e) => this.setColor(e.target.value);
      document.querySelectorAll('#toolNibs .nib-btn').forEach((btn) => {
        btn.onclick = () => this.setTool(btn.dataset.tool);
      });

      const sizeInput = document.getElementById('brushSize');
      const syncSize = () => {
        this.size = Number(sizeInput.value);
        const dot = document.getElementById('sizePreview');
        const px = Math.max(5, Math.min(22, this.size * 0.55 + 4));
        dot.style.width = px + 'px';
        dot.style.height = px + 'px';
        dot.style.background = this.color;
      };
      sizeInput.oninput = syncSize;
      syncSize();

      document.getElementById('btnColorMixer').onclick = () => {
        document.getElementById('templatePopover').hidden = true;
        const p = document.getElementById('colorPopover');
        p.hidden = !p.hidden;
      };
      document.getElementById('edTemplateBtn').onclick = () => {
        document.getElementById('colorPopover').hidden = true;
        const p = document.getElementById('templatePopover');
        p.hidden = !p.hidden;
        this._renderTemplateGrid();
      };

      document.getElementById('edDone').onclick = () => this.closeAndSave();
      document.getElementById('edUndo').onclick = () => this.undo();
      document.getElementById('edRedo').onclick = () => this.redo();
      document.getElementById('edZoomReset').onclick = () => this.resetView();
      document.getElementById('edAddPhoto').onclick = () => this.cb.onRequestAddPhoto?.();
      document.getElementById('edAddText').onclick = () => this._openTextModal(null);
      document.getElementById('edClearInk').onclick = () => {
        if (!confirm('Clear all drawing strokes on this spread?')) return;
        this._pushHistory();
        this.ctxInk.clearRect(0, 0, W, H);
      };

      document.querySelectorAll('#photoControls [data-frame]').forEach((b) => {
        b.onclick = () => {
          const it = this._getSelected();
          if (!it || (it.type !== 'photo' && it.type !== 'artcard')) return;
          this._pushHistory();
          it.frame = b.dataset.frame;
          this._renderItems();
          this._syncItemToolbar();
        };
      });
      document.querySelectorAll('#textControls [data-font]').forEach((b) => {
        b.onclick = () => {
          const it = this._getSelected();
          if (!it || it.type !== 'text') return;
          this._pushHistory();
          it.font = b.dataset.font;
          this._renderItems();
          this._syncItemToolbar();
        };
      });
      document.getElementById('textColorInput').oninput = (e) => {
        const it = this._getSelected();
        if (!it || it.type !== 'text') return;
        it.color = e.target.value;
        this._renderItems();
      };
      document.getElementById('textEditBtn').onclick = () => {
        const it = this._getSelected();
        if (it && it.type === 'text') this._openTextModal(it);
      };
      document.getElementById('itemFront').onclick = () => {
        const idx = this.items.findIndex((i) => i.id === this.selectedId);
        if (idx < 0 || idx === this.items.length - 1) return;
        this._pushHistory();
        this.items.push(this.items.splice(idx, 1)[0]);
        this._renderItems();
      };
      document.getElementById('itemBack').onclick = () => {
        const idx = this.items.findIndex((i) => i.id === this.selectedId);
        if (idx <= 0) return;
        this._pushHistory();
        this.items.unshift(this.items.splice(idx, 1)[0]);
        this._renderItems();
      };
      document.getElementById('itemDelete').onclick = () => {
        const idx = this.items.findIndex((i) => i.id === this.selectedId);
        if (idx < 0) return;
        this._pushHistory();
        this.items.splice(idx, 1);
        this.selectItem(null);
        this._renderItems();
      };

      document.getElementById('textModalSave').onclick = () => {
        const txt = document.getElementById('textModalInput').value.trim();
        document.getElementById('textModal').hidden = true;
        if (!txt) return;
        this._pushHistory();
        if (this._editingTextItem) {
          this._editingTextItem.text = txt;
          this._editingTextItem = null;
        } else {
          const item = {
            id: uid(), type: 'text', x: W * 0.5, y: H * 0.45, w: 360, h: 110, rot: 0,
            text: txt, font: 'hand', fontSize: 48, color: this.color === '#FFFFFF' ? '#23242E' : this.color
          };
          this.items.push(item);
          this.setTool('select');
          this.selectItem(item.id);
        }
        this._renderItems();
      };

      window.addEventListener('keydown', (e) => {
        if (this.overlay.hidden) return;
        if (document.activeElement && ['INPUT', 'TEXTAREA'].includes(document.activeElement.tagName)) return;
        if (e.code === 'Space') this.spaceDown = true;
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); e.shiftKey ? this.redo() : this.undo(); }
        else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') { e.preventDefault(); this.redo(); }
        else if ((e.key === 'Delete' || e.key === 'Backspace') && this.selectedId) { e.preventDefault(); document.getElementById('itemDelete').click(); }
        else if (e.key === 'Escape') { if (this.selectedId) this.selectItem(null); else this.closeAndSave(); }
        else if (e.key.toLowerCase() === 'v') this.setTool('select');
        else if (e.key === '1') this.setTool('fountain');
        else if (e.key === '2') this.setTool('pencil');
        else if (e.key === '3') this.setTool('marker');
        else if (e.key === '4') this.setTool('watercolor');
        else if (e.key === '5') this.setTool('roller');
        else if (e.key === '6') this.setTool('eraser');
      });
      window.addEventListener('keyup', (e) => { if (e.code === 'Space') this.spaceDown = false; });
    }

    _initMixer() {
      const c = document.getElementById('mixerCanvas');
      const ctx = c.getContext('2d', { willReadFrequently: true });
      const R = c.width / 2;
      for (let a = 0; a < 360; a++) {
        ctx.beginPath(); ctx.moveTo(R, R);
        ctx.arc(R, R, R, (a - 1) * Math.PI / 180, (a + 1) * Math.PI / 180);
        ctx.closePath(); ctx.fillStyle = `hsl(${a}, 76%, 56%)`; ctx.fill();
      }
      const rad = ctx.createRadialGradient(R, R, 0, R, R, R);
      rad.addColorStop(0, '#FFFFFF'); rad.addColorStop(0.28, 'rgba(255,255,255,0.6)'); rad.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.fillStyle = rad; ctx.beginPath(); ctx.arc(R, R, R, 0, Math.PI * 2); ctx.fill();

      let mixing = false;
      const sample = (e) => {
        const r = c.getBoundingClientRect();
        const x = Math.max(0, Math.min(c.width - 1, Math.round((e.clientX - r.left) * c.width / r.width)));
        const y = Math.max(0, Math.min(c.height - 1, Math.round((e.clientY - r.top) * c.height / r.height)));
        const px = ctx.getImageData(x, y, 1, 1).data;
        if (px[3] < 20) return;
        const cur = this._hexToRgb(this.color);
        this.setColor(this._rgbToHex(
          Math.round(cur.r * 0.45 + px[0] * 0.55),
          Math.round(cur.g * 0.45 + px[1] * 0.55),
          Math.round(cur.b * 0.45 + px[2] * 0.55)
        ));
      };
      c.addEventListener('pointerdown', (e) => { mixing = true; c.setPointerCapture(e.pointerId); sample(e); });
      c.addEventListener('pointermove', (e) => { if (mixing) sample(e); });
      c.addEventListener('pointerup', () => { mixing = false; });
    }

    _hexToRgb(hex) {
      const m = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hex);
      return m ? { r: parseInt(m[1], 16), g: parseInt(m[2], 16), b: parseInt(m[3], 16) } : { r: 30, g: 31, b: 38 };
    }
    _rgbToHex(r, g, b) { return '#' + [r, g, b].map((v) => v.toString(16).padStart(2, '0')).join(''); }

    _renderTemplateGrid() {
      const grid = document.getElementById('templateGrid');
      grid.innerHTML = '';
      window.PaperTemplates.TEMPLATES.forEach((tpl) => {
        const btn = document.createElement('button');
        btn.className = 'tpl-card' + ((this.page?.template || 'cream') === tpl.id ? ' active' : '');
        btn.innerHTML = `<div class="tpl-swatch" style="background:${tpl.preview};background-size:12px 12px"></div><div class="tpl-name">${tpl.name}</div>`;
        btn.onclick = () => {
          this._pushHistory();
          this.page.template = tpl.id;
          this._renderPaper();
          this._renderTemplateGrid();
        };
        grid.appendChild(btn);
      });
    }

    setColor(hex) {
      this.color = hex;
      document.getElementById('activeColorDot').style.background = hex;
      document.getElementById('sizePreview').style.background = hex;
      document.getElementById('customColorInput').value = hex;
      document.querySelectorAll('#quickSwatches .q-swatch').forEach((s) => s.classList.toggle('active', s.title.toLowerCase() === hex.toLowerCase()));
      document.querySelectorAll('.nib-tint').forEach((el) => el.setAttribute('fill', hex));
    }

    setTool(name) {
      this.tool = name;
      document.querySelectorAll('#toolNibs .nib-btn').forEach((b) => b.classList.toggle('active', b.dataset.tool === name));
      if (name !== 'select') this.selectItem(null);
      this.cLive.style.cursor = name === 'select' ? 'default' : 'crosshair';
    }

    async open(page, bgOpenColor) {
      this.page = JSON.parse(JSON.stringify(page));
      this.items = this.page.items || [];
      this.selectedId = null;
      this.undoStack = [];
      this.redoStack = [];

      this.overlay.style.background = bgOpenColor || '#444B6E';
      this.overlay.hidden = false;
      this.resetView();

      this._renderPaper();
      await this._renderItems();
      this.ctxInk.clearRect(0, 0, W, H);
      this.ctxLive.clearRect(0, 0, W, H);
      if (this.page.inkDataUrl) {
        const im = await window.PaperTemplates.loadImg(this.page.inkDataUrl);
        if (im) this.ctxInk.drawImage(im, 0, 0, W, H);
      }

      this._syncHistoryButtons();
      this._syncItemToolbar();
      this.setColor(this.color);
    }

    async closeAndSave() {
      if (!this.page) return;
      document.getElementById('colorPopover').hidden = true;
      document.getElementById('templatePopover').hidden = true;
      this.selectItem(null);

      this.page.items = this.items;
      const hasInk = this._canvasHasInk();
      if (hasInk) {
        // Upload transparent WebP/PNG ink layer to Cloudflare R2 (or local fallback if offline)
        const blob = await new Promise((r) => this.cInk.toBlob(r, 'image/webp', 0.92));
        const uploaded = await window.PaperAPI.uploadMedia(blob, 'ink');
        this.page.inkDataUrl = uploaded.url;
      } else {
        this.page.inkDataUrl = null;
      }

      const saved = this.page;
      this.overlay.hidden = true;
      this.page = null;
      await this.cb.onSave?.(saved);
    }

    _canvasHasInk() {
      const data = this.ctxInk.getImageData(0, 0, W, H).data;
      for (let i = 3; i < data.length; i += 16) if (data[i] > 0) return true;
      return false;
    }

    addPhotoItem({ url, width, height, frame = 'rounded', caption = '' }) {
      if (!this.page) return;
      this._pushHistory();
      const ratio = width / Math.max(1, height);
      let w = 440, h = w / ratio;
      if (h > 420) { h = 420; w = h * ratio; }
      const jitter = (this.items.length % 5 - 2) * 26;
      const item = {
        id: uid(), type: 'photo', src: url,
        x: W * 0.5 + jitter, y: H * 0.5 + jitter * 0.5,
        w: Math.round(w), h: Math.round(h),
        rot: ((this.items.length % 5) - 2) * 2.5,
        frame, caption
      };
      this.items.push(item);
      this.setTool('select');
      this.selectItem(item.id);
      this._renderItems();
    }

    _openTextModal(existing) {
      this._editingTextItem = existing;
      const ta = document.getElementById('textModalInput');
      ta.value = existing ? existing.text : '';
      document.getElementById('textModal').hidden = false;
      setTimeout(() => ta.focus(), 40);
    }

    _renderPaper() { window.PaperTemplates.drawTemplate(this.ctxPaper, this.page.template || 'cream', W, H, this.page.meta || {}); }
    async _renderItems() {
      this.ctxItems.clearRect(0, 0, W, H);
      for (const it of this.items) await window.PaperTemplates.drawItem(this.ctxItems, it);
      this._renderSelectionBox();
    }

    _getSelected() { return this.items.find((i) => i.id === this.selectedId) || null; }
    selectItem(id) { this.selectedId = id; this._renderSelectionBox(); this._syncItemToolbar(); }

    _syncItemToolbar() {
      const bar = document.getElementById('itemToolbar');
      const it = this._getSelected();
      if (!it) { bar.hidden = true; return; }
      bar.hidden = false;
      const isPhoto = it.type === 'photo' || it.type === 'artcard';
      const isText = it.type === 'text';
      document.getElementById('photoControls').hidden = !isPhoto;
      document.getElementById('textControls').hidden = !isText;
      if (isPhoto) document.querySelectorAll('#photoControls [data-frame]').forEach((b) => b.classList.toggle('active', (it.frame || 'rounded') === b.dataset.frame));
      if (isText) {
        document.querySelectorAll('#textControls [data-font]').forEach((b) => b.classList.toggle('active', (it.font || 'hand') === b.dataset.font));
        document.getElementById('textColorInput').value = it.color || '#242428';
      }
    }

    _renderSelectionBox() {
      this.selLayer.innerHTML = '';
      const it = this._getSelected();
      if (!it) return;
      const box = document.createElement('div');
      box.className = 'sel-box';
      box.style.left = (it.x / W) * 100 + '%';
      box.style.top = (it.y / H) * 100 + '%';
      box.style.width = (it.w / W) * 100 + '%';
      box.style.height = (it.h / H) * 100 + '%';
      box.style.transform = `translate(-50%, -50%) rotate(${it.rot || 0}deg)`;
      box.innerHTML = '<div class="sel-rot-line"></div><div class="sel-handle rot" data-h="rot"></div><div class="sel-handle nw" data-h="nw"></div><div class="sel-handle ne" data-h="ne"></div><div class="sel-handle sw" data-h="sw"></div><div class="sel-handle se" data-h="se"></div>';

      box.addEventListener('pointerdown', (e) => {
        e.stopPropagation();
        const handle = e.target.dataset.h || 'move';
        const startPt = this._clientToSpread(e.clientX, e.clientY);
        const orig = { x: it.x, y: it.y, w: it.w, h: it.h, rot: it.rot || 0, fontSize: it.fontSize || 48 };
        const startAng = Math.atan2(startPt.y - orig.y, startPt.x - orig.x);
        const startDist = Math.max(10, Math.hypot(startPt.x - orig.x, startPt.y - orig.y));
        this._pushHistory();
        const onMove = (ev) => {
          const p = this._clientToSpread(ev.clientX, ev.clientY);
          if (handle === 'move') { it.x = orig.x + (p.x - startPt.x); it.y = orig.y + (p.y - startPt.y); }
          else if (handle === 'rot') { it.rot = orig.rot + ((Math.atan2(p.y - orig.y, p.x - orig.x) - startAng) * 180) / Math.PI; }
          else {
            const ratio = Math.max(24, Math.hypot(p.x - orig.x, p.y - orig.y)) / startDist;
            it.w = Math.max(60, Math.round(orig.w * ratio));
            it.h = Math.max(40, Math.round(orig.h * ratio));
            if (it.type === 'text') it.fontSize = Math.max(16, Math.round(orig.fontSize * ratio));
          }
          this._renderItems();
        };
        const onUp = () => { window.removeEventListener('pointermove', onMove); window.removeEventListener('pointerup', onUp); };
        window.addEventListener('pointermove', onMove);
        window.addEventListener('pointerup', onUp);
      });
      box.addEventListener('dblclick', (e) => { e.stopPropagation(); if (it.type === 'text') this._openTextModal(it); });
      this.selLayer.appendChild(box);
    }

    _hitTestItem(x, y) {
      for (let i = this.items.length - 1; i >= 0; i--) {
        const it = this.items[i];
        const dx = x - it.x, dy = y - it.y;
        const rad = -((it.rot || 0) * Math.PI) / 180;
        const lx = dx * Math.cos(rad) - dy * Math.sin(rad);
        const ly = dx * Math.sin(rad) + dy * Math.cos(rad);
        if (Math.abs(lx) <= it.w / 2 + 12 && Math.abs(ly) <= it.h / 2 + 12) return it;
      }
      return null;
    }

    _clientToSpread(cx, cy) {
      const r = this.sheet.getBoundingClientRect();
      return { x: ((cx - r.left) / r.width) * W, y: ((cy - r.top) / r.height) * H };
    }

    _applyViewTransform() {
      this.viewport.style.transform = `translate(${this.panX}px, ${this.panY}px) scale(${this.zoom})`;
      document.getElementById('edZoomReset').textContent = Math.round(this.zoom * 100) + '%';
    }
    resetView() { this.zoom = 1; this.panX = 0; this.panY = 0; this._applyViewTransform(); }

    _pushHistory() {
      this.undoStack.push({
        template: this.page.template,
        items: JSON.parse(JSON.stringify(this.items)),
        ink: this.ctxInk.getImageData(0, 0, W, H)
      });
      if (this.undoStack.length > 24) this.undoStack.shift();
      this.redoStack = [];
      this._syncHistoryButtons();
    }
    async undo() {
      if (!this.undoStack.length) return;
      this.redoStack.push({ template: this.page.template, items: JSON.parse(JSON.stringify(this.items)), ink: this.ctxInk.getImageData(0, 0, W, H) });
      const prev = this.undoStack.pop();
      this.page.template = prev.template; this.items = prev.items; this.ctxInk.putImageData(prev.ink, 0, 0);
      this._renderPaper(); await this._renderItems(); this._syncHistoryButtons();
    }
    async redo() {
      if (!this.redoStack.length) return;
      this.undoStack.push({ template: this.page.template, items: JSON.parse(JSON.stringify(this.items)), ink: this.ctxInk.getImageData(0, 0, W, H) });
      const next = this.redoStack.pop();
      this.page.template = next.template; this.items = next.items; this.ctxInk.putImageData(next.ink, 0, 0);
      this._renderPaper(); await this._renderItems(); this._syncHistoryButtons();
    }
    _syncHistoryButtons() {
      document.getElementById('edUndo').disabled = !this.undoStack.length;
      document.getElementById('edRedo').disabled = !this.redoStack.length;
    }

    _bindInput() {
      this.stage.addEventListener('wheel', (e) => {
        e.preventDefault();
        this.zoom = Math.max(0.65, Math.min(3.5, this.zoom * (e.deltaY < 0 ? 1.12 : 0.89)));
        if (this.zoom <= 1.02) { this.panX *= 0.8; this.panY *= 0.8; }
        this._applyViewTransform();
      }, { passive: false });

      let panning = null;
      this.cLive.addEventListener('pointerdown', (e) => {
        document.getElementById('colorPopover').hidden = true;
        document.getElementById('templatePopover').hidden = true;
        this.activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

        // Two-finger pinch zoom & pan on mobile/tablet!
        if (this.activePointers.size === 2) {
          this.strokeState = null;
          this.overlay.classList.remove('drawing');
          this.ctxLive.clearRect(0, 0, W, H);
          const pts = [...this.activePointers.values()];
          this.pinchStart = {
            dist: Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y),
            midX: (pts[0].x + pts[1].x) / 2,
            midY: (pts[0].y + pts[1].y) / 2,
            zoom: this.zoom, panX: this.panX, panY: this.panY
          };
          return;
        }
        if (!e.isPrimary) return;

        if (this.spaceDown || e.button === 1) {
          panning = { x: e.clientX - this.panX, y: e.clientY - this.panY };
          this.cLive.setPointerCapture(e.pointerId);
          return;
        }

        const p = this._clientToSpread(e.clientX, e.clientY);
        if (this.tool === 'select') {
          const hit = this._hitTestItem(p.x, p.y);
          this.selectItem(hit ? hit.id : null);
          return;
        }

        this.selectItem(null);
        this._pushHistory();
        this.cLive.setPointerCapture(e.pointerId);
        this.overlay.classList.add('drawing');
        const pressure = e.pointerType === 'pen' ? (e.pressure || 0.5) : 0.55;
        this.strokeState = { tool: this.tool, color: this.color, size: this.size, lastX: p.x, lastY: p.y, lastT: performance.now(), lastW: this.size * 1.4 };
        this._drawSegment(p.x, p.y, p.x + 0.1, p.y + 0.1, pressure, 0);
      });

      this.cLive.addEventListener('pointermove', (e) => {
        if (this.activePointers.has(e.pointerId)) this.activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
        if (this.pinchStart && this.activePointers.size === 2) {
          const pts = [...this.activePointers.values()];
          const dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
          const midX = (pts[0].x + pts[1].x) / 2;
          const midY = (pts[0].y + pts[1].y) / 2;
          this.zoom = Math.max(0.65, Math.min(3.5, this.pinchStart.zoom * (dist / Math.max(10, this.pinchStart.dist))));
          this.panX = this.pinchStart.panX + (midX - this.pinchStart.midX);
          this.panY = this.pinchStart.panY + (midY - this.pinchStart.midY);
          this._applyViewTransform();
          return;
        }
        if (panning) { this.panX = e.clientX - panning.x; this.panY = e.clientY - panning.y; this._applyViewTransform(); return; }
        if (!this.strokeState) return;

        const events = e.getCoalescedEvents ? e.getCoalescedEvents() : [e];
        for (const ev of events) {
          const p = this._clientToSpread(ev.clientX, ev.clientY);
          const now = performance.now();
          const dt = Math.max(1, now - this.strokeState.lastT);
          const dist = Math.hypot(p.x - this.strokeState.lastX, p.y - this.strokeState.lastY);
          if (dist < 0.8) continue;
          const pressure = ev.pointerType === 'pen' ? (ev.pressure || 0.5) : 0.55;
          this._drawSegment(this.strokeState.lastX, this.strokeState.lastY, p.x, p.y, pressure, dist / dt);
          this.strokeState.lastX = p.x; this.strokeState.lastY = p.y; this.strokeState.lastT = now;
        }
      });

      const end = (e) => {
        this.activePointers.delete(e.pointerId);
        if (this.activePointers.size < 2) this.pinchStart = null;
        if (panning) { panning = null; return; }
        if (!this.strokeState) return;
        this.overlay.classList.remove('drawing');
        const s = this.strokeState;
        this.strokeState = null;
        if (s.tool === 'marker' || s.tool === 'watercolor' || s.tool === 'roller') {
          this.ctxInk.save();
          this.ctxInk.globalAlpha = s.tool === 'marker' ? 0.36 : s.tool === 'watercolor' ? 0.28 : 0.96;
          this.ctxInk.drawImage(this.cLive, 0, 0);
          this.ctxInk.restore();
          this.ctxLive.clearRect(0, 0, W, H);
        }
      };
      this.cLive.addEventListener('pointerup', end);
      this.cLive.addEventListener('pointercancel', end);
    }

    _drawSegment(x0, y0, x1, y1, pressure, speed) {
      const s = this.strokeState;
      if (!s) return;
      if (s.tool === 'fountain') {
        const ctx = this.ctxInk;
        const speedFactor = Math.max(0.32, Math.min(1.45, 1.35 - speed * 0.48));
        const w = s.lastW * 0.65 + (s.size * 1.45 * speedFactor * (0.6 + pressure * 0.8)) * 0.35;
        s.lastW = w;
        ctx.save(); ctx.strokeStyle = s.color; ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.lineWidth = Math.max(1.2, w);
        ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(x1, y1); ctx.stroke(); ctx.restore();
      } else if (s.tool === 'pencil') {
        const ctx = this.ctxInk;
        const steps = Math.ceil(Math.max(1, Math.hypot(x1 - x0, y1 - y0)) / 2.2);
        const rad = Math.max(1.2, s.size * 0.55);
        ctx.save(); ctx.fillStyle = s.color;
        for (let i = 0; i <= steps; i++) {
          const t = i / steps, cx = x0 + (x1 - x0) * t, cy = y0 + (y1 - y0) * t;
          for (let g = 0; g < 6; g++) {
            const ang = Math.random() * Math.PI * 2, r = Math.random() * rad;
            ctx.globalAlpha = 0.14 + Math.random() * 0.28;
            ctx.fillRect(cx + Math.cos(ang) * r, cy + Math.sin(ang) * r, 1.8, 1.8);
          }
        }
        ctx.restore();
      } else if (s.tool === 'marker') {
        const ctx = this.ctxLive;
        ctx.save(); ctx.strokeStyle = s.color; ctx.lineCap = 'square'; ctx.lineJoin = 'round'; ctx.lineWidth = s.size * 3.4;
        ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(x1, y1); ctx.stroke(); ctx.restore();
      } else if (s.tool === 'watercolor') {
        const ctx = this.ctxLive;
        ctx.save(); ctx.strokeStyle = s.color; ctx.shadowColor = s.color; ctx.shadowBlur = s.size * 2.2;
        ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.lineWidth = s.size * 4.2;
        ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(x1, y1); ctx.stroke(); ctx.restore();
      } else if (s.tool === 'roller') {
        const ctx = this.ctxLive;
        ctx.save(); ctx.strokeStyle = s.color; ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.lineWidth = s.size * 2.8;
        ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(x1, y1); ctx.stroke(); ctx.restore();
      } else if (s.tool === 'eraser') {
        const ctx = this.ctxInk;
        ctx.save(); ctx.globalCompositeOperation = 'destination-out'; ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.lineWidth = s.size * 3.6;
        ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(x1, y1); ctx.stroke(); ctx.restore();
      }
    }
  }

  return { Studio };
})();
