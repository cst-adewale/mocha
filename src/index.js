/**
 * Cloudflare Worker API for Paper PWA
 * - Database: Neon Serverless Postgres (env.DATABASE_URL via @neondatabase/serverless)
 * - Storage:  Cloudflare R2 (env.MEDIA_BUCKET) for lightweight WebP photos, covers, and ink layers
 * - Frontend: Static PWA served from ./public via Workers Static Assets
 */
import { neon } from '@neondatabase/serverless';

let schemaChecked = false;

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store'
    }
  });
}

async function ensureSchema(sql) {
  if (schemaChecked) return;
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

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const { pathname } = url;

    if (!pathname.startsWith('/api/')) {
      return env.ASSETS.fetch(request);
    }

    // Health / status check (tells the PWA whether Neon + R2 cloud sync is active)
    if (pathname === '/api/health' && request.method === 'GET') {
      return json({
        ok: true,
        cloud: Boolean(env.DATABASE_URL && env.MEDIA_BUCKET),
        db: Boolean(env.DATABASE_URL),
        storage: Boolean(env.MEDIA_BUCKET)
      });
    }

    // Serve stored WebP/PNG media directly from Cloudflare R2 (streamed, zero memory buffering)
    if (pathname.startsWith('/api/media/') && request.method === 'GET') {
      if (!env.MEDIA_BUCKET) return json({ error: 'R2 storage not bound' }, 503);
      const key = decodeURIComponent(pathname.slice('/api/media/'.length));
      if (!key || key.includes('..')) return json({ error: 'Invalid media key' }, 400);

      const obj = await env.MEDIA_BUCKET.get(key);
      if (!obj) return new Response('Not found', { status: 404 });

      const headers = new Headers();
      obj.writeHttpMetadata(headers);
      headers.set('etag', obj.httpEtag);
      headers.set('cache-control', 'public, max-age=31536000, immutable');
      return new Response(obj.body, { headers });
    }

    // Upload lightweight WebP image / ink layer directly to Cloudflare R2
    if (pathname === '/api/upload' && request.method === 'POST') {
      if (!env.MEDIA_BUCKET) return json({ error: 'R2 storage not bound' }, 503);
      const contentType = request.headers.get('content-type') || 'image/webp';
      const allowed = ['image/webp', 'image/png', 'image/jpeg'];
      if (!allowed.some((t) => contentType.startsWith(t))) {
        return json({ error: 'Unsupported media type' }, 415);
      }
      const folder = (url.searchParams.get('folder') || 'photos').replace(/[^a-z0-9_-]/gi, '');
      const ext = contentType.includes('png') ? 'png' : contentType.includes('jpeg') ? 'jpg' : 'webp';
      const key = `${folder}/${crypto.randomUUID()}.${ext}`;

      await env.MEDIA_BUCKET.put(key, request.body, {
        httpMetadata: {
          contentType,
          cacheControl: 'public, max-age=31536000, immutable'
        }
      });

      console.log(JSON.stringify({ message: 'r2 upload', key, contentType }));
      return json({ key, url: `/api/media/${key}` }, 201);
    }

    // All remaining endpoints require Neon DATABASE_URL
    if (!env.DATABASE_URL) {
      return json({ error: 'Neon DATABASE_URL secret not configured' }, 503);
    }

    try {
      const sql = neon(env.DATABASE_URL);
      await ensureSchema(sql);

      // GET /api/journals — list all journals with page counts
      if (pathname === '/api/journals' && request.method === 'GET') {
        const rows = await sql`
          SELECT j.*, COUNT(p.id)::int AS page_count
          FROM journals j
          LEFT JOIN pages p ON p.journal_id = j.id
          GROUP BY j.id
          ORDER BY j.updated_at DESC
        `;
        return json({ journals: rows.map(mapJournal) });
      }

      // POST /api/journals — create or upsert journal
      if (pathname === '/api/journals' && request.method === 'POST') {
        const b = await request.json();
        const id = b.id || `j-${crypto.randomUUID()}`;
        const [row] = await sql`
          INSERT INTO journals (id, title, entry_date, description, cover_color, spine_color, cover_image_url, show_cover_title, bg_shelf, bg_open, updated_at)
          VALUES (
            ${id},
            ${b.title || 'Untitled'},
            ${b.date || ''},
            ${b.desc || ''},
            ${b.coverColor || '#64B278'},
            ${b.spineColor || '#48995F'},
            ${b.coverImage || null},
            ${Boolean(b.showCoverTitle)},
            ${b.bgShelf || '#7E7C9E'},
            ${b.bgOpen || '#444B6E'},
            NOW()
          )
          ON CONFLICT (id) DO UPDATE SET
            title = EXCLUDED.title,
            entry_date = EXCLUDED.entry_date,
            description = EXCLUDED.description,
            cover_color = EXCLUDED.cover_color,
            spine_color = EXCLUDED.spine_color,
            cover_image_url = EXCLUDED.cover_image_url,
            show_cover_title = EXCLUDED.show_cover_title,
            bg_shelf = EXCLUDED.bg_shelf,
            bg_open = EXCLUDED.bg_open,
            updated_at = NOW()
          RETURNING *
        `;
        return json({ journal: mapJournal(row) }, 201);
      }

      // DELETE /api/journals/:id
      const jDelMatch = pathname.match(/^\/api\/journals\/([^/]+)$/);
      if (jDelMatch && request.method === 'DELETE') {
        const id = decodeURIComponent(jDelMatch[1]);
        await sql`DELETE FROM journals WHERE id = ${id}`;
        return json({ deleted: id });
      }

      // GET /api/journals/:id/pages
      const jPagesMatch = pathname.match(/^\/api\/journals\/([^/]+)\/pages$/);
      if (jPagesMatch && request.method === 'GET') {
        const journalId = decodeURIComponent(jPagesMatch[1]);
        const rows = await sql`
          SELECT * FROM pages
          WHERE journal_id = ${journalId}
          ORDER BY sort_order ASC, created_at ASC
        `;
        return json({ pages: rows.map(mapPage) });
      }

      // POST /api/pages — create or upsert a spread page
      if (pathname === '/api/pages' && request.method === 'POST') {
        const p = await request.json();
        const id = p.id || `p-${crypto.randomUUID()}`;
        const [row] = await sql`
          INSERT INTO pages (id, journal_id, sort_order, template, meta, items, ink_url, updated_at)
          VALUES (
            ${id},
            ${p.journalId},
            ${Number(p.order ?? 0)},
            ${p.template || 'cream'},
            ${JSON.stringify(p.meta || {})}::jsonb,
            ${JSON.stringify(p.items || [])}::jsonb,
            ${p.inkDataUrl || null},
            NOW()
          )
          ON CONFLICT (id) DO UPDATE SET
            sort_order = EXCLUDED.sort_order,
            template = EXCLUDED.template,
            meta = EXCLUDED.meta,
            items = EXCLUDED.items,
            ink_url = EXCLUDED.ink_url,
            updated_at = NOW()
          RETURNING *
        `;
        await sql`UPDATE journals SET updated_at = NOW() WHERE id = ${p.journalId}`;
        return json({ page: mapPage(row) }, 201);
      }

      // POST /api/pages/reorder — update sort_order for pages in a journal
      if (pathname === '/api/pages/reorder' && request.method === 'POST') {
        const { journalId, orderedIds } = await request.json();
        if (!journalId || !Array.isArray(orderedIds)) return json({ error: 'Invalid payload' }, 400);
        for (let i = 0; i < orderedIds.length; i++) {
          await sql`UPDATE pages SET sort_order = ${i}, updated_at = NOW() WHERE id = ${orderedIds[i]} AND journal_id = ${journalId}`;
        }
        await sql`UPDATE journals SET updated_at = NOW() WHERE id = ${journalId}`;
        return json({ ok: true });
      }

      // DELETE /api/pages/:id
      const pDelMatch = pathname.match(/^\/api\/pages\/([^/]+)$/);
      if (pDelMatch && request.method === 'DELETE') {
        const id = decodeURIComponent(pDelMatch[1]);
        await sql`DELETE FROM pages WHERE id = ${id}`;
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
