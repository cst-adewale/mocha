/* Paper Templates, Spread Renderer & Starter Demo Journals (matching reference screenshots) */
window.PaperTemplates = (() => {
  const SPREAD_W = 1536;
  const SPREAD_H = 1056;

  const TEMPLATES = [
    { id: 'cream', name: 'Warm Paper', bg: '#FBF9F4', preview: '#FBF9F4' },
    { id: 'white', name: 'Studio White', bg: '#FFFFFF', preview: '#FFFFFF' },
    { id: 'dots', name: 'Dot Grid', bg: '#FAF8F3', preview: 'radial-gradient(#b9b4a8 1.2px, #FAF8F3 1.2px)' },
    { id: 'lined', name: 'Lined', bg: '#FAF7F0', preview: 'repeating-linear-gradient(#FAF7F0 0 11px, #dcd6c8 11px 12px)' },
    { id: 'grid', name: 'Graph Grid', bg: '#FAF9F6', preview: 'linear-gradient(#e4e1d8 1px, transparent 1px), linear-gradient(90deg, #e4e1d8 1px, #FAF9F6 1px)' },
    { id: 'calendar', name: 'Calendar Grid', bg: '#EFE8DB', preview: 'linear-gradient(#d3c7b4 1px, transparent 1px), linear-gradient(90deg, #d3c7b4 1px, #EFE8DB 1px)' }
  ];

  let grainTile = null;
  function getGrainTile() {
    if (grainTile) return grainTile;
    const c = document.createElement('canvas');
    c.width = 160;
    c.height = 160;
    const ctx = c.getContext('2d');
    const img = ctx.createImageData(160, 160);
    let s = 1337;
    for (let i = 0; i < img.data.length; i += 4) {
      s = (s * 16807) % 2147483647;
      const v = s & 255;
      img.data[i] = v; img.data[i + 1] = v; img.data[i + 2] = v; img.data[i + 3] = 7;
    }
    ctx.putImageData(img, 0, 0);
    grainTile = c;
    return c;
  }

  function drawTemplate(ctx, templateId = 'cream', w = SPREAD_W, h = SPREAD_H, meta = {}) {
    const tpl = TEMPLATES.find((t) => t.id === templateId) || TEMPLATES[0];
    ctx.save();
    ctx.fillStyle = tpl.bg;
    ctx.fillRect(0, 0, w, h);

    const pat = ctx.createPattern(getGrainTile(), 'repeat');
    if (pat) { ctx.fillStyle = pat; ctx.fillRect(0, 0, w, h); }

    const lineCol = 'rgba(65,58,48,0.14)';
    if (templateId === 'dots') {
      ctx.fillStyle = 'rgba(70,64,54,0.22)';
      for (let y = 52; y < h - 36; y += 38) {
        for (let x = 52; x < w - 36; x += 38) {
          ctx.beginPath(); ctx.arc(x, y, 1.8, 0, Math.PI * 2); ctx.fill();
        }
      }
    } else if (templateId === 'lined') {
      ctx.strokeStyle = lineCol; ctx.lineWidth = 1.5;
      for (let y = 110; y < h - 50; y += 44) {
        ctx.beginPath();
        ctx.moveTo(64, y); ctx.lineTo(w / 2 - 44, y);
        ctx.moveTo(w / 2 + 44, y); ctx.lineTo(w - 64, y);
        ctx.stroke();
      }
    } else if (templateId === 'grid') {
      ctx.strokeStyle = lineCol; ctx.lineWidth = 1;
      ctx.beginPath();
      for (let x = 36; x < w; x += 36) { ctx.moveTo(x, 0); ctx.lineTo(x, h); }
      for (let y = 36; y < h; y += 36) { ctx.moveTo(0, y); ctx.lineTo(w, y); }
      ctx.stroke();
    } else if (templateId === 'calendar') {
      const gx = 210, gy = 130, gw = w - 270, gh = h - 190;
      const cw = gw / 7, ch = gh / 5;
      ctx.strokeStyle = 'rgba(50,42,34,0.22)'; ctx.lineWidth = 1.5;
      for (let i = 0; i <= 7; i++) { ctx.beginPath(); ctx.moveTo(gx + i * cw, gy); ctx.lineTo(gx + i * cw, gy + gh); ctx.stroke(); }
      for (let j = 0; j <= 5; j++) { ctx.beginPath(); ctx.moveTo(gx, gy + j * ch); ctx.lineTo(gx + gw, gy + j * ch); ctx.stroke(); }
      const days = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
      ctx.fillStyle = 'rgba(50,42,34,0.68)'; ctx.font = '600 18px Inter, sans-serif';
      days.forEach((d, i) => ctx.fillText(d, gx + i * cw + 12, gy - 16));
      ctx.font = '700 68px Inter, sans-serif'; ctx.fillStyle = 'rgba(42,36,30,0.82)';
      ctx.fillText(meta.monthNum || '01', 56, 118);
      ctx.font = '600 22px Inter, sans-serif'; ctx.fillStyle = 'rgba(50,42,34,0.65)';
      ctx.fillText(meta.monthLabel || 'JANUARY', w - 210, 82);
      ctx.font = '500 16px Inter, sans-serif'; ctx.fillStyle = 'rgba(50,42,34,0.45)';
      let dayNum = 1;
      for (let r = 0; r < 5; r++) {
        for (let c = 0; c < 7; c++) {
          if (dayNum <= 31) ctx.fillText(String(dayNum++), gx + c * cw + 10, gy + r * ch + 26);
        }
      }
    }
    ctx.restore();
  }

  const imgCache = new Map();
  function loadImg(src) {
    if (!src) return Promise.resolve(null);
    if (imgCache.has(src)) return imgCache.get(src);
    const p = new Promise((resolve) => {
      const im = new Image();
      // Only set crossOrigin for external http(s) URLs; same-origin /api/media/* MUST send session cookies!
      const isCrossOrigin = /^https?:\/\//i.test(src) && !src.startsWith(location.origin);
      if (isCrossOrigin) im.crossOrigin = 'anonymous';
      im.onload = () => resolve(im);
      im.onerror = () => {
        imgCache.delete(src); // Never cache failed loads
        resolve(null);
      };
      im.src = src;
    });
    imgCache.set(src, p);
    return p;
  }

  function primeImg(url, dataUrl) {
    if (!url || !dataUrl) return;
    const p = loadImg(dataUrl);
    imgCache.set(url, p);
  }

  function roundRect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    if (r <= 0) { ctx.rect(x, y, w, h); return; }
    ctx.moveTo(x + r, y); ctx.lineTo(x + w - r, y); ctx.quadraticCurveTo(x + w, y, x + w, y + r);
    ctx.lineTo(x + w, y + h - r); ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
    ctx.lineTo(x + r, y + h); ctx.quadraticCurveTo(x, y + h, x, y + h - r);
    ctx.lineTo(x, y + r); ctx.quadraticCurveTo(x, y, x + r, y); ctx.closePath();
  }

  function drawCoverImg(ctx, im, x, y, w, h, r) {
    ctx.save();
    roundRect(ctx, x, y, w, h, r);
    ctx.clip();
    const ir = im.width / im.height;
    const tr = w / h;
    let sx = 0, sy = 0, sw = im.width, sh = im.height;
    if (ir > tr) { sw = im.height * tr; sx = (im.width - sw) / 2; }
    else { sh = im.width / tr; sy = (im.height - sh) / 2; }
    ctx.drawImage(im, sx, sy, sw, sh, x, y, w, h);
    ctx.restore();
  }

  async function drawItem(ctx, it) {
    ctx.save();
    ctx.translate(it.x, it.y);
    ctx.rotate((it.rot || 0) * Math.PI / 180);

    if (it.type === 'photo') {
      const im = await loadImg(it.src);
      const w = it.w, h = it.h, frame = it.frame || 'rounded';
      if (frame === 'polaroid') {
        const pad = 16, bot = 54;
        ctx.shadowColor = 'rgba(20,24,38,0.22)'; ctx.shadowBlur = 18; ctx.shadowOffsetY = 8;
        ctx.fillStyle = '#FFFFFF';
        roundRect(ctx, -w / 2 - pad, -h / 2 - pad, w + pad * 2, h + pad + bot, 4); ctx.fill();
        ctx.shadowColor = 'transparent';
        if (im) drawCoverImg(ctx, im, -w / 2, -h / 2, w, h, 2);
        if (it.caption) {
          ctx.fillStyle = '#403c37'; ctx.font = '600 26px Caveat, cursive'; ctx.textAlign = 'center';
          ctx.fillText(it.caption, 0, h / 2 + 36);
        }
      } else if (frame === 'sticker') {
        // White die-cut sticker outline matching Movies / journalthea scrapbook spreads
        ctx.shadowColor = 'rgba(20,24,38,0.22)'; ctx.shadowBlur = 14; ctx.shadowOffsetY = 5;
        ctx.fillStyle = '#FFFFFF';
        roundRect(ctx, -w / 2 - 11, -h / 2 - 11, w + 22, h + 22, 24);
        ctx.fill();
        ctx.shadowColor = 'transparent';
        if (im) drawCoverImg(ctx, im, -w / 2, -h / 2, w, h, 16);
      } else if (frame === 'border') {
        const pad = 14;
        ctx.shadowColor = 'rgba(20,24,38,0.2)'; ctx.shadowBlur = 16; ctx.shadowOffsetY = 6;
        ctx.fillStyle = '#FFFFFF';
        roundRect(ctx, -w / 2 - pad, -h / 2 - pad, w + pad * 2, h + pad * 2, 3); ctx.fill();
        ctx.shadowColor = 'transparent';
        if (im) drawCoverImg(ctx, im, -w / 2, -h / 2, w, h, 1);
      } else if (frame === 'tape') {
        ctx.shadowColor = 'rgba(20,24,38,0.18)'; ctx.shadowBlur = 14; ctx.shadowOffsetY = 5;
        ctx.fillStyle = '#FFFFFF'; ctx.fillRect(-w / 2 - 8, -h / 2 - 8, w + 16, h + 16);
        ctx.shadowColor = 'transparent';
        if (im) drawCoverImg(ctx, im, -w / 2, -h / 2, w, h, 0);
        ctx.save(); ctx.translate(0, -h / 2 - 8); ctx.rotate(-0.04);
        ctx.fillStyle = 'rgba(232,198,128,0.74)'; ctx.fillRect(-52, -13, 104, 26); ctx.restore();
      } else {
        const r = frame === 'rounded' ? 14 : 0;
        ctx.shadowColor = 'rgba(20,24,38,0.16)'; ctx.shadowBlur = 14; ctx.shadowOffsetY = 5;
        ctx.fillStyle = '#eee'; roundRect(ctx, -w / 2, -h / 2, w, h, r); ctx.fill();
        ctx.shadowColor = 'transparent';
        if (im) drawCoverImg(ctx, im, -w / 2, -h / 2, w, h, r);
      }
    } else if (it.type === 'text') {
      const fam = it.font === 'serif' ? '"Playfair Display", Georgia, serif'
        : it.font === 'sans' ? 'Inter, -apple-system, sans-serif'
        : 'Caveat, cursive';
      const size = it.fontSize || 42;
      ctx.font = `600 ${size}px ${fam}`;
      ctx.fillStyle = it.color || '#25262E';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      const lines = (it.text || '').split('\n');
      const lh = size * 1.18;
      const sy = -((lines.length - 1) * lh) / 2;
      lines.forEach((line, idx) => ctx.fillText(line, 0, sy + idx * lh));
    } else if (it.type === 'palette') {
      const cols = it.colors || ['#D5D0D5', '#AC8E9E', '#67748A', '#3C5675', '#606B49'];
      const startX = -((cols.length - 1) * 50) / 2;
      cols.forEach((col, i) => {
        ctx.fillStyle = col; ctx.beginPath(); ctx.arc(startX + i * 50, 0, 20, 0, Math.PI * 2); ctx.fill();
      });
    } else if (it.type === 'artcard') {
      drawArtCard(ctx, it);
    }
    ctx.restore();
  }

  function drawArtCard(ctx, it) {
    const w = it.w, h = it.h, x = -w / 2, y = -h / 2;
    ctx.save();
    if (it.frame === 'polaroid') {
      ctx.shadowColor = 'rgba(20,24,38,0.18)'; ctx.shadowBlur = 16; ctx.shadowOffsetY = 6;
      ctx.fillStyle = '#fff'; roundRect(ctx, x - 14, y - 14, w + 28, h + 62, 4); ctx.fill();
      ctx.shadowColor = 'transparent';
    }
    roundRect(ctx, x, y, w, h, it.frame === 'polaroid' ? 2 : 8);
    ctx.clip();
    const g = ctx.createLinearGradient(x, y, x, y + h);
    g.addColorStop(0, it.c1 || '#6b8eb8'); g.addColorStop(0.55, it.c2 || '#d7a88a'); g.addColorStop(1, it.c3 || '#3c4c63');
    ctx.fillStyle = g; ctx.fillRect(x, y, w, h);
    ctx.fillStyle = 'rgba(255,244,218,0.85)';
    ctx.beginPath(); ctx.arc(x + w * (it.sunX ?? 0.65), y + h * (it.sunY ?? 0.3), w * 0.12, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = 'rgba(48,66,90,0.52)';
    ctx.beginPath(); ctx.moveTo(x, y + h); ctx.lineTo(x, y + h * 0.62);
    ctx.quadraticCurveTo(x + w * 0.3, y + h * 0.44, x + w * 0.62, y + h * 0.64);
    ctx.quadraticCurveTo(x + w * 0.85, y + h * 0.52, x + w, y + h * 0.6); ctx.lineTo(x + w, y + h); ctx.fill();
    ctx.fillStyle = 'rgba(28,39,58,0.75)';
    ctx.beginPath(); ctx.moveTo(x, y + h); ctx.lineTo(x, y + h * 0.76);
    ctx.quadraticCurveTo(x + w * 0.42, y + h * 0.62, x + w * 0.78, y + h * 0.79);
    ctx.lineTo(x + w, y + h * 0.73); ctx.lineTo(x + w, y + h); ctx.fill();
    ctx.restore();
    if (it.frame === 'polaroid' && it.caption) {
      ctx.fillStyle = '#403c37'; ctx.font = '600 24px Caveat, cursive'; ctx.textAlign = 'center';
      ctx.fillText(it.caption, 0, h / 2 + 34);
    }
  }

  async function renderSpreadCanvas(page, w = SPREAD_W, h = SPREAD_H) {
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    const ctx = c.getContext('2d');
    ctx.save();
    ctx.scale(w / SPREAD_W, h / SPREAD_H);
    drawTemplate(ctx, page.template || 'cream', SPREAD_W, SPREAD_H, page.meta || {});
    for (const it of (page.items || [])) await drawItem(ctx, it);
    if (page.inkDataUrl) {
      const inkImg = await loadImg(page.inkDataUrl);
      if (inkImg) ctx.drawImage(inkImg, 0, 0, SPREAD_W, SPREAD_H);
    }
    ctx.restore();
    return c;
  }

  function createStarterData() {
    const now = Date.now();
    const id = (p) => `${p}-${crypto.randomUUID ? crypto.randomUUID().slice(0, 12) : Date.now().toString(36) + Math.random().toString(36).slice(2, 7)}`;
    const jDemo = id('j'), jDaily = id('j'), j2026 = id('j'), jEmpty = id('j');
    const journals = [
      {
        id: jDemo,
        title: 'Mocha',
        date: '2026-12-01',
        desc: 'Visual spreads, collages, and quick sketches.',
        coverColor: '#64B278',
        spineColor: '#48995F',
        coverImage: 'assets/cover-emerald.svg',
        showCoverTitle: true,
        bgShelf: '#7E7C9E',
        bgOpen: '#444B6E',
        createdAt: now - 4000,
        updatedAt: now - 100
      },
      {
        id: jDaily,
        title: 'Daily',
        date: '2026-12-01',
        desc: 'Daily photo spreads, sunsets, and color notes.',
        coverColor: '#EDE5D7',
        spineColor: '#D49A6A',
        coverImage: 'assets/cover-waves.jpg',
        showCoverTitle: false,
        bgShelf: '#7F7D9E',
        bgOpen: '#454C6E',
        createdAt: now - 3000,
        updatedAt: now - 200
      },
      {
        id: j2026,
        title: '2026',
        date: '2026-12-02',
        desc: 'Monthly calendar scrapbook and travel snapshots.',
        coverColor: '#5B86C5',
        spineColor: '#3B65A3',
        coverImage: 'assets/cover-travel.jpg',
        showCoverTitle: false,
        bgShelf: '#7A88A8',
        bgOpen: '#4B97D8',
        createdAt: now - 2000,
        updatedAt: now - 300
      },
      {
        id: jEmpty,
        title: 'Journal',
        date: '2026-12-02',
        desc: '',
        coverColor: '#B5A37B',
        spineColor: '#F5B82E',
        coverImage: null,
        showCoverTitle: false,
        bgShelf: '#817E9C',
        bgOpen: '#444B6E',
        createdAt: now - 1000,
        updatedAt: now - 400
      }
    ];

    const pages = [
      {
        id: id('p'), journalId: jDemo, order: 0, template: 'cream',
        items: [
          { id: 'i1', type: 'artcard', x: 560, y: 480, w: 220, h: 310, rot: 0, c1: '#7e9bb8', c2: '#d9c5b4', c3: '#52687e' },
          { id: 'i2', type: 'artcard', x: 775, y: 315, w: 225, h: 255, rot: 0, c1: '#5680b8', c2: '#e4c2a2', c3: '#364d6b' },
          { id: 'i3', type: 'artcard', x: 1005, y: 375, w: 205, h: 215, rot: 0, c1: '#8ca9c4', c2: '#c5d4df', c3: '#5e768d' },
          { id: 'i4', type: 'artcard', x: 530, y: 785, w: 220, h: 225, rot: 0, c1: '#a2b7c7', c2: '#e6be9e', c3: '#5c4a3e' },
          { id: 'i5', type: 'artcard', x: 775, y: 615, w: 225, h: 245, rot: 0, c1: '#7e9384', c2: '#c8b89b', c3: '#445345' },
          { id: 'i6', type: 'artcard', x: 1010, y: 635, w: 215, h: 225, rot: 0, c1: '#6e849e', c2: '#d5a894', c3: '#4a4048' },
          { id: 'i7', type: 'palette', x: 905, y: 808, w: 250, h: 48, rot: 0, colors: ['#D5D0D5', '#AC8E9E', '#67748A', '#3C5675', '#606B49'] },
          { id: 'i8', type: 'text', x: 355, y: 240, w: 210, h: 90, rot: -4, text: 'Romantic\naesthetics', font: 'hand', fontSize: 44, color: '#393734' },
          { id: 'i9', type: 'text', x: 1125, y: 215, w: 190, h: 60, rot: 3, text: 'Sunsets ⤵', font: 'hand', fontSize: 44, color: '#393734' },
          { id: 'i10', type: 'text', x: 340, y: 620, w: 180, h: 80, rot: -3, text: 'Coastal\nair', font: 'hand', fontSize: 42, color: '#393734' },
          { id: 'i11', type: 'text', x: 1215, y: 645, w: 210, h: 90, rot: 2, text: 'Quiet\nmornings', font: 'hand', fontSize: 42, color: '#393734' },
          { id: 'i12', type: 'text', x: 1110, y: 880, w: 220, h: 80, rot: -2, text: 'Small color\npalette', font: 'hand', fontSize: 38, color: '#4c4945' }
        ],
        inkDataUrl: null
      },
      {
        id: id('p'), journalId: jDemo, order: 1, template: 'calendar',
        meta: { monthNum: '08', monthLabel: 'AUGUST' },
        items: [
          { id: 'i21', type: 'artcard', x: 470, y: 390, w: 230, h: 210, rot: -6, frame: 'polaroid', caption: 'Coastline', c1: '#4c94c8', c2: '#f0c78e', c3: '#2a567a' },
          { id: 'i22', type: 'artcard', x: 870, y: 510, w: 260, h: 230, rot: 4, frame: 'polaroid', caption: 'Golden hour', c1: '#e08b63', c2: '#f4d38b', c3: '#5a3f54' },
          { id: 'i23', type: 'artcard', x: 1210, y: 385, w: 210, h: 225, rot: -3, frame: 'polaroid', caption: 'Evening walk', c1: '#3a4a78', c2: '#8974a8', c3: '#1f2642' }
        ],
        inkDataUrl: null
      },
      {
        id: id('p'), journalId: jDemo, order: 2, template: 'lined',
        items: [
          { id: 'i31', type: 'text', x: 380, y: 240, w: 400, h: 80, rot: 0, text: 'WISH LIST', font: 'sans', fontSize: 52, color: '#2b2b32' },
          { id: 'i32', type: 'text', x: 390, y: 450, w: 420, h: 200, rot: 0, text: '• Tap any spread to edit\n• Drop photos onto pages\n• Sketch with Mocha tools', font: 'hand', fontSize: 42, color: '#45423d' }
        ],
        inkDataUrl: null
      },
      { id: id('p'), journalId: jDemo, order: 3, template: 'dots', items: [], inkDataUrl: null },
      {
        id: id('p'), journalId: jDaily, order: 0, template: 'cream',
        items: [
          { id: 'dy1', type: 'artcard', x: 480, y: 520, w: 360, h: 460, rot: -2, frame: 'polaroid', caption: 'Sunday light', c1: '#7fa8c9', c2: '#f2d3b1', c3: '#4e5d73' },
          { id: 'dy2', type: 'artcard', x: 1040, y: 430, w: 340, h: 270, rot: 3, frame: 'polaroid', caption: 'Window seat', c1: '#9db4a4', c2: '#e8d7bd', c3: '#4f6257' },
          { id: 'dy3', type: 'text', x: 1050, y: 760, w: 380, h: 120, rot: -1, text: 'Moments worth\nholding onto', font: 'hand', fontSize: 48, color: '#3a3733' }
        ],
        inkDataUrl: null
      },
      { id: id('p'), journalId: jDaily, order: 1, template: 'white', items: [], inkDataUrl: null },
      {
        id: id('p'), journalId: j2026, order: 0, template: 'calendar',
        meta: { monthNum: '01', monthLabel: 'JANUARY' },
        items: [
          { id: 't1', type: 'artcard', x: 520, y: 480, w: 260, h: 230, rot: 4, frame: 'polaroid', caption: 'New year', c1: '#4d92c9', c2: '#efc488', c3: '#b86248' }
        ],
        inkDataUrl: null
      },
      { id: id('p'), journalId: j2026, order: 1, template: 'cream', items: [], inkDataUrl: null }
    ];

    return { journals, pages };
  }

  async function renderCoverCanvas(journal) {
    const COVER_W = 720, COVER_H = 1000;
    const c = document.createElement('canvas');
    c.width = COVER_W; c.height = COVER_H;
    const ctx = c.getContext('2d');
    const spineW = Math.round(COVER_W * 0.115);

    ctx.fillStyle = journal.coverColor || '#64B278';
    ctx.fillRect(0, 0, COVER_W, COVER_H);

    if (journal.coverImage) {
      const im = await loadImg(journal.coverImage);
      if (im) {
        const tx = spineW, tw = COVER_W - tx;
        const ir = im.width / im.height, tr = tw / COVER_H;
        let sx = 0, sy = 0, sw = im.width, sh = im.height;
        if (ir > tr) { sw = im.height * tr; sx = (im.width - sw) / 2; }
        else { sh = im.width / tr; sy = (im.height - sh) / 2; }
        ctx.drawImage(im, sx, sy, sw, sh, tx, 0, tw, COVER_H);
      }
    }

    // Moleskine cloth spine strip + subtle hinge creases
    ctx.fillStyle = journal.spineColor || '#48995F';
    ctx.fillRect(0, 0, spineW, COVER_H);
    const sg = ctx.createLinearGradient(0, 0, spineW, 0);
    sg.addColorStop(0, 'rgba(255,255,255,0.14)'); sg.addColorStop(0.25, 'rgba(0,0,0,0.04)');
    sg.addColorStop(0.75, 'rgba(255,255,255,0.06)'); sg.addColorStop(1, 'rgba(0,0,0,0.18)');
    ctx.fillStyle = sg; ctx.fillRect(0, 0, spineW, COVER_H);

    ctx.fillStyle = 'rgba(0,0,0,0.12)'; ctx.fillRect(spineW, 0, 3, COVER_H);
    ctx.fillStyle = 'rgba(255,255,255,0.22)'; ctx.fillRect(spineW + 3, 0, 2, COVER_H);
    ctx.fillStyle = 'rgba(0,0,0,0.07)'; ctx.fillRect(spineW + 18, 0, 2, COVER_H);
    ctx.fillStyle = 'rgba(255,255,255,0.16)'; ctx.fillRect(spineW + 20, 0, 2, COVER_H);

    const pat = ctx.createPattern(getGrainTile(), 'repeat');
    if (pat) { ctx.fillStyle = pat; ctx.fillRect(0, 0, COVER_W, COVER_H); }

    if (journal.showCoverTitle && journal.title) {
      ctx.save();
      const cx = spineW + (COVER_W - spineW) / 2;
      // Sample center luminance so light/white covers get dark ink title instead of white-on-white
      let isLightCover = false;
      try {
        const s = ctx.getImageData(Math.round(cx - 120), Math.round(COVER_H * 0.42), 240, 140).data;
        let lumSum = 0;
        for (let i = 0; i < s.length; i += 16) lumSum += 0.2126 * s[i] + 0.7152 * s[i + 1] + 0.0722 * s[i + 2];
        isLightCover = (lumSum / (s.length / 16)) > 188;
      } catch {}
      ctx.fillStyle = isLightCover ? 'rgba(35, 36, 46, 0.92)' : 'rgba(255, 255, 255, 0.96)';
      ctx.shadowColor = isLightCover ? 'rgba(255, 255, 255, 0.65)' : 'rgba(0, 0, 0, 0.32)';
      ctx.shadowBlur = 14;
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      const words = journal.title.toUpperCase().split(/\s+/);
      const fs = words.some((w) => w.length > 8) ? 58 : 74;
      ctx.font = `700 ${fs}px -apple-system, BlinkMacSystemFont, "Inter", sans-serif`;
      const sy = COVER_H * 0.48 - ((words.length - 1) * fs * 0.56);
      words.forEach((w, i) => ctx.fillText(w, cx, sy + i * fs * 1.12));
      ctx.restore();
    }

    // Paper top-right sliders badge
    const bx = COVER_W - 64, by = 64;
    ctx.save();
    ctx.fillStyle = 'rgba(38, 36, 40, 0.62)';
    ctx.beginPath(); ctx.arc(bx, by, 28, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = '#FFFFFF'; ctx.lineWidth = 3.2; ctx.lineCap = 'round';
    ctx.beginPath(); ctx.moveTo(bx - 12, by - 7); ctx.lineTo(bx + 12, by - 7);
    ctx.moveTo(bx - 12, by + 7); ctx.lineTo(bx + 12, by + 7); ctx.stroke();
    ctx.fillStyle = '#FFFFFF';
    ctx.beginPath(); ctx.arc(bx + 5, by - 7, 5, 0, Math.PI * 2); ctx.fill();
    ctx.beginPath(); ctx.arc(bx - 5, by + 7, 5, 0, Math.PI * 2); ctx.fill();
    ctx.restore();
    return c;
  }

  return { SPREAD_W, SPREAD_H, TEMPLATES, drawTemplate, renderCoverCanvas, renderSpreadCanvas, drawItem, loadImg, primeImg, createStarterData };
})();
