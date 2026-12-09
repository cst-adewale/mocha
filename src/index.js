/**
 * Cloudflare Worker API for Mocha PWA (Multi-User Neon Postgres + Partitioned Cloudflare R2)
 */
import { neon } from '@neondatabase/serverless';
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
} from '../lib/auth.js';

let schemaChecked = false;

function json(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      ...extraHeaders
    }
  });
}

async function ensureSchema(sql) {
  if (schemaChecked) return;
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

async function getAuthUser(request, sql) {
  if (!sql) return null;
  const token = parseCookie(request.headers.get('cookie'), SESSION_COOKIE);
  if (!token) return null;
  await ensureSchema(sql);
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

async function createSessionForUser(sql, userId) {
  const token = generateSessionToken();
  const th = await hashToken(token);
  const expiresAt = new Date(Date.now() + SESSION_TTL_SECONDS * 1000).toISOString();
  await sql`INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (${th}, ${userId}, ${expiresAt})`;
  return token;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const { pathname } = url;
    const isHttps = url.protocol === 'https:';

    if (!pathname.startsWith('/api/')) {
      return env.ASSETS.fetch(request);
    }

    const cleanDb = (v) => (v ? String(v).trim().replace(/^psql\s+/i, '').replace(/^["']|["']$/g, '').trim() : '');
    let dbUrl = '';
    const dbNames = new Set(['DATABASE_URL', 'POSTGRES_URL', 'POSTGRESQL_URL', 'NEON_DATABASE_URL', 'NEON_URL', 'NEON_DB_URL', 'DB_URL']);
    for (const [k, v] of Object.entries(env || {})) {
      if (typeof v !== 'string') continue;
      if (dbNames.has(k.trim().toUpperCase()) && cleanDb(v)) { dbUrl = cleanDb(v); break; }
    }
    if (!dbUrl) {
      for (const [, v] of Object.entries(env || {})) {
        if (typeof v === 'string' && /^postgres(ql)?:\/\//i.test(cleanDb(v))) { dbUrl = cleanDb(v); break; }
      }
    }
    const hasDB = Boolean(dbUrl);
    const hasR2 = Boolean(env.MEDIA_BUCKET);
    const sql = hasDB ? neon(dbUrl) : null;

    if (pathname === '/api/ping' && (request.method === 'GET' || request.method === 'HEAD')) {
      return json({ ok: true, ts: Date.now() });
    }

    if (pathname === '/api/health' && request.method === 'GET') {
      let dbConnected = false;
      let dbError = null;
      if (sql) {
        try { await sql`SELECT 1`; dbConnected = true; }
        catch (err) { dbError = err.message || 'Database connection failed'; }
      }
      const detectedEnvKeys = Object.keys(env || {}).filter((k) =>
        /(DB|DATA|PG|POST|NEON|R2|MEDIA|BUCKET)/i.test(k)
      );
      return json({ ok: true, host: 'cloudflare', cloud: hasDB && hasR2, db: hasDB, dbConnected, dbError, storage: hasR2, detectedEnvKeys });
    }

    try {
      /* ---------------- AUTHENTICATION ROUTES ---------------- */
      if (pathname === '/api/auth/me' && request.method === 'GET') {
        const user = await getAuthUser(request, sql);
        return json({ user, cloud: hasDB && hasR2, db: hasDB, storage: hasR2 });
      }

      if (pathname === '/api/auth/signup' && request.method === 'POST') {
        if (!sql) return json({ error: 'Database not configured' }, 503);
        await ensureSchema(sql);
        const body = await request.json();
        const err = validateSignup(body);
        if (err) return json({ error: err }, 400);

        const email = normalizeEmail(body.email);
        const name = String(body.name).trim();
        const existing = await sql`SELECT id FROM users WHERE email = ${email} LIMIT 1`;
        if (existing.length) return json({ error: 'An account with that email already exists.' }, 409);

        const id = `u-${crypto.randomUUID()}`;
        const passwordHash = await hashPassword(body.password);
        await sql`INSERT INTO users (id, name, email, password_hash) VALUES (${id}, ${name}, ${email}, ${passwordHash})`;
        const token = await createSessionForUser(sql, id);

        return json(
          { user: { id, name, email }, db: hasDB, storage: hasR2, cloud: hasDB && hasR2 },
          201,
          { 'set-cookie': makeSessionCookie(token, isHttps) }
        );
      }

      if (pathname === '/api/auth/login' && request.method === 'POST') {
        if (!sql) return json({ error: 'Database not configured' }, 503);
        await ensureSchema(sql);
        const body = await request.json();
        const email = normalizeEmail(body.email);
        const password = String(body.password || '');
        const rows = await sql`SELECT id, name, email, password_hash FROM users WHERE email = ${email} LIMIT 1`;
        const user = rows[0];
        if (!user || !(await verifyPassword(password, user.password_hash))) {
          return json({ error: 'Invalid email or password.' }, 401);
        }
        const token = await createSessionForUser(sql, user.id);
        return json(
          { user: { id: user.id, name: user.name, email: user.email }, db: hasDB, storage: hasR2, cloud: hasDB && hasR2 },
          200,
          { 'set-cookie': makeSessionCookie(token, isHttps) }
        );
      }

      if (pathname === '/api/auth/logout' && request.method === 'POST') {
        if (sql) {
          const token = parseCookie(request.headers.get('cookie'), SESSION_COOKIE);
          if (token) {
            await ensureSchema(sql);
            const th = await hashToken(token);
            await sql`DELETE FROM sessions WHERE token_hash = ${th}`;
          }
        }
        return json({ ok: true }, 200, { 'set-cookie': clearSessionCookie(isHttps) });
      }

      /* ---------------- PROTECTED R2 MEDIA ROUTES ---------------- */
      if (pathname.startsWith('/api/media/') && request.method === 'GET') {
        if (!env.MEDIA_BUCKET) return json({ error: 'R2 storage not bound' }, 503);
        const key = decodeURIComponent(pathname.slice('/api/media/'.length));
        if (!key || key.includes('..')) return json({ error: 'Invalid media key' }, 400);

        const ownerMatch = key.match(/^users\/([^/]+)\//);
        if (ownerMatch && sql) {
          const user = await getAuthUser(request, sql);
          if (!user || user.id !== ownerMatch[1]) return json({ error: 'Unauthorized' }, 401);
        }

        const obj = await env.MEDIA_BUCKET.get(key);
        if (!obj) return new Response('Not found', { status: 404 });

        const headers = new Headers();
        obj.writeHttpMetadata(headers);
        headers.set('etag', obj.httpEtag);
        headers.set('cache-control', 'private, max-age=31536000, immutable');
        return new Response(obj.body, { headers });
      }

      if (pathname === '/api/upload' && request.method === 'POST') {
        if (!env.MEDIA_BUCKET) return json({ error: 'R2 storage not bound' }, 503);
        const user = await getAuthUser(request, sql);
        if (sql && !user) return json({ error: 'Please sign in to upload photos.' }, 401);

        const contentType = request.headers.get('content-type') || 'image/webp';
        const allowed = ['image/webp', 'image/png', 'image/jpeg'];
        if (!allowed.some((t) => contentType.startsWith(t))) return json({ error: 'Unsupported media type' }, 415);

        const folder = (url.searchParams.get('folder') || 'photos').replace(/[^a-z0-9_-]/gi, '');
        const ext = contentType.includes('png') ? 'png' : contentType.includes('jpeg') ? 'jpg' : 'webp';
        const prefix = user ? `users/${user.id}/${folder}` : folder;
        const key = `${prefix}/${crypto.randomUUID()}.${ext}`;

        await env.MEDIA_BUCKET.put(key, request.body, {
          httpMetadata: { contentType, cacheControl: 'private, max-age=31536000, immutable' }
        });
        console.log(JSON.stringify({ message: 'r2 upload', key, contentType }));
        return json({ key, url: `/api/media/${key}` }, 201);
      }

      /* ---------------- PROTECTED USER-PARTITIONED DB ROUTES ---------------- */
      if (!sql) return json({ error: 'Neon DATABASE_URL secret not configured' }, 503);
      const user = await getAuthUser(request, sql);
      if (!user) return json({ error: 'Authentication required.' }, 401);
      await ensureSchema(sql);

      if (pathname === '/api/journals' && request.method === 'GET') {
        const rows = await sql`
          SELECT j.*, COUNT(p.id)::int AS page_count
          FROM journals j
          LEFT JOIN pages p ON p.journal_id = j.id
          WHERE j.user_id = ${user.id}
          GROUP BY j.id
          ORDER BY j.updated_at DESC
        `;
        return json({ journals: rows.map(mapJournal) });
      }

      if (pathname === '/api/journals' && request.method === 'POST') {
        const b = await request.json();
        const id = b.id || `j-${crypto.randomUUID()}`;
        const existing = await sql`SELECT user_id FROM journals WHERE id = ${id} LIMIT 1`;
        if (existing.length && existing[0].user_id !== user.id) return json({ error: 'Forbidden' }, 403);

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
        return json({ journal: mapJournal(row) }, 201);
      }

      const jDelMatch = pathname.match(/^\/api\/journals\/([^/]+)$/);
      if (jDelMatch && request.method === 'DELETE') {
        const id = decodeURIComponent(jDelMatch[1]);
        await sql`DELETE FROM journals WHERE id = ${id} AND user_id = ${user.id}`;
        return json({ deleted: id });
      }

      const jPagesMatch = pathname.match(/^\/api\/journals\/([^/]+)\/pages$/);
      if (jPagesMatch && request.method === 'GET') {
        const journalId = decodeURIComponent(jPagesMatch[1]);
        const owned = await sql`SELECT id FROM journals WHERE id = ${journalId} AND user_id = ${user.id} LIMIT 1`;
        if (!owned.length) return json({ error: 'Not found' }, 404);
        const rows = await sql`
          SELECT * FROM pages WHERE journal_id = ${journalId} ORDER BY sort_order ASC, created_at ASC
        `;
        return json({ pages: rows.map(mapPage) });
      }

      if (pathname === '/api/pages' && request.method === 'POST') {
        const p = await request.json();
        const owned = await sql`SELECT id FROM journals WHERE id = ${p.journalId} AND user_id = ${user.id} LIMIT 1`;
        if (!owned.length) return json({ error: 'Forbidden' }, 403);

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
        return json({ page: mapPage(row) }, 201);
      }

      if (pathname === '/api/pages/reorder' && request.method === 'POST') {
        const { journalId, orderedIds } = await request.json();
        if (!journalId || !Array.isArray(orderedIds)) return json({ error: 'Invalid payload' }, 400);
        const owned = await sql`SELECT id FROM journals WHERE id = ${journalId} AND user_id = ${user.id} LIMIT 1`;
        if (!owned.length) return json({ error: 'Forbidden' }, 403);

        for (let i = 0; i < orderedIds.length; i++) {
          await sql`UPDATE pages SET sort_order = ${i}, updated_at = NOW() WHERE id = ${orderedIds[i]} AND journal_id = ${journalId}`;
        }
        await sql`UPDATE journals SET updated_at = NOW() WHERE id = ${journalId} AND user_id = ${user.id}`;
        return json({ ok: true });
      }

      const pDelMatch = pathname.match(/^\/api\/pages\/([^/]+)$/);
      if (pDelMatch && request.method === 'DELETE') {
        const id = decodeURIComponent(pDelMatch[1]);
        await sql`
          DELETE FROM pages p
          USING journals j
          WHERE p.id = ${id} AND p.journal_id = j.id AND j.user_id = ${user.id}
        `;
        return json({ deleted: id });
      }

      return json({ error: 'Route not found' }, 404);
    } catch (err) {
      console.error(JSON.stringify({
        message: 'api error',
        path: pathname,
        method: request.method,
        error: err instanceof Error ? err.message : String(err)
      }));
      return json({ error: 'Internal server error' }, 500);
    }
  }
};
