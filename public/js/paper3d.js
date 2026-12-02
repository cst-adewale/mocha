/* Paper by WeTransfer — GPU Moleskine Carousel + Exact Concave V-Valley Open Book & Thick Pages
 * Right-handed Three.js rotation math verified:
 *   For leaf along +X: x' = x*cos(ry), z' = -x*sin(ry)
 *   - Right resting page: ry = -V_ANGLE       -> x' > 0, z' = +x*sin(V) (outer edge closer to camera!)
 *   - Left resting page:  ry = -PI + V_ANGLE  -> x' < 0, z' = +x*sin(V) (outer edge closer to camera!)
 *   - Spine at x = 0, z = 0 sits cleanly recessed inside the V-valley, matching Daily / Movies / 2023!
 */
window.Paper3D = (() => {
  const BOOK_W = 1.24;
  const BOOK_H = 1.72;
  const CORNER_R = 0.105;
  const LEAF_W = 1.22;
  const LEAF_H = 1.66;
  const LEAF_THICK = 0.018;  // Visible crisp cardstock page thickness
  const COVER_THICK = 0.026; // Solid hardcover board thickness
  const V_ANGLE = 0.175;     // ~10 deg concave V-valley matching Movies & Daily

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

  // Bendable solid-thickness page leaf (front + back + rounded perimeter cream paper edge)
  function createThickLeafGeometry(w, h, thick, segsX = 24) {
    const halfT = thick * 0.5;
    const frontGeo = new THREE.PlaneGeometry(w, h, segsX, 1);
    frontGeo.translate(w / 2, 0, halfT);

    const backGeo = new THREE.PlaneGeometry(w, h, segsX, 1);
    backGeo.translate(w / 2, 0, -halfT);

    const r = w * 0.082;
    const pts = [];
    for (let i = 0; i <= segsX; i++) pts.push([(i / segsX) * (w - r), -h / 2]);
    for (let i = 1; i <= 6; i++) {
      const a = -Math.PI / 2 + (i / 6) * (Math.PI / 2);
      pts.push([w - r + Math.cos(a) * r, -h / 2 + r + Math.sin(a) * r]);
    }
    pts.push([w, h / 2 - r]);
    for (let i = 1; i <= 6; i++) {
      const a = (i / 6) * (Math.PI / 2);
      pts.push([w - r + Math.cos(a) * r, h / 2 - r + Math.sin(a) * r]);
    }
    for (let i = 1; i <= segsX; i++) pts.push([(1 - i / segsX) * (w - r), h / 2]);

    const posArr = [];
    const idxArr = [];
    for (let i = 0; i < pts.length; i++) {
      const [px, py] = pts[i];
      posArr.push(px, py, halfT, px, py, -halfT);
      if (i < pts.length - 1) {
        const a = i * 2, b = a + 1, c = a + 2, d = a + 3;
        idxArr.push(a, c, b, c, d, b);
      }
    }

    const rimGeo = new THREE.BufferGeometry();
    rimGeo.setAttribute('position', new THREE.Float32BufferAttribute(posArr, 3));
    rimGeo.setIndex(idxArr);
    rimGeo.computeVertexNormals();

    return {
      frontGeo, backGeo, rimGeo,
      frontBaseX: Float32Array.from(frontGeo.attributes.position.array.filter((_, j) => j % 3 === 0)),
      rimBaseX: Float32Array.from(rimGeo.attributes.position.array.filter((_, j) => j % 3 === 0)),
      rimBaseZ: Float32Array.from(rimGeo.attributes.position.array.filter((_, j) => j % 3 === 2)),
      halfT
    };
  }

  function makeHalfPageTexture(spreadCanvas, side, maxAniso) {
    const sw = Math.floor(spreadCanvas.width / 2);
    const sh = spreadCanvas.height;
    const r = Math.round(sw * 0.082);
    const c = document.createElement('canvas');
    c.width = sw; c.height = sh;
    const ctx = c.getContext('2d');

    ctx.save();
    ctx.beginPath();
    if (side === 0) {
      ctx.moveTo(0, 0); ctx.lineTo(sw - r, 0); ctx.quadraticCurveTo(sw, 0, sw, r);
      ctx.lineTo(sw, sh - r); ctx.quadraticCurveTo(sw, sh, sw - r, sh); ctx.lineTo(0, sh);
    } else {
      ctx.moveTo(sw, 0); ctx.lineTo(r, 0); ctx.quadraticCurveTo(0, 0, 0, r);
      ctx.lineTo(0, sh - r); ctx.quadraticCurveTo(0, sh, r, sh); ctx.lineTo(sw, sh);
    }
    ctx.closePath();
    ctx.clip();

    ctx.drawImage(spreadCanvas, side === 1 ? 0 : sw, 0, sw, sh, 0, 0, sw, sh);

    // Crisp center valley shadow
    const gx0 = side === 1 ? sw : 0;
    const gx1 = side === 1 ? sw * 0.84 : sw * 0.16;
    const grad = ctx.createLinearGradient(gx0, 0, gx1, 0);
    grad.addColorStop(0, 'rgba(18, 22, 42, 0.25)');
    grad.addColorStop(0.28, 'rgba(18, 22, 42, 0.08)');
    grad.addColorStop(1, 'rgba(18, 22, 42, 0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, sw, sh);

    // Subtle crisp paper border
    ctx.strokeStyle = 'rgba(244, 240, 232, 0.95)';
    ctx.lineWidth = 4;
    ctx.stroke();
    ctx.restore();

    const tex = new THREE.CanvasTexture(c);
    tex.anisotropy = maxAniso;
    tex.minFilter = THREE.LinearMipmapLinearFilter;
    tex.magFilter = THREE.LinearFilter;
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

      // 33° FOV gives Paper's authentic open-book V-valley perspective depth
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

      this.mode = 'carousel'; // 'carousel' | 'open'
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
      this.dCarousel = Math.max((isMobilePortrait ? 3.5 : 3.35) / tanH, (isMobilePortrait ? 1.78 : 2.05) / (tanH * this.camera.aspect));
      this.dOpen = Math.max(3.0 / tanH, (isMobilePortrait ? 3.25 : 3.75) / (tanH * this.camera.aspect));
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

      for (let i = 0; i < journals.length; i++) {
        const entry = await this._createBookEntry(journals[i]);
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
      this.mode = 'open';
      this.openTarget = 1;
      await this.setOpenPages(pages, 0);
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

      // 1. Opening Front Cover (front face ONLY -> never occludes Spread-0 Left page on its back!)
      const coverShape = createBookShape(BOOK_W, BOOK_H, CORNER_R);
      const coverFaceGeo = new THREE.ShapeGeometry(coverShape, 14);
      coverFaceGeo.translate(0, -BOOK_H / 2, LEAF_THICK * 0.5 + 0.005);
      const coverFrontMat = new THREE.MeshBasicMaterial({ map: entry.coverTex, side: THREE.FrontSide, transparent: true, opacity: 1 });
      const coverFrontMesh = new THREE.Mesh(coverFaceGeo, coverFrontMat);

      // Spread-0 Left Page built as a thick cardstock leaf cleanly aligned on the back of the cover
      const left0Parts = createThickLeafGeometry(LEAF_W, LEAF_H, LEAF_THICK, 1);
      const coverBackTex = makeHalfPageTexture(canvases[0], 1, this.maxAniso);
      coverBackTex.repeat.x = -1; coverBackTex.offset.x = 1;
      const left0BackMat = new THREE.MeshBasicMaterial({ map: coverBackTex, transparent: true, alphaTest: 0.2, side: THREE.BackSide });
      const left0RimMat = new THREE.MeshBasicMaterial({ color: 0xede7db, side: THREE.DoubleSide });

      this.frontCoverLeaf = new THREE.Group();
      this.frontCoverLeaf.add(
        coverFrontMesh,
        new THREE.Mesh(left0Parts.backGeo, left0BackMat),
        new THREE.Mesh(left0Parts.rimGeo, left0RimMat)
      );
      this.frontCoverLeaf.userData = {
        geometries: [coverFaceGeo, left0Parts.frontGeo, left0Parts.backGeo, left0Parts.rimGeo],
        coverFrontMesh,
        coverFrontMat,
        insideMat: left0BackMat,
        rimMat: left0RimMat,
        backTex: coverBackTex
      };
      this.openGroup.add(this.frontCoverLeaf);

      // 2. Back Hardcover (visible only while closed/opening, fades cleanly away once open)
      const backBoardGeo = new THREE.ExtrudeGeometry(coverShape, { depth: COVER_THICK, bevelEnabled: false, curveSegments: 14 });
      backBoardGeo.translate(0, -BOOK_H / 2, -COVER_THICK / 2);
      const backMats = [
        new THREE.MeshBasicMaterial({ color: entry.journal.coverColor || '#64B278', transparent: true, opacity: 1 }),
        new THREE.MeshBasicMaterial({ color: entry.journal.spineColor || '#48995F', transparent: true, opacity: 1 })
      ];
      this.backCoverBoard = new THREE.Mesh(backBoardGeo, backMats);
      this.openGroup.add(this.backCoverBoard);

      // 3. Thick Cardstock Spread Leaves
      for (let k = 0; k < canvases.length; k++) {
        const parts = createThickLeafGeometry(LEAF_W, LEAF_H, LEAF_THICK, 24);
        const frontTex = makeHalfPageTexture(canvases[k], 0, this.maxAniso);
        const backTex = makeHalfPageTexture(canvases[k + 1] || this.blankSpreadCanvas, 1, this.maxAniso);
        backTex.repeat.x = -1; backTex.offset.x = 1;

        const frontMat = new THREE.MeshBasicMaterial({ map: frontTex, transparent: true, alphaTest: 0.2, side: THREE.FrontSide });
        const backMat = new THREE.MeshBasicMaterial({ map: backTex, transparent: true, alphaTest: 0.2, side: THREE.BackSide });
        const rimMat = new THREE.MeshBasicMaterial({ color: 0xede7db, side: THREE.DoubleSide });

        const leafGroup = new THREE.Group();
        leafGroup.add(
          new THREE.Mesh(parts.frontGeo, frontMat),
          new THREE.Mesh(parts.backGeo, backMat),
          new THREE.Mesh(parts.rimGeo, rimMat)
        );
        leafGroup.userData = { parts, frontMat, backMat, rimMat, frontTex, backTex, bendAmt: 0 };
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
        leaf.userData.parts.frontGeo.dispose();
        leaf.userData.parts.backGeo.dispose();
        leaf.userData.parts.rimGeo.dispose();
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

    _applyThickBend(parts, amount) {
      const fPos = parts.frontGeo.attributes.position;
      const bPos = parts.backGeo.attributes.position;
      const rPos = parts.rimGeo.attributes.position;
      const halfT = parts.halfT;

      for (let i = 0; i < fPos.count; i++) {
        const zOff = amount * Math.sin((parts.frontBaseX[i] / LEAF_W) * Math.PI);
        fPos.setZ(i, halfT + zOff);
        bPos.setZ(i, -halfT + zOff);
      }
      for (let i = 0; i < rPos.count; i++) {
        const u = clamp(parts.rimBaseX[i] / LEAF_W, 0, 1);
        rPos.setZ(i, parts.rimBaseZ[i] + amount * Math.sin(u * Math.PI));
      }
      fPos.needsUpdate = true;
      bPos.needsUpdate = true;
      rPos.needsUpdate = true;
    }

    // EXACT PAPER CONCAVE V-VALLEY + STEPPED FANNED STACKS (Matching Daily, Movies, 2023, Sketches!)
    _layoutOpenBook(cur, openE) {
      const n = this.openLeaves.length;
      if (!this.frontCoverLeaf || n === 0) return;

      const isMobile = window.innerWidth < 640;
      const maxFan = isMobile ? 4 : 6;
      const fanStepX = isMobile ? 0.085 : 0.135; // Crisp visible peeking page slices on left & right
      const stackStepZ = 0.075;                  // Perspective step-back makes peeking pages progressively shorter!

      // TRUE CONCAVE V-VALLEY (right-handed Three.js):
      // rightRest = -V_ANGLE -> outer right edge moves to +Z (closer to camera!)
      // leftRest  = -PI + V_ANGLE -> outer left edge moves to +Z (closer to camera!)
      const rightRest = -V_ANGLE * openE;
      const leftRest = -Math.PI + V_ANGLE;

      // 1. Front Cover swings cleanly OUT toward the viewer (-PI/2) and lands as Spread-0 Left Page!
      const coverAngle = leftRest * openE;
      const leftBehindCover = clamp(cur, 0, maxFan);
      const coverClearanceZ = (LEAF_THICK + 0.02) * Math.max(0, 1 - openE * 1.6);
      const coverFanX = -leftBehindCover * fanStepX * openE;
      const coverFanZ = -leftBehindCover * stackStepZ * openE + coverClearanceZ;

      this.frontCoverLeaf.rotation.y = coverAngle;
      this.frontCoverLeaf.position.set(coverFanX, 0, coverFanZ);

      const coverAlpha = clamp(1 - (openE - 0.55) / 0.35, 0, 1);
      this.frontCoverLeaf.userData.coverFrontMesh.visible = coverAlpha > 0.01;
      this.frontCoverLeaf.userData.coverFrontMat.opacity = coverAlpha;

      const left0Shade = 1 - Math.min(leftBehindCover, 6) * 0.042;
      this.frontCoverLeaf.userData.insideMat.color.setScalar(left0Shade);
      this.frontCoverLeaf.userData.rimMat.color.setHex(0xede7db).multiplyScalar(left0Shade);

      // 2. Thick Spread Leaves
      let maxRightDist = 0;
      for (let i = 0; i < n; i++) {
        const leaf = this.openLeaves[i];
        const t = clamp(cur - i, 0, 1);
        const smoothT = t * t * (3 - 2 * t);
        let fanX = 0, fanZ = 0, shade = 1;

        if (i < cur - 0.001) {
          const distL = Math.min(Math.max(0, (cur - 1) - i), maxFan);
          const settle = clamp(cur - i, 0, 1);
          fanX = -distL * fanStepX * settle * openE;
          fanZ = -distL * stackStepZ * settle * openE + 0.004 * settle;
          shade = 1 - Math.min(distL, 6) * 0.042;
        } else {
          const distR = Math.min(Math.max(0, i - cur), maxFan);
          maxRightDist = Math.max(maxRightDist, distR);
          fanX = distR * fanStepX * openE;
          const closedZ = -distR * (LEAF_THICK + 0.004);
          const openZ = -distR * stackStepZ;
          fanZ = closedZ + (openZ - closedZ) * openE;
          shade = 1 - Math.min(distR, 6) * 0.042;
        }

        const liftZ = 0.055 * Math.sin(Math.PI * smoothT);
        leaf.position.set(fanX, 0, fanZ + liftZ);
        leaf.rotation.y = rightRest + (leftRest - rightRest) * smoothT;

        const bend = 0.095 * Math.sin(Math.PI * smoothT);
        if (Math.abs(bend - leaf.userData.bendAmt) > 0.0004 || (bend === 0 && leaf.userData.bendAmt !== 0)) {
          this._applyThickBend(leaf.userData.parts, bend);
          leaf.userData.bendAmt = bend;
        }

        leaf.userData.frontMat.color.setScalar(shade);
        leaf.userData.backMat.color.setScalar(shade);
        leaf.userData.rimMat.color.setHex(0xede7db).multiplyScalar(shade);
        leaf.visible = !(i < cur - maxFan - 1.5 || i > cur + maxFan + 1.5);
      }

      // 3. Back Hardcover fades cleanly away as open finishes
      if (this.backCoverBoard) {
        this.backCoverBoard.visible = coverAlpha > 0.01;
        this.backCoverBoard.material.forEach((m) => { m.opacity = coverAlpha; });
        const backClosedZ = -(maxRightDist * (LEAF_THICK + 0.004) + COVER_THICK * 0.8);
        const backOpenZ = -(maxRightDist * stackStepZ + COVER_THICK);
        this.backCoverBoard.position.set(maxRightDist * fanStepX * openE, 0, backClosedZ + (backOpenZ - backClosedZ) * openE);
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
        this.openLeaves.forEach((l) => { if (l.visible) pageMeshes.push(l.children[0], l.children[1]); });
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
