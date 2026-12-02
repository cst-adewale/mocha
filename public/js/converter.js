/* Any-format -> Crisp Lightweight WebP Converter (runs locally before Cloudflare R2 upload) */
window.WebPConverter = (() => {
  const loadScript = (src) => new Promise((resolve, reject) => {
    if (document.querySelector(`script[src="${src}"]`)) return resolve();
    const s = document.createElement('script');
    s.src = src;
    s.onload = resolve;
    s.onerror = () => reject(new Error('Could not load decoder: ' + src));
    document.head.appendChild(s);
  });

  const getExt = (file) => ((file.name || '').split('.').pop() || '').toLowerCase();

  async function normalizeInput(file) {
    const ext = getExt(file);
    if (ext === 'heic' || ext === 'heif' || /hei[cf]/i.test(file.type)) {
      if (!window.heic2any) {
        await loadScript('https://cdn.jsdelivr.net/npm/heic2any@0.0.4/dist/heic2any.min.js');
      }
      const res = await window.heic2any({ blob: file, toType: 'image/png' });
      return Array.isArray(res) ? res[0] : res;
    }
    if (ext === 'tif' || ext === 'tiff' || file.type === 'image/tiff') {
      if (!window.UTIF) {
        await loadScript('https://cdn.jsdelivr.net/npm/utif@3.1.0/UTIF.js');
      }
      const buf = await file.arrayBuffer();
      const ifds = window.UTIF.decode(buf);
      window.UTIF.decodeImage(buf, ifds[0]);
      const rgba = window.UTIF.toRGBA8(ifds[0]);
      const c = document.createElement('canvas');
      c.width = ifds[0].width;
      c.height = ifds[0].height;
      c.getContext('2d').putImageData(
        new ImageData(new Uint8ClampedArray(rgba), c.width, c.height),
        0,
        0
      );
      return new Promise((r) => c.toBlob(r, 'image/png'));
    }
    return file;
  }

  async function decodeImage(blob) {
    try {
      return await createImageBitmap(blob, { imageOrientation: 'from-image' });
    } catch {
      const url = URL.createObjectURL(blob);
      const img = new Image();
      img.decoding = 'async';
      img.src = url;
      await img.decode();
      URL.revokeObjectURL(url);
      return img;
    }
  }

  function makeCanvas(w, h) {
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(w));
    c.height = Math.max(1, Math.round(h));
    return c;
  }

  function stepResize(source, maxSide) {
    let w = source.width || source.naturalWidth;
    let h = source.height || source.naturalHeight;
    const scale = maxSide && Math.max(w, h) > maxSide ? maxSide / Math.max(w, h) : 1;
    const tw = Math.max(1, Math.round(w * scale));
    const th = Math.max(1, Math.round(h * scale));

    let cur = makeCanvas(w, h);
    cur.getContext('2d').drawImage(source, 0, 0, w, h);

    while (w * 0.5 > tw * 1.05 && h * 0.5 > th * 1.05) {
      w = Math.round(w * 0.5);
      h = Math.round(h * 0.5);
      const next = makeCanvas(w, h);
      const nctx = next.getContext('2d');
      nctx.imageSmoothingEnabled = true;
      nctx.imageSmoothingQuality = 'high';
      nctx.drawImage(cur, 0, 0, w, h);
      cur = next;
    }

    if (w !== tw || h !== th) {
      const fin = makeCanvas(tw, th);
      const fctx = fin.getContext('2d');
      fctx.imageSmoothingEnabled = true;
      fctx.imageSmoothingQuality = 'high';
      fctx.drawImage(cur, 0, 0, tw, th);
      cur = fin;
    }

    return { canvas: cur, scaled: scale < 1 };
  }

  function gentleSharpen(canvas, amount = 0.16) {
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    const { width: w, height: h } = canvas;
    if (w < 3 || h < 3) return;
    const img = ctx.getImageData(0, 0, w, h);
    const src = img.data;
    const out = new Uint8ClampedArray(src);
    const center = 1 + 4 * amount;
    const row = w * 4;

    for (let y = 1; y < h - 1; y++) {
      const rowOff = y * row;
      for (let x = 1; x < w - 1; x++) {
        const i = rowOff + x * 4;
        for (let k = 0; k < 3; k++) {
          const val =
            center * src[i + k] -
            amount * (src[i + k - 4] + src[i + k + 4] + src[i + k - row] + src[i + k + row]);
          out[i + k] = val < 0 ? 0 : val > 255 ? 255 : val;
        }
      }
    }
    img.data.set(out);
    ctx.putImageData(img, 0, 0);
  }

  function encodeWebP(canvas, quality) {
    return new Promise((resolve, reject) => {
      canvas.toBlob(
        (blob) => (blob ? resolve(blob) : reject(new Error('WebP encoding failed'))),
        'image/webp',
        quality
      );
    });
  }

  function blobToDataURL(blob) {
    return new Promise((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(r.result);
      r.onerror = () => reject(r.error);
      r.readAsDataURL(blob);
    });
  }

  async function convert(file, opts = {}) {
    const { quality = 0.88, maxSide = 2048, sharpen = true } = opts;
    const normalized = await normalizeInput(file);
    const bmp = await decodeImage(normalized);
    const { canvas, scaled } = stepResize(bmp, maxSide);
    if (sharpen && scaled) gentleSharpen(canvas, 0.16);
    const blob = await encodeWebP(canvas, quality);
    const dataUrl = await blobToDataURL(blob);
    bmp.close?.();
    return {
      blob,
      dataUrl,
      width: canvas.width,
      height: canvas.height,
      origSize: file.size || blob.size,
      newSize: blob.size
    };
  }

  function formatBytes(bytes) {
    if (!bytes && bytes !== 0) return '';
    if (bytes < 1024) return bytes + ' B';
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(0) + ' KB';
    return (bytes / (1024 * 1024)).toFixed(2) + ' MB';
  }

  return { convert, blobToDataURL, formatBytes };
})();
