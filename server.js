/**
 * Node.js Web Service for Render (serves ./public PWA + Neon Postgres + Cloudflare R2 via S3 API)
 * Matches the exact same /api/* contract as the Cloudflare Worker in src/index.js.
 */
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { neon } from '@neondatabase/serverless';
import { S3Client, PutObjectCommand, GetObjectCommand } from '@aws-sdk/client-s3';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, 'public');
const PORT = Number(process.env.PORT || 3000);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon'
};

// Cloudflare R2 S3-compatible client (active when R2_ACCOUNT_ID + keys are set on Render)
const hasR2 = Boolean(
  process.env.R2_ACCOUNT_ID &&
  process.env.R2_ACCESS_KEY_ID &&
  process.env.R2_SECRET_ACCESS_KEY
);
const R2_BUCKET = process.env.R2_BUCKET_NAME || 'paper-media';
const r2 = hasR2
  ? new S3Client({
      region: 'auto',
      endpoint: `https://${process.env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
      credentials: {
        accessKeyId: process.env.R2_ACCESS_KEY_ID,
        secretAccessKey: process.env.R2_SECRET_ACCESS_KEY
      }
    })
  : null;

const hasDB = Boolean(process.env.DATABASE_URL);
const sql = hasDB ? neon(process.env.DATABASE_URL) : null;
let schemaChecked = false;

async function ensureSchema() {
  if (!sql || schemaChecked) return;
  await sql`
    CREATE TABLE IF NOT EXISTS journals (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL DEFAULT 'Untitled',
      entry_date TEXT DEFAULT '',
      description TEXT DEFAULT '',
      cover_color TEXT NOT NULL DEFAULT '#64B278',
      spine_color TEXT NOT NULL DEFAULT '#48995F',
      cover_image_url TEXT,
      show_cover_title BOOLEAN NOT NULL DEFAULT FALSE,
      bg_shelf TEXT NOT NULL DEFAULT '#7E7C9E',
      bg_open TEXT NOT NULL DEFAULT '#444B6E',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `;
  await sql`
    CREATE TABLE IF NOT EXISTS pages (
      id TEXT PRIMARY KEY,
      journal_id TEXT NOT NULL REFERENCES journals(id) ON DELETE CASCADE,
      sort_order INTEGER NOT NULL DEFAULT 0,
      template TEXT NOT NULL DEFAULT 'cream',
      meta JSONB NOT NULL DEFAULT '{}'::jsonb,
      items JSONB NOT NULL DEFAULT '[]'::jsonb,
      ink_url TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `;
  await sql`CREATE INDEX IF NOT EXISTS idx_pages_journal_order ON pages (journal_id, sort_order)`;
  schemaChecked = true;
}

function mapJournal(row) {
  return {
    id: row.id,
    title: row.title,
    date: row.entry_date || '',
    desc: row.description || '',
    coverColor: row.cover_color,
    spineColor: row.spine_color,
    coverImage: row.cover_image_url || null,
    showCoverTitle: Boolean(row.show_cover_title),
    bgShelf: row.bg_shelf,
    bgOpen: row.bg_open,
    pageCount: Number(row.page_count ?? 0),
    createdAt: new Date(row.created_at).getTime(),
    updatedAt: new Date(row.updated_at).getTime()
  };
}

function mapPage(row) {
  return {
    id: row.id,
    journalId: row.journal_id,
    order: Number(row.sort_order ?? 0),
    template: row.template || 'cream',
    meta: row.meta || {},
    items: Array.isArray(row.items) ? row.items : [],
    inkDataUrl: row.ink_url || null
  };
}

function sendJson(res, data, status = 200) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store'
  });
  res.end(body);
}

async function readBody(req, maxBytes = 15 * 1024 * 1024) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > maxBytes) throw new Error('Payload too large');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function serveStatic(req, res, pathname) {
  const safePath = path.normalize(pathname === '/' ? '/index.html' : pathname).replace(/^(\.\.[/\\])+/, '');
  const fullPath = path.join(PUBLIC_DIR, safePath);
  if (!fullPath.startsWith(PUBLIC_DIR)) {
    res.writeHead(403);
    return res.end('Forbidden');
  }
  try {
    const data = await fs.readFile(fullPath);
    const ext = path.extname(fullPath).toLowerCase();
    res.writeHead(200, {
      'content-type': MIME[ext] || 'application/octet-stream',
      'cache-control': ext === '.html' || ext === '.js' || ext === '.css' ? 'no-cache' : 'public, max-age=86400'
    });
    res.end(data);
  } catch {
    res.writeHead(404);
    res.end('Not found');
  }
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
  const { pathname } = url;

  try {
    if (!pathname.startsWith('/api/')) {
      return await serveStatic(req, res, pathname);
    }

    // Health check
    if (pathname === '/api/health' && req.method === 'GET') {
      return sendJson(res, { ok: true, host: 'render', cloud: hasDB && hasR2, db: hasDB, storage: hasR2 });
    }

    // Stream media from Cloudflare R2
    if (pathname.startsWith('/api/media/') && req.method === 'GET') {
      if (!r2) return sendJson(res, { error: 'Cloudflare R2 not configured' }, 503);
      const key = decodeURIComponent(pathname.slice('/api/media/'.length));
      if (!key || key.includes('..')) return sendJson(res, { error: 'Invalid key' }, 400);
      try {
        const obj = await r2.send(new GetObjectCommand({ Bucket: R2_BUCKET, Key: key }));
        res.writeHead(200, {
          'content-type': obj.ContentType || 'image/webp',
          'cache-control': 'public, max-age=31536000, immutable'
        });
        obj.Body.pipe(res);
      } catch {
        res.writeHead(404);
        res.end('Not found');
      }
      return;
    }

    // Upload lightweight WebP image to Cloudflare R2
    if (pathname === '/api/upload' && req.method === 'POST') {
      if (!r2) return sendJson(res, { error: 'Cloudflare R2 not configured' }, 503);
      const contentType = req.headers['content-type'] || 'image/webp';
      const allowed = ['image/webp', 'image/png', 'image/jpeg'];
      if (!allowed.some((t) => contentType.startsWith(t))) {
        return sendJson(res, { error: 'Unsupported media type' }, 415);
      }
      const folder = (url.searchParams.get('folder') || 'photos').replace(/[^a-z0-9_-]/gi, '');
      const ext = contentType.includes('png') ? 'png' : contentType.includes('jpeg') ? 'jpg' : 'webp';
      const key = `${folder}/${crypto.randomUUID()}.${ext}`;
      const body = await readBody(req);

      await r2.send(new PutObjectCommand({
        Bucket: R2_BUCKET,
        Key: key,
        Body: body,
        ContentType: contentType,
        CacheControl: 'public, max-age=31536000, immutable'
      }));

      const publicBase = process.env.R2_PUBLIC_URL ? process.env.R2_PUBLIC_URL.replace(/\/$/, '') : '';
      const mediaUrl = publicBase ? `${publicBase}/${key}` : `/api/media/${key}`;
      return sendJson(res, { key, url: mediaUrl }, 201);
    }

    // Database routes require Neon DATABASE_URL
    if (!sql) return sendJson(res, { error: 'Neon DATABASE_URL not configured' }, 503);
    await ensureSchema();

    if (pathname === '/api/journals' && req.method === 'GET') {
      const rows = await sql`
        SELECT j.*, COUNT(p.id)::int AS page_count
        FROM journals j
        LEFT JOIN pages p ON p.journal_id = j.id
        GROUP BY j.id
        ORDER BY j.updated_at DESC
      `;
      return sendJson(res, { journals: rows.map(mapJournal) });
    }

    if (pathname === '/api/journals' && req.method === 'POST') {
      const b = JSON.parse((await readBody(req)).toString('utf8'));
      const id = b.id || `j-${crypto.randomUUID()}`;
      const [row] = await sql`
        INSERT INTO journals (id, title, entry_date, description, cover_color, spine_color, cover_image_url, show_cover_title, bg_shelf, bg_open, updated_at)
        VALUES (
          ${id}, ${b.title || 'Untitled'}, ${b.date || ''}, ${b.desc || ''},
          ${b.coverColor || '#64B278'}, ${b.spineColor || '#48995F'}, ${b.coverImage || null},
          ${Boolean(b.showCoverTitle)}, ${b.bgShelf || '#7E7C9E'}, ${b.bgOpen || '#444B6E'}, NOW()
        )
        ON CONFLICT (id) DO UPDATE SET
          title = EXCLUDED.title, entry_date = EXCLUDED.entry_date, description = EXCLUDED.description,
          cover_color = EXCLUDED.cover_color, spine_color = EXCLUDED.spine_color,
          cover_image_url = EXCLUDED.cover_image_url, show_cover_title = EXCLUDED.show_cover_title,
          bg_shelf = EXCLUDED.bg_shelf, bg_open = EXCLUDED.bg_open, updated_at = NOW()
        RETURNING *
      `;
      return sendJson(res, { journal: mapJournal(row) }, 201);
    }

    const jDel = pathname.match(/^\/api\/journals\/([^/]+)$/);
    if (jDel && req.method === 'DELETE') {
      const id = decodeURIComponent(jDel[1]);
      await sql`DELETE FROM journals WHERE id = ${id}`;
      return sendJson(res, { deleted: id });
    }

    const jPages = pathname.match(/^\/api\/journals\/([^/]+)\/pages$/);
    if (jPages && req.method === 'GET') {
      const journalId = decodeURIComponent(jPages[1]);
      const rows = await sql`
        SELECT * FROM pages WHERE journal_id = ${journalId} ORDER BY sort_order ASC, created_at ASC
      `;
      return sendJson(res, { pages: rows.map(mapPage) });
    }

    if (pathname === '/api/pages' && req.method === 'POST') {
      const p = JSON.parse((await readBody(req)).toString('utf8'));
      const id = p.id || `p-${crypto.randomUUID()}`;
      const [row] = await sql`
        INSERT INTO pages (id, journal_id, sort_order, template, meta, items, ink_url, updated_at)
        VALUES (
          ${id}, ${p.journalId}, ${Number(p.order ?? 0)}, ${p.template || 'cream'},
          ${JSON.stringify(p.meta || {})}::jsonb, ${JSON.stringify(p.items || [])}::jsonb,
          ${p.inkDataUrl || null}, NOW()
        )
        ON CONFLICT (id) DO UPDATE SET
          sort_order = EXCLUDED.sort_order, template = EXCLUDED.template, meta = EXCLUDED.meta,
          items = EXCLUDED.items, ink_url = EXCLUDED.ink_url, updated_at = NOW()
        RETURNING *
      `;
      await sql`UPDATE journals SET updated_at = NOW() WHERE id = ${p.journalId}`;
      return sendJson(res, { page: mapPage(row) }, 201);
    }

    if (pathname === '/api/pages/reorder' && req.method === 'POST') {
      const { journalId, orderedIds } = JSON.parse((await readBody(req)).toString('utf8'));
      if (!journalId || !Array.isArray(orderedIds)) return sendJson(res, { error: 'Invalid payload' }, 400);
      for (let i = 0; i < orderedIds.length; i++) {
        await sql`UPDATE pages SET sort_order = ${i}, updated_at = NOW() WHERE id = ${orderedIds[i]} AND journal_id = ${journalId}`;
      }
      await sql`UPDATE journals SET updated_at = NOW() WHERE id = ${journalId}`;
      return sendJson(res, { ok: true });
    }

    const pDel = pathname.match(/^\/api\/pages\/([^/]+)$/);
    if (pDel && req.method === 'DELETE') {
      const id = decodeURIComponent(pDel[1]);
      await sql`DELETE FROM pages WHERE id = ${id}`;
      return sendJson(res, { deleted: id });
    }

    sendJson(res, { error: 'Not found' }, 404);
  } catch (err) {
    console.error(JSON.stringify({ message: 'server error', path: pathname, error: err?.message || String(err) }));
    sendJson(res, { error: 'Internal server error' }, 500);
  }
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(JSON.stringify({ message: 'paper-pwa listening', port: PORT, db: hasDB, r2: hasR2 }));
});
