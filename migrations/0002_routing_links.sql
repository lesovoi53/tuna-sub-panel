-- Global routing links shared across all active users

CREATE TABLE IF NOT EXISTS routing_links (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  url TEXT NOT NULL,
  label TEXT NOT NULL DEFAULT '',
  scheme TEXT NOT NULL DEFAULT '',
  is_active INTEGER NOT NULL DEFAULT 1,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_routing_links_order ON routing_links(sort_order, id);

INSERT OR IGNORE INTO settings (key, value) VALUES ('routing_position', 'after');
