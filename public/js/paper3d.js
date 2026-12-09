/* Mocha — Watertight GPU Moleskine Carousel + Rigid Thick Pages (Zero Bend, Zero Side or Spine Gaps) */
window.Paper3D = (() => {
  const BOOK_W = 1.24;
  const BOOK_H = 1.72;
  const CORNER_R = 0.105;
  const LEAF_W = 1.22;
  const LEAF_H = 1.66;
  const LEAF_R = 0.098;
  const LEAF_THICK = 0.018;  // Solid cardstock thickness
  const COVER_THICK = 0.024; // Hardcover thickness
  const V_ANGLE = 0.165;     // Concave V-valley (~9.5 deg)

  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

  function createSoftShadowTex() {
    const c = document.createElement('canvas');
    c.width = 256; c.height = 256;
    const ctx = c.getContext('2d');
    ctx.filter = 'blur(16px)';
    ctx.fillStyle = 'rgba(24, 24, 56, 0.50)';
    const x = 32, y = 32, w = 192, h = 192, r = 26;
    ctx.beginPath();
    ctx.moveTo(x + r, y); ctx.lineTo(x + w - r, y); ctx.quadraticCurveTo(x + w, y, x + w, y + r);
    ctx.lineTo(x + w, y + h - r); ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
    ctx.lineTo(x + r, y + h); ctx.quadraticCurveTo(x, y + h, x, y + h - r);
    ctx.lineTo(x, y + r); ctx.quadraticCurveTo(x, y, x + r, y); ctx.closePath();
    ctx.fill();
    const tex = new THREE.CanvasTexture(c);
    tex.minFilter = THREE.LinearFilter;
    return tex;
  }

  function createPageEdgeTex() {
    const c = document.createElement('canvas');
    c.width = 32; c.height = 128;
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#F3EFE6';
    ctx.fillRect(0, 0, 32, 128);
    ctx.fillStyle = 'rgba(0,0,0,0.07)';
    for (let x = 2; x < 32; x += 4) ctx.fillRect(x, 0, 1, 128);
    const tex = new THREE.CanvasTexture(c);
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    return tex;
  }

  function createBookShape(w, h, r) {
    const s = new THREE.Shape();
    s.moveTo(0, 0);
    s.lineTo(w - r, 0); s.quadraticCurveTo(w, 0, w, r);
    s.lineTo(w, h - r); s.quadraticCurveTo(w, h, w - r, h);
    s.lineTo(0, h); s.closePath();
    return s;
  }

  // Watertight thick cardstock leaf: Front cap, Extruded solid core, and Back cap all built from the
  // EXACT SAME rounded Shape vertices -> zero gaps on left, right, top, bottom, or center spine!
  function createWatertightLeafGeos(w, h, r, thick) {
    const shape = createBookShape(w, h, r);
    const coreGeo = new THREE.ExtrudeGeometry(shape, { depth: thick, bevelEnabled: false, curveSegments: 14 });
    coreGeo.translate(0, -h / 2, -thick);

    const frontGeo = new THREE.ShapeGeometry(shape, 14);
    frontGeo.translate(0, -h / 2, 0.0006);

    const backGeo = new THREE.ShapeGeometry(shape, 14);
    backGeo.translate(0, -h / 2, -thick - 0.0006);

    return { coreGeo, frontGeo, backGeo };
  }

  // Full-bleed half-page texture mapped cleanly to ShapeGeometry UVs (0..LEAF_W, 0..LEAF_H)
  function makeHalfPageTexture(spreadCanvas, side, maxAniso) {
    const sw = Math.floor(spreadCanvas.width / 2);
    const sh = spreadCanvas.height;
    const c = document.createElement('canvas');
    c.width = sw; c.height = sh;
    const ctx = c.getContext('2d');

    ctx.drawImage(spreadCanvas, side === 1 ? 0 : sw, 0, sw, sh, 0, 0, sw, sh);

    // Subtle continuous center valley crease shadow
    const gx0 = side === 1 ? sw : 0;
    const gx1 = side === 1 ? sw * 0.85 : sw * 0.15;
    const grad = ctx.createLinearGradient(gx0, 0, gx1, 0);
    grad.addColorStop(0, 'rgba(18, 22, 42, 0.22)');
    grad.addColorStop(0.28, 'rgba(18, 22, 42, 0.06)');
    grad.addColorStop(1, 'rgba(18, 22, 42, 0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, sw, sh);

    const tex = new THREE.CanvasTexture(c);
    tex.anisotropy = maxAniso;
    tex.minFilter = THREE.LinearMipmapLinearFilter;
    tex.magFilter = THREE.LinearFilter;
    // ShapeGeometry UVs are in shape coordinates x in [0, LEAF_W], y in [0, LEAF_H]
    if (side === 0) {
      tex.repeat.set(1 / LEAF_W, 1 / LEAF_H);
      tex.offset.set(0, 0);
    } else {
      // BackSide mirrors X horizontally
      tex.repeat.set(-1 / LEAF_W, 1 / LEAF_H);
      tex.offset.set(1, 0);
    }
    return tex;
  }

  class Engine {
    constructor(canvas, callbacks) {
      this.canvas = canvas;
      this.cb = callbacks || {};

      this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: false, powerPreference: 'high-performance' });
      this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
      this.maxAniso = this.renderer.capabilities.getMaxAnisotropy();

      this.scene = new THREE.Scene();
      this.scene.background = new THREE.Color('#7E7C9E');

      this.camera = new THREE.PerspectiveCamera(33, 1, 0.1, 100);
      this.camera.position.set(0, 0, 6.2);

      this.shadowTex = createSoftShadowTex();
      this.edgeTex = createPageEdgeTex();

      this.carouselGroup = new THREE.Group();
      this.openGroup = new THREE.Group();
      this.scene.add(this.carouselGroup, this.openGroup);

      const openShadowGeo = new THREE.PlaneGeometry(LEAF_W * 3.35, LEAF_H * 1.4);
      const openShadowMat = new THREE.MeshBasicMaterial({ map: this.shadowTex, transparent: true, opacity: 0.78, depthWrite: false });
      this.openShadow = new THREE.Mesh(openShadowGeo, openShadowMat);
      this.openShadow.position.set(0.06, -0.24, -0.95);
      this.openGroup.add(this.openShadow);

      this.journals = [];
      this.bookEntries = [];
      this.openLeaves = [];
      this.frontCoverLeaf = null;
      this.backCoverBoard = null;
      this.blankSpreadCanvas = this._makeBlankSpread(false);
      this.emptyHintCanvas = this._makeBlankSpread(true);

      this.mode = 'carousel';
      this.openAnim = 0;
      this.openTarget = 0;
      this.carouselPos = 0;
      this.carouselTarget = 0;
      this.openIdx = 0;

      this.pagePos = 0;
      this.pageTarget = 0;
      this.pageCount = 0;

      this.dCarousel = 6.0;
      this.dOpen = 5.4;

      this.drag = null;
      this.pointers = new Map();
      this.pinchStartDist = 0;
      this.raycaster = new THREE.Raycaster();
      this.pointerNDC = new THREE.Vector2();
      this.carouselBgCol = new THREE.Color('#7E7C9E');
      this.lastTime = 0;
      this.lastReportedKey = '';

      this._bindEvents();
      this.resize();
      requestAnimationFrame((t) => this._tick(t));
    }

    _makeBlankSpread(withHint) {
      const c = document.createElement('canvas');
      c.width = 1152; c.height = 792;
      const ctx = c.getContext('2d');
      ctx.fillStyle = '#FAF8F4';
      ctx.fillRect(0, 0, c.width, c.height);
      if (withHint) {
        ctx.fillStyle = 'rgba(60, 62, 78, 0.42)';
        ctx.font = '600 28px Inter, -apple-system, sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText('Tap page to start drawing or tap + below', c.width / 2, c.height / 2);
      }
      return c;
    }

    _ppu() {
      return window.innerHeight / (2 * Math.tan(this.camera.fov * Math.PI / 360) * this.camera.position.z);
    }

    resize() {
      const w = window.innerWidth;
      const h = window.innerHeight;
      this.renderer.setSize(w, h, false);
      this.camera.aspect = w / h;
      const tanH = Math.tan(this.camera.fov * Math.PI / 360) * 2;
      const isMobilePortrait = w < 640 && h > w;
      this.dCarousel = Math.max((isMobilePortrait ? 3.5 : 3.35) / tanH, (isMobilePortrait ? 1.85 : 2.05) / (tanH * this.camera.aspect)) * 0.9;
      this.dOpen = Math.max(2.9 / tanH, (isMobilePortrait ? 2.68 : 3.45) / (tanH * this.camera.aspect)) * 0.9;
      this.camera.updateProjectionMatrix();
    }

    async setJournals(journals, focusId = null) {
      this.bookEntries.forEach((e) => {
        this.carouselGroup.remove(e.group);
        e.mesh.geometry.dispose();
        e.coverTex?.dispose();
      });
      this.bookEntries = [];
      this.journals = journals;

      const entries = await Promise.all(journals.map((j) => this._createBookEntry(j)));
      for (const entry of entries) {
        this.bookEntries.push(entry);
        this.carouselGroup.add(entry.group);
      }

      if (focusId) {
        const idx = journals.findIndex((j) => j.id === focusId);
        if (idx >= 0) {
          this.carouselPos = this.carouselTarget = idx;
          if (this.mode === 'open') this.openIdx = idx;
        }
      } else {
        this.carouselPos = this.carouselTarget = clamp(this.carouselTarget, 0, Math.max(0, journals.length - 1));
      }
      this.lastReportedKey = '';
      if (this.bookEntries.length && this.mode === 'carousel') {
        const active = this.bookEntries[Math.round(this.carouselPos)] || this.bookEntries[0];
        this.scene.background.copy(active.cShelf);
        this.cb.onStateChange?.({
          mode: this.mode,
          journalIndex: Math.round(this.carouselPos),
          pageIndex: Math.round(this.pagePos),
          pageCount: this.pageCount
        });
      }
    }

    async updateJournalCover(journalId, journal) {
      const idx = this.bookEntries.findIndex((e) => e.journal.id === journalId);
      if (idx < 0) return;
      const entry = this.bookEntries[idx];
      entry.journal = journal;
      const coverCanvas = await window.PaperTemplates.renderCoverCanvas(journal);
      const tex = new THREE.CanvasTexture(coverCanvas);
      tex.anisotropy = this.maxAniso;
      tex.repeat.set(1 / BOOK_W, 1 / BOOK_H);
      entry.coverTex?.dispose();
      entry.coverTex = tex;
      entry.mesh.material[0].map = tex;
      entry.mesh.material[0].needsUpdate = true;
      entry.cShelf = new THREE.Color(journal.bgShelf || '#7E7C9E');
      entry.cOpen = new THREE.Color(journal.bgOpen || '#444B6E');
    }

    async _createBookEntry(journal) {
      const thickness = 0.11 + Math.min(journal.pageCount || 0, 24) * 0.008;
      const shape = createBookShape(BOOK_W, BOOK_H, CORNER_R);
      const geo = new THREE.ExtrudeGeometry(shape, { depth: thickness, bevelEnabled: false, curveSegments: 14 });
      geo.translate(-BOOK_W / 2, -BOOK_H / 2, -thickness / 2);

      const coverCanvas = await window.PaperTemplates.renderCoverCanvas(journal);
      const tex = new THREE.CanvasTexture(coverCanvas);
      tex.anisotropy = this.maxAniso;
      tex.repeat.set(1 / BOOK_W, 1 / BOOK_H);

      const frontMat = new THREE.MeshBasicMaterial({ map: tex });
      const edgeMat = new THREE.MeshBasicMaterial({ map: this.edgeTex, color: 0xf4f0e8 });
      const mesh = new THREE.Mesh(geo, [frontMat, edgeMat]);

      const shGeo = new THREE.PlaneGeometry(BOOK_W * 1.36, BOOK_H * 1.24);
      const shMat = new THREE.MeshBasicMaterial({ map: this.shadowTex, transparent: true, opacity: 0.78, depthWrite: false });
      const shadow = new THREE.Mesh(shGeo, shMat);
      shadow.position.set(0.11, -0.17, -thickness / 2 - 0.05);

      const group = new THREE.Group();
      group.add(shadow, mesh);

      return {
        journal, group, mesh, shadow, coverTex: tex, thickness,
        cShelf: new THREE.Color(journal.bgShelf || '#7E7C9E'),
        cOpen: new THREE.Color(journal.bgOpen || '#444B6E')
      };
    }

    async openJournal(index, pages) {
      if (!this.bookEntries[index]) return;
      this.openIdx = index;
      this.carouselTarget = index;
      // Render pages BEFORE starting openAnim so the closed cover never vanishes into a blank frame
      await this.setOpenPages(pages, 0);
      this.mode = 'open';
      this.openTarget = 1;
    }

    async setOpenPages(pages, targetPageIdx = null) {
      this._clearOpenMeshes();
      const entry = this.bookEntries[this.openIdx];
      if (!entry) return;

      this.pageCount = pages.length;
      if (targetPageIdx !== null) {
        this.pagePos = this.pageTarget = clamp(targetPageIdx, 0, Math.max(0, pages.length - 1));
      } else {
        this.pagePos = this.pageTarget = clamp(this.pagePos, 0, Math.max(0, pages.length - 1));
      }

      const canvases = [];
      for (const p of pages) {
        canvases.push(await window.PaperTemplates.renderSpreadCanvas(p, 1152, 792));
      }
      if (!canvases.length) canvases.push(this.emptyHintCanvas);

      // 1. Watertight Front Cover + Spread-0 Left Page (exact same rounded shape -> zero side gap!)
      const leafGeos0 = createWatertightLeafGeos(LEAF_W, LEAF_H, LEAF_R, LEAF_THICK);
      // Shift by +LEAF_THICK so its back face (Spread-0 Left) sits flush on z = 0!
      const left0Holder = new THREE.Group();
      left0Holder.position.z = LEAF_THICK;

      const coverShape = createBookShape(BOOK_W, BOOK_H, CORNER_R);
      const coverFaceGeo = new THREE.ShapeGeometry(coverShape, 14);
      coverFaceGeo.translate(0, -BOOK_H / 2, LEAF_THICK + 0.002);
      const coverFrontMat = new THREE.MeshBasicMaterial({ map: entry.coverTex, side: THREE.FrontSide, transparent: true, opacity: 1 });
      const coverFrontMesh = new THREE.Mesh(coverFaceGeo, coverFrontMat);

      const coverBackTex = makeHalfPageTexture(canvases[0], 1, this.maxAniso);
      const left0BackMat = new THREE.MeshBasicMaterial({ map: coverBackTex, side: THREE.BackSide });
      const left0CoreMat = new THREE.MeshBasicMaterial({ color: 0xf1ece2 });

      left0Holder.add(
        new THREE.Mesh(leafGeos0.coreGeo, left0CoreMat),
        new THREE.Mesh(leafGeos0.backGeo, left0BackMat)
      );

      this.frontCoverLeaf = new THREE.Group();
      this.frontCoverLeaf.add(coverFrontMesh, left0Holder);
      this.frontCoverLeaf.userData = {
        geometries: [coverFaceGeo, leafGeos0.coreGeo, leafGeos0.frontGeo, leafGeos0.backGeo],
        coverFrontMesh, coverFrontMat, insideMat: left0BackMat, coreMat: left0CoreMat, backTex: coverBackTex
      };
      this.openGroup.add(this.frontCoverLeaf);

      // 2. Back Hardcover (only visible while closed/opening, fades cleanly away once open)
      const backBoardGeo = new THREE.ExtrudeGeometry(coverShape, { depth: COVER_THICK, bevelEnabled: false, curveSegments: 14 });
      backBoardGeo.translate(0, -BOOK_H / 2, -COVER_THICK);
      const backMats = [
        new THREE.MeshBasicMaterial({ color: entry.journal.coverColor || '#64B278', transparent: true, opacity: 1 }),
        new THREE.MeshBasicMaterial({ color: entry.journal.spineColor || '#48995F', transparent: true, opacity: 1 })
      ];
      this.backCoverBoard = new THREE.Mesh(backBoardGeo, backMats);
      this.openGroup.add(this.backCoverBoard);

      // 3. Watertight Solid Thick Cardstock Spread Leaves (zero bend, zero side/spine gaps!)
      for (let k = 0; k < canvases.length; k++) {
        const geos = createWatertightLeafGeos(LEAF_W, LEAF_H, LEAF_R, LEAF_THICK);
        const frontTex = makeHalfPageTexture(canvases[k], 0, this.maxAniso);
        const backTex = makeHalfPageTexture(canvases[k + 1] || this.blankSpreadCanvas, 1, this.maxAniso);

        const coreMat = new THREE.MeshBasicMaterial({ color: 0xf1ece2 });
        const frontMat = new THREE.MeshBasicMaterial({ map: frontTex, side: THREE.FrontSide });
        const backMat = new THREE.MeshBasicMaterial({ map: backTex, side: THREE.BackSide });

        const leafGroup = new THREE.Group();
        leafGroup.add(
          new THREE.Mesh(geos.coreGeo, coreMat),
          new THREE.Mesh(geos.frontGeo, frontMat),
          new THREE.Mesh(geos.backGeo, backMat)
        );
        leafGroup.userData = { geos, coreMat, frontMat, backMat, frontTex, backTex };
        this.openGroup.add(leafGroup);
        this.openLeaves.push(leafGroup);
      }

      this.lastReportedKey = '';
    }

    _clearOpenMeshes() {
      if (this.frontCoverLeaf) {
        this.openGroup.remove(this.frontCoverLeaf);
        this.frontCoverLeaf.userData.geometries.forEach((g) => g.dispose());
        this.frontCoverLeaf.userData.backTex?.dispose();
        this.frontCoverLeaf = null;
      }
      if (this.backCoverBoard) {
        this.openGroup.remove(this.backCoverBoard);
        this.backCoverBoard.geometry.dispose();
        this.backCoverBoard = null;
      }
      this.openLeaves.forEach((leaf) => {
        this.openGroup.remove(leaf);
        leaf.userData.geos.coreGeo.dispose();
        leaf.userData.geos.frontGeo.dispose();
        leaf.userData.geos.backGeo.dispose();
        leaf.userData.frontTex?.dispose();
        leaf.userData.backTex?.dispose();
      });
      this.openLeaves = [];
    }

    closeJournal() {
      if (this.mode !== 'open') return;
      this.mode = 'carousel';
      this.openTarget = 0;
      this.pageTarget = 0;
    }

    focusJournal(idx) {
      this.carouselTarget = clamp(idx, 0, Math.max(0, this.bookEntries.length - 1));
    }

    focusPage(idx) {
      if (this.mode !== 'open') return;
      this.pageTarget = clamp(idx, 0, Math.max(0, this.pageCount - 1));
    }

    step(dir) {
      if (this.mode === 'open') {
        this.pageTarget = clamp(Math.round(this.pageTarget) + dir, 0, Math.max(0, this.pageCount - 1));
      } else {
        this.carouselTarget = clamp(Math.round(this.carouselTarget) + dir, 0, Math.max(0, this.bookEntries.length - 1));
      }
    }

    getActiveJournalIndex() {
      return this.mode === 'open' ? this.openIdx : clamp(Math.round(this.carouselTarget), 0, Math.max(0, this.bookEntries.length - 1));
    }

    getActivePageIndex() {
      return clamp(Math.round(this.pageTarget), 0, Math.max(0, this.pageCount - 1));
    }

    _layoutOpenBook(cur, openE) {
      const n = this.openLeaves.length;
      if (!this.frontCoverLeaf || n === 0) return;

      const isMobile = window.innerWidth < 640;
      const maxFan = isMobile ? 3 : 6;
      // Pin EVERY page's inner spine strictly to x = 0 so a gap can NEVER open at the spine
      // while opening or mid-flip; fan background pages cleanly outward via subtle scale.x + Z depth!
      const fanGrowX = isMobile ? 0.036 : 0.088;
      const stackStepZ = isMobile ? 0.042 : 0.068;

      const rightRest = -V_ANGLE * openE;
      const leftRest = -Math.PI + V_ANGLE;

      // 1. Front Cover Leaf stays pinned at x = 0 throughout the entire opening & page-flip
      const coverAngle = leftRest * openE;
      const leftBehindCover = clamp(Math.floor(cur) + Math.max(0, (cur - Math.floor(cur) - 0.5) * 2), 0, maxFan);
      this.frontCoverLeaf.rotation.y = coverAngle;
      this.frontCoverLeaf.position.set(0, 0, -leftBehindCover * stackStepZ * openE);
      this.frontCoverLeaf.scale.set(1 + leftBehindCover * fanGrowX * openE, 1, 1);

      const coverAlpha = clamp(1 - (openE - 0.50) / 0.30, 0, 1);
      this.frontCoverLeaf.userData.coverFrontMesh.visible = coverAlpha > 0.01;
      this.frontCoverLeaf.userData.coverFrontMat.opacity = coverAlpha;

      const left0Shade = 1 - Math.min(leftBehindCover, 6) * 0.042;
      this.frontCoverLeaf.userData.insideMat.color.setScalar(left0Shade);
      this.frontCoverLeaf.userData.coreMat.color.setHex(0xf1ece2).multiplyScalar(left0Shade);

      // 2. Watertight Thick Rigid Spread Leaves (all pinned at spine x = 0!)
      let maxRightDist = 0;
      for (let i = 0; i < n; i++) {
        const leaf = this.openLeaves[i];
        const t = clamp(cur - i, 0, 1);
        const smoothT = t * t * (3 - 2 * t);
        let fanZ = 0, fanScaleX = 1, shade = 1;

        if (i < cur - 0.001) {
          const distL = Math.min(Math.max(0, (cur - 1) - i), maxFan);
          const settle = clamp(cur - i, 0, 1);
          fanZ = -distL * stackStepZ * settle * openE;
          fanScaleX = 1 + distL * fanGrowX * settle * openE;
          shade = 1 - Math.min(distL, 6) * 0.042;
        } else {
          const distR = Math.min(Math.max(0, i - cur), maxFan);
          maxRightDist = Math.max(maxRightDist, distR);
          const closedZ = -distR * (LEAF_THICK + 0.002);
          const openZ = -distR * stackStepZ;
          fanZ = closedZ + (openZ - closedZ) * openE;
          fanScaleX = 1 + distR * fanGrowX * openE;
          shade = 1 - Math.min(distR, 6) * 0.042;
        }

        const liftZ = 0.008 * Math.sin(Math.PI * smoothT);
        leaf.position.set(0, 0, fanZ + liftZ);
        leaf.scale.set(fanScaleX, 1, 1);
        leaf.rotation.y = rightRest + (leftRest - rightRest) * smoothT;

        leaf.userData.frontMat.color.setScalar(shade);
        leaf.userData.backMat.color.setScalar(shade);
        leaf.userData.coreMat.color.setHex(0xf1ece2).multiplyScalar(shade);
        leaf.visible = !(i < cur - maxFan - 1.5 || i > cur + maxFan + 1.5);
      }

      if (this.backCoverBoard) {
        this.backCoverBoard.visible = coverAlpha > 0.01;
        this.backCoverBoard.material.forEach((m) => { m.opacity = coverAlpha; });
        const backClosedZ = -(maxRightDist * (LEAF_THICK + 0.002) + LEAF_THICK);
        const backOpenZ = -(maxRightDist * stackStepZ + LEAF_THICK);
        this.backCoverBoard.position.set(0, 0, backClosedZ + (backOpenZ - backClosedZ) * openE);
        this.backCoverBoard.scale.set(1 + maxRightDist * fanGrowX * openE, 1, 1);
        this.backCoverBoard.rotation.y = rightRest;
      }

      this.openGroup.position.x = -BOOK_W * 0.5 * (1 - openE);
      this.openShadow.material.opacity = 0.78 * openE;
    }

    _tick(time) {
      requestAnimationFrame((t) => this._tick(t));
      const dt = Math.min((time - this.lastTime) / 1000 || 0.016, 0.05);
      this.lastTime = time;
      const damp = 1 - Math.exp(-dt * 10.5);

      if (this.mode === 'carousel' && this.openAnim > 0.01 && this.pagePos > 0.12) {
        this.openTarget = 1;
      } else if (this.mode === 'carousel') {
        this.openTarget = 0;
      }

      this.openAnim += (this.openTarget - this.openAnim) * damp;
      if (Math.abs(this.openTarget - this.openAnim) < 0.002) this.openAnim = this.openTarget;

      if (!this.drag) {
        this.carouselPos += (this.carouselTarget - this.carouselPos) * damp;
        this.pagePos += (this.pageTarget - this.pagePos) * damp;
      }

      const n = this.bookEntries.length;
      if (n > 0) {
        const i0 = clamp(Math.floor(this.carouselPos), 0, n - 1);
        const i1 = Math.min(i0 + 1, n - 1);
        this.carouselBgCol.lerpColors(this.bookEntries[i0].cShelf, this.bookEntries[i1].cShelf, clamp(this.carouselPos - i0, 0, 1));
        const openEntry = this.bookEntries[this.openIdx] || this.bookEntries[0];
        this.scene.background.lerpColors(this.carouselBgCol, openEntry.cOpen, this.openAnim);
        const bgHex = '#' + this.scene.background.getHexString();
        document.documentElement.style.setProperty('--bg', bgHex);
        const meta = document.getElementById('metaTheme');
        if (meta) meta.setAttribute('content', bgHex);
      }

      const kSpread = clamp(this.openAnim * 2.4, 0, 1);
      const kUnfold = clamp((this.openAnim - 0.25) / 0.75, 0, 1);
      this.camera.position.z = this.dCarousel + (this.dOpen - this.dCarousel) * this.openAnim;

      const focusedIdx = clamp(Math.round(this.carouselPos), 0, Math.max(0, n - 1));
      const spacing = window.innerWidth < 640 ? 1.52 : 1.72;
      this.bookEntries.forEach((entry, i) => {
        const d = i - this.carouselPos;
        const absD = Math.min(Math.abs(d), 1);
        const isOpened = (i === this.openIdx && this.openAnim > 0.001);
        entry.group.position.set(d * spacing, -0.07 * absD, -0.25 * absD);
        entry.group.scale.setScalar((1 - 0.09 * absD) * (isOpened ? 1 : 1 - kSpread * 0.45));
        entry.group.visible = isOpened ? kUnfold <= 0.001 : kSpread < 0.99;
      });

      const openEase = kUnfold * kUnfold * (3 - 2 * kUnfold);
      this.openGroup.visible = kUnfold > 0.001;
      if (this.openGroup.visible) {
        this._layoutOpenBook(kUnfold < 0.98 ? 0 : this.pagePos, openEase);
      } else if (this.mode === 'carousel' && this.openAnim === 0 && this.openLeaves.length) {
        this._clearOpenMeshes();
      }

      const stateKey = `${this.mode}:${this.mode === 'open' ? this.openIdx : focusedIdx}:${this.pageCount}:${Math.round(this.pageTarget)}`;
      if (stateKey !== this.lastReportedKey) {
        this.lastReportedKey = stateKey;
        this.cb.onStateChange?.({
          mode: this.mode,
          journalIndex: this.mode === 'open' ? this.openIdx : focusedIdx,
          pageIndex: Math.round(this.pageTarget),
          pageCount: this.pageCount
        });
      }

      this.renderer.render(this.scene, this.camera);
    }

    _bindEvents() {
      const cv = this.canvas;
      cv.addEventListener('pointerdown', (e) => {
        if (e.button !== 0 && e.pointerType === 'mouse') return;
        this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

        if (this.pointers.size === 2 && this.mode === 'open') {
          this.drag = null;
          const pts = [...this.pointers.values()];
          this.pinchStartDist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
          return;
        }
        if (!e.isPrimary) return;
        this.drag = { x: e.clientX, y: e.clientY, dist: 0, vel: 0 };
        cv.setPointerCapture(e.pointerId);
      });

      cv.addEventListener('pointermove', (e) => {
        if (this.pointers.has(e.pointerId)) this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
        if (this.pointers.size === 2 && this.mode === 'open' && this.pinchStartDist > 0) {
          const pts = [...this.pointers.values()];
          const dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
          if (dist < this.pinchStartDist * 0.72) {
            this.pinchStartDist = 0;
            this.cb.onRequestCloseJournal?.();
          }
          return;
        }

        if (!this.drag) return;
        const dx = e.clientX - this.drag.x;
        const dy = e.clientY - this.drag.y;
        this.drag.x = e.clientX; this.drag.y = e.clientY;
        this.drag.dist += Math.hypot(dx, dy);
        this.drag.vel = this.drag.vel * 0.65 + dx * 0.35;

        const ppu = this._ppu();
        if (this.mode === 'open') {
          this.pagePos = this.pageTarget = clamp(this.pagePos - dx / (ppu * 1.45), -0.25, Math.max(0, this.pageCount - 1) + 0.25);
        } else if (this.openAnim < 0.05) {
          const sp = window.innerWidth < 640 ? 1.52 : 1.72;
          this.carouselPos = this.carouselTarget = clamp(this.carouselPos - dx / (ppu * sp), -0.35, Math.max(0, this.bookEntries.length - 1) + 0.35);
        }
      });

      const end = (e) => {
        this.pointers.delete(e.pointerId);
        if (this.pointers.size < 2) this.pinchStartDist = 0;
        if (!this.drag) return;
        const d = this.drag;
        this.drag = null;
        if (d.dist < 9) { this._handleTap(e); return; }
        const ppu = this._ppu();
        if (this.mode === 'open') {
          const throwDist = (d.vel / (ppu * 1.45)) * 4.5;
          this.pageTarget = clamp(Math.round(this.pagePos - throwDist), 0, Math.max(0, this.pageCount - 1));
        } else if (this.openAnim < 0.05) {
          const sp = window.innerWidth < 640 ? 1.52 : 1.72;
          const throwDist = (d.vel / (ppu * sp)) * 4.5;
          this.carouselTarget = clamp(Math.round(this.carouselPos - throwDist), 0, Math.max(0, this.bookEntries.length - 1));
        }
      };
      cv.addEventListener('pointerup', end);
      cv.addEventListener('pointercancel', (e) => { this.pointers.delete(e.pointerId); this.drag = null; });

      let wheelLock = 0;
      cv.addEventListener('wheel', (e) => {
        e.preventDefault();
        const delta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
        if (Math.abs(delta) < 5) return;
        const now = performance.now();
        if (now - wheelLock < 150) return;
        wheelLock = now;
        this.step(delta > 0 ? 1 : -1);
      }, { passive: false });

      window.addEventListener('resize', () => this.resize());
    }

    _handleTap(e) {
      const rect = this.canvas.getBoundingClientRect();
      this.pointerNDC.set(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
      this.raycaster.setFromCamera(this.pointerNDC, this.camera);

      if (this.mode === 'open') {
        const pageMeshes = [];
        if (this.frontCoverLeaf) pageMeshes.push(...this.frontCoverLeaf.children);
        this.openLeaves.forEach((l) => { if (l.visible) pageMeshes.push(l.children[1], l.children[2]); });
        const hitOpen = this.raycaster.intersectObjects(pageMeshes, true);
        if (!hitOpen.length && this.openAnim > 0.9) {
          this.cb.onRequestCloseJournal?.();
          return;
        }

        const relX = (e.clientX - rect.left) / rect.width;
        const curIdx = Math.round(this.pageTarget);
        if (relX < 0.16 && curIdx > 0) this.pageTarget = curIdx - 1;
        else if (relX > 0.84 && curIdx < this.pageCount - 1) this.pageTarget = curIdx + 1;
        else if (this.openAnim > 0.92) this.cb.onTapOpenSpread?.(this.openIdx, curIdx);
        return;
      }

      if (this.openAnim > 0.05) return;
      const curJ = clamp(Math.round(this.carouselTarget), 0, Math.max(0, this.bookEntries.length - 1));
      const meshes = this.bookEntries.map((b) => b.mesh);
      const hits = this.raycaster.intersectObjects(meshes, false);

      if (hits.length) {
        const hit = hits[0];
        const hitIdx = meshes.indexOf(hit.object);
        if (hitIdx === curJ) {
          if (hit.uv) {
            const u = hit.uv.x * BOOK_W;
            const v = hit.uv.y * BOOK_H;
            if (u > BOOK_W * 0.78 && v > BOOK_H * 0.80) {
              this.cb.onTapCoverBadge?.(hitIdx);
              return;
            }
          }
          this.cb.onRequestOpenJournal?.(hitIdx);
        } else if (hitIdx >= 0) {
          this.carouselTarget = hitIdx;
        }
        return;
      }

      const relX = (e.clientX - rect.left) / rect.width;
      if (relX < 0.25) this.step(-1);
      else if (relX > 0.75) this.step(1);
    }
  }

  return { Engine };
})();
