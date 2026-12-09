/**
 * Node.js Web Service for Render (serves ./public PWA + Multi-User Neon Postgres + Partitioned Cloudflare R2)
 */
import http from 'node:http';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { neon } from '@neondatabase/serverless';
import { S3Client, PutObjectCommand, GetObjectCommand } from '@aws-sdk/client-s3';
import {
  SESSION_COOKIE,
  SESSION_TTL_SECONDS,
  hashPassword,
  verifyPassword,
  generateSessionToken,
  hashToken,
  parseCookie,
  makeSessionCookie,
  clearSessionCookie,
  normalizeEmail,
  validateSignup
} from './lib/auth.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, 'public');
const PORT = Number(process.env.PORT || 3000);

// Auto-load local .env / .dev.vars when running `npm start` locally (Render env vars always win)
for (const fname of ['.env', '.dev.vars']) {
  const fpath = path.join(__dirname, fname);
  if (fsSync.existsSync(fpath)) {
    for (const line of fsSync.readFileSync(fpath, 'utf8').split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
      if (m && !process.env[m[1]]) {
        process.env[m[1]] = m[2].trim().replace(/^["']|["']$/g, '');
      }
    }
  }
}

const cleanEnv = (v) => (v ? String(v).trim().replace(/^psql\s+/i, '').replace(/^["']|["']$/g, '').trim() : '');
function getEnv(...names) {
  const wanted = new Set(names.map((n) => n.toUpperCase()));
  for (const [k, v] of Object.entries(process.env)) {
    if (wanted.has(k.trim().toUpperCase()) && cleanEnv(v)) return cleanEnv(v);
  }
  return '';
}
function findPostgresUrl() {
  const direct = getEnv(
    'DATABASE_URL', 'POSTGRES_URL', 'POSTGRESQL_URL', 'POSTGRES_PRISMA_URL',
    'NEON_DATABASE_URL', 'NEON_URL', 'NEON_DB_URL', 'NEON_CONNECTION_STRING', 'DB_URL'
  );
  if (direct) return direct;
  // Fallback: detect any env var containing a postgres:// or postgresql:// URI
  for (const [, v] of Object.entries(process.env)) {
    const cleaned = cleanEnv(v);
    if (/^postgres(ql)?:\/\//i.test(cleaned)) return cleaned;
  }
  return '';
}

const DATABASE_URL = findPostgresUrl();
const R2_ENDPOINT_RAW = getEnv('R2_ENDPOINT', 'CLOUDFLARE_R2_ENDPOINT', 'S3_ENDPOINT');
const R2_ACCOUNT_ID = getEnv('R2_ACCOUNT_ID', 'CLOUDFLARE_ACCOUNT_ID', 'CF_ACCOUNT_ID');
const R2_ACCESS_KEY_ID = getEnv('R2_ACCESS_KEY_ID', 'CLOUDFLARE_R2_ACCESS_KEY_ID', 'R2_ACCESS_KEY', 'AWS_ACCESS_KEY_ID');
const R2_SECRET_ACCESS_KEY = getEnv('R2_SECRET_ACCESS_KEY', 'CLOUDFLARE_R2_SECRET_ACCESS_KEY', 'R2_SECRET_KEY', 'AWS_SECRET_ACCESS_KEY');
const R2_BUCKET = getEnv('R2_BUCKET_NAME', 'R2_BUCKET', 'CLOUDFLARE_R2_BUCKET') || 'mocha';
const R2_ENDPOINT = R2_ENDPOINT_RAW || (R2_ACCOUNT_ID ? `https://${R2_ACCOUNT_ID}.r2.cloudflarestorage.com` : '');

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

const hasR2 = Boolean(R2_ENDPOINT && R2_ACCESS_KEY_ID && R2_SECRET_ACCESS_KEY);
const r2 = hasR2
  ? new S3Client({
      region: 'auto',
      endpoint: R2_ENDPOINT,
      credentials: {
        accessKeyId: R2_ACCESS_KEY_ID,
        secretAccessKey: R2_SECRET_ACCESS_KEY
      }
    })
  : null;

const hasDB = Boolean(DATABASE_URL);
const sql = hasDB ? neon(DATABASE_URL) : null;
let schemaChecked = false;

async function ensureSchema() {
  if (!sql || schemaChecked) return;
  await sql`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      email TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `;
  await sql`
    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      expires_at TIMESTAMPTZ NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `;
  await sql`CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions (user_id)`;
  await sql`
    CREATE TABLE IF NOT EXISTS journals (
      id TEXT PRIMARY KEY,
      user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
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
  // Safe migration if journals table existed before account partitioning
  await sql`ALTER TABLE journals ADD COLUMN IF NOT EXISTS user_id TEXT REFERENCES users(id) ON DELETE CASCADE`;
  await sql`CREATE INDEX IF NOT EXISTS idx_journals_user_updated ON journals (user_id, updated_at DESC)`;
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

function isHttpsReq(req) {
  return req.headers['x-forwarded-proto'] === 'https' || Boolean(req.socket.encrypted);
}

function sendJson(res, data, status = 200, extraHeaders = {}) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    ...extraHeaders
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

async function getAuthUser(req) {
  if (!sql) return null;
  const token = parseCookie(req.headers.cookie, SESSION_COOKIE);
  if (!token) return null;
  await ensureSchema();
  const th = await hashToken(token);
  const rows = await sql`
    SELECT u.id, u.name, u.email
    FROM sessions s
    JOIN users u ON u.id = s.user_id
    WHERE s.token_hash = ${th} AND s.expires_at > NOW()
    LIMIT 1
  `;
  return rows[0] || null;
}

async function createSessionForUser(userId) {
  const token = generateSessionToken();
  const th = await hashToken(token);
  const expiresAt = new Date(Date.now() + SESSION_TTL_SECONDS * 1000).toISOString();
  await sql`INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (${th}, ${userId}, ${expiresAt})`;
  return token;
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
  const https = isHttpsReq(req);

  try {
    if (!pathname.startsWith('/api/')) {
      return await serveStatic(req, res, pathname);
    }

    if (pathname === '/api/ping' && (req.method === 'GET' || req.method === 'HEAD')) {
      if (req.method === 'HEAD') {
        res.writeHead(200, { 'cache-control': 'no-store' });
        return res.end();
      }
      return sendJson(res, { ok: true, ts: Date.now() });
    }

    if (pathname === '/api/health' && req.method === 'GET') {
      let dbConnected = false;
      let dbError = null;
      if (sql) {
        try {
          await sql`SELECT 1`;
          dbConnected = true;
        } catch (err) {
          dbError = err.message || 'Database connection failed';
        }
      }
      const detectedEnvKeys = Object.keys(process.env).filter((k) =>
        /(DB|DATA|PG|POST|NEON|R2|CF|CLOUD|BUCKET|S3)/i.test(k)
      );
      return sendJson(res, {
        ok: true,
        host: 'render',
        cloud: hasDB && hasR2,
        db: hasDB,
        dbConnected,
        dbError,
        storage: hasR2,
        envCheck: {
          dbVar: Boolean(DATABASE_URL),
          r2Endpoint: Boolean(R2_ENDPOINT),
          r2Key: Boolean(R2_ACCESS_KEY_ID),
          r2Secret: Boolean(R2_SECRET_ACCESS_KEY),
          bucket: R2_BUCKET,
          detectedEnvKeys
        }
      });
    }

    /* ---------------- AUTHENTICATION ROUTES ---------------- */
    if (pathname === '/api/auth/me' && req.method === 'GET') {
      const user = await getAuthUser(req);
      return sendJson(res, { user, cloud: hasDB && hasR2, db: hasDB, storage: hasR2 });
    }

    if (pathname === '/api/auth/signup' && req.method === 'POST') {
      if (!sql) return sendJson(res, { error: 'Database not configured' }, 503);
      await ensureSchema();
      const body = JSON.parse((await readBody(req)).toString('utf8'));
      const validationErr = validateSignup(body);
      if (validationErr) return sendJson(res, { error: validationErr }, 400);

      const email = normalizeEmail(body.email);
      const name = String(body.name).trim();
      const existing = await sql`SELECT id FROM users WHERE email = ${email} LIMIT 1`;
      if (existing.length) return sendJson(res, { error: 'An account with that email already exists.' }, 409);

      const id = `u-${crypto.randomUUID()}`;
      const passwordHash = await hashPassword(body.password);
      await sql`INSERT INTO users (id, name, email, password_hash) VALUES (${id}, ${name}, ${email}, ${passwordHash})`;
      const token = await createSessionForUser(id);

      return sendJson(
        res,
        { user: { id, name, email }, db: hasDB, storage: hasR2, cloud: hasDB && hasR2 },
        201,
        { 'set-cookie': makeSessionCookie(token, https) }
      );
    }

    if (pathname === '/api/auth/login' && req.method === 'POST') {
      if (!sql) return sendJson(res, { error: 'Database not configured' }, 503);
      await ensureSchema();
      const body = JSON.parse((await readBody(req)).toString('utf8'));
      const email = normalizeEmail(body.email);
      const password = String(body.password || '');
      const rows = await sql`SELECT id, name, email, password_hash FROM users WHERE email = ${email} LIMIT 1`;
      const user = rows[0];
      if (!user || !(await verifyPassword(password, user.password_hash))) {
        return sendJson(res, { error: 'Invalid email or password.' }, 401);
      }

      const token = await createSessionForUser(user.id);
      return sendJson(
        res,
        { user: { id: user.id, name: user.name, email: user.email }, db: hasDB, storage: hasR2, cloud: hasDB && hasR2 },
        200,
        { 'set-cookie': makeSessionCookie(token, https) }
      );
    }

    if (pathname === '/api/auth/logout' && req.method === 'POST') {
      if (sql) {
        const token = parseCookie(req.headers.cookie, SESSION_COOKIE);
        if (token) {
          await ensureSchema();
          const th = await hashToken(token);
          await sql`DELETE FROM sessions WHERE token_hash = ${th}`;
        }
      }
      return sendJson(res, { ok: true }, 200, { 'set-cookie': clearSessionCookie(https) });
    }

    /* ---------------- PROTECTED MEDIA ROUTES (PARTITIONED PER USER IN R2) ---------------- */
    if (pathname.startsWith('/api/media/') && req.method === 'GET') {
      if (!r2) return sendJson(res, { error: 'Cloudflare R2 not configured' }, 503);
      const key = decodeURIComponent(pathname.slice('/api/media/'.length));
      if (!key || key.includes('..')) return sendJson(res, { error: 'Invalid key' }, 400);

      // Partition check: user-owned media keys under users/<userId>/... require authenticated owner
      const ownerMatch = key.match(/^users\/([^/]+)\//);
      if (ownerMatch && sql) {
        const user = await getAuthUser(req);
        if (!user || user.id !== ownerMatch[1]) return sendJson(res, { error: 'Unauthorized' }, 401);
      }

      try {
        const obj = await r2.send(new GetObjectCommand({ Bucket: R2_BUCKET, Key: key }));
        res.writeHead(200, {
          'content-type': obj.ContentType || 'image/webp',
          'cache-control': 'private, max-age=31536000, immutable'
        });
        obj.Body.pipe(res);
      } catch {
        res.writeHead(404);
        res.end('Not found');
      }
      return;
    }

    if (pathname === '/api/upload' && req.method === 'POST') {
      if (!r2) return sendJson(res, { error: 'Cloudflare R2 not configured' }, 503);
      const user = await getAuthUser(req);
      if (sql && !user) return sendJson(res, { error: 'Please sign in to upload photos.' }, 401);

      const contentType = req.headers['content-type'] || 'image/webp';
      const allowed = ['image/webp', 'image/png', 'image/jpeg'];
      if (!allowed.some((t) => contentType.startsWith(t))) {
        return sendJson(res, { error: 'Unsupported media type' }, 415);
      }
      const folder = (url.searchParams.get('folder') || 'photos').replace(/[^a-z0-9_-]/gi, '');
      const ext = contentType.includes('png') ? 'png' : contentType.includes('jpeg') ? 'jpg' : 'webp';
      const prefix = user ? `users/${user.id}/${folder}` : folder;
      const key = `${prefix}/${crypto.randomUUID()}.${ext}`;
      const body = await readBody(req);

      await r2.send(new PutObjectCommand({
        Bucket: R2_BUCKET,
        Key: key,
        Body: body,
        ContentType: contentType,
        CacheControl: 'private, max-age=31536000, immutable'
      }));

      return sendJson(res, { key, url: `/api/media/${key}` }, 201);
    }

    /* ---------------- PROTECTED JOURNAL & PAGE ROUTES (STRICTLY USER-PARTITIONED) ---------------- */
    if (!sql) return sendJson(res, { error: 'Neon DATABASE_URL not configured' }, 503);
    const user = await getAuthUser(req);
    if (!user) return sendJson(res, { error: 'Authentication required.' }, 401);
    await ensureSchema();

    if (pathname === '/api/journals' && req.method === 'GET') {
      const rows = await sql`
        SELECT j.*, COUNT(p.id)::int AS page_count
        FROM journals j
        LEFT JOIN pages p ON p.journal_id = j.id
        WHERE j.user_id = ${user.id}
        GROUP BY j.id
        ORDER BY j.updated_at DESC
      `;
      return sendJson(res, { journals: rows.map(mapJournal) });
    }

    if (pathname === '/api/journals' && req.method === 'POST') {
      const b = JSON.parse((await readBody(req)).toString('utf8'));
      const id = b.id || `j-${crypto.randomUUID()}`;
      // Verify ownership if updating an existing ID
      const existing = await sql`SELECT user_id FROM journals WHERE id = ${id} LIMIT 1`;
      if (existing.length && existing[0].user_id !== user.id) {
        return sendJson(res, { error: 'Forbidden' }, 403);
      }

      const [row] = await sql`
        INSERT INTO journals (id, user_id, title, entry_date, description, cover_color, spine_color, cover_image_url, show_cover_title, bg_shelf, bg_open, updated_at)
        VALUES (
          ${id}, ${user.id}, ${b.title || 'Untitled'}, ${b.date || ''}, ${b.desc || ''},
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
      await sql`DELETE FROM journals WHERE id = ${id} AND user_id = ${user.id}`;
      return sendJson(res, { deleted: id });
    }

    const jPages = pathname.match(/^\/api\/journals\/([^/]+)\/pages$/);
    if (jPages && req.method === 'GET') {
      const journalId = decodeURIComponent(jPages[1]);
      const owned = await sql`SELECT id FROM journals WHERE id = ${journalId} AND user_id = ${user.id} LIMIT 1`;
      if (!owned.length) return sendJson(res, { error: 'Not found' }, 404);
      const rows = await sql`
        SELECT * FROM pages WHERE journal_id = ${journalId} ORDER BY sort_order ASC, created_at ASC
      `;
      return sendJson(res, { pages: rows.map(mapPage) });
    }

    if (pathname === '/api/pages' && req.method === 'POST') {
      const p = JSON.parse((await readBody(req)).toString('utf8'));
      const owned = await sql`SELECT id FROM journals WHERE id = ${p.journalId} AND user_id = ${user.id} LIMIT 1`;
      if (!owned.length) return sendJson(res, { error: 'Forbidden' }, 403);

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
      await sql`UPDATE journals SET updated_at = NOW() WHERE id = ${p.journalId} AND user_id = ${user.id}`;
      return sendJson(res, { page: mapPage(row) }, 201);
    }

    if (pathname === '/api/pages/reorder' && req.method === 'POST') {
      const { journalId, orderedIds } = JSON.parse((await readBody(req)).toString('utf8'));
      if (!journalId || !Array.isArray(orderedIds)) return sendJson(res, { error: 'Invalid payload' }, 400);
      const owned = await sql`SELECT id FROM journals WHERE id = ${journalId} AND user_id = ${user.id} LIMIT 1`;
      if (!owned.length) return sendJson(res, { error: 'Forbidden' }, 403);

      for (let i = 0; i < orderedIds.length; i++) {
        await sql`UPDATE pages SET sort_order = ${i}, updated_at = NOW() WHERE id = ${orderedIds[i]} AND journal_id = ${journalId}`;
      }
      await sql`UPDATE journals SET updated_at = NOW() WHERE id = ${journalId} AND user_id = ${user.id}`;
      return sendJson(res, { ok: true });
    }

    const pDel = pathname.match(/^\/api\/pages\/([^/]+)$/);
    if (pDel && req.method === 'DELETE') {
      const id = decodeURIComponent(pDel[1]);
      await sql`
        DELETE FROM pages p
        USING journals j
        WHERE p.id = ${id} AND p.journal_id = j.id AND j.user_id = ${user.id}
      `;
      return sendJson(res, { deleted: id });
    }

    sendJson(res, { error: 'Not found' }, 404);
  } catch (err) {
    console.error(JSON.stringify({ message: 'server error', path: pathname, error: err?.message || String(err) }));
    sendJson(res, { error: 'Internal server error' }, 500);
  }
});

const KEEPALIVE_URL = getEnv('KEEPALIVE_URL', 'RENDER_EXTERNAL_URL', 'PUBLIC_URL').replace(/\/+$/, '');
const KEEPALIVE_INTERVAL_MS = 10 * 60 * 1000;

function startKeepAlivePinger() {
  if (!KEEPALIVE_URL) return;
  const ping = async () => {
    const nonce = crypto.randomBytes(6).toString('hex');
    const target = `${KEEPALIVE_URL}/api/ping?t=${Date.now()}&r=${nonce}`;
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), 10_000);
    try {
      const r = await fetch(target, {
        method: 'GET',
        headers: { 'user-agent': 'mocha-keepalive/1.0', 'cache-control': 'no-cache' },
        signal: ac.signal
      });
      console.log(JSON.stringify({ message: 'keepalive ping', status: r.status, nonce }));
    } catch (err) {
      console.warn(JSON.stringify({ message: 'keepalive ping failed', error: err?.message || String(err) }));
    } finally {
      clearTimeout(timer);
    }
  };
  const interval = setInterval(ping, KEEPALIVE_INTERVAL_MS);
  if (typeof interval.unref === 'function') interval.unref();
  console.log(JSON.stringify({ message: 'keepalive enabled', intervalMin: 10, target: `${KEEPALIVE_URL}/api/ping` }));
}

server.listen(PORT, '0.0.0.0', () => {
  console.log(JSON.stringify({ message: 'mocha listening', port: PORT, db: hasDB, r2: hasR2 }));
  startKeepAlivePinger();
});
