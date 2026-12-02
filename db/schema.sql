-- Neon Postgres Schema for Paper PWA
-- Run once in the Neon SQL Editor (or auto-created by the Worker on first request)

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
);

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
);

CREATE INDEX IF NOT EXISTS idx_pages_journal_order ON pages (journal_id, sort_order);
