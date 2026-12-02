-- Analytics, X-Hwid device tracking/limits, and per-user announce

ALTER TABLE users ADD COLUMN announce TEXT NOT NULL DEFAULT '';
ALTER TABLE users ADD COLUMN max_devices INTEGER;
ALTER TABLE users ADD COLUMN last_fetched_at INTEGER;
ALTER TABLE users ADD COLUMN fetch_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN last_user_agent TEXT NOT NULL DEFAULT '';
ALTER TABLE users ADD COLUMN last_country TEXT NOT NULL DEFAULT '';

CREATE TABLE IF NOT EXISTS user_devices (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  hwid TEXT NOT NULL,
  user_agent TEXT NOT NULL DEFAULT '',
  device_os TEXT NOT NULL DEFAULT '',
  country TEXT NOT NULL DEFAULT '',
  first_seen_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL,
  fetch_count INTEGER NOT NULL DEFAULT 1,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  UNIQUE(user_id, hwid)
);

CREATE INDEX IF NOT EXISTS idx_user_devices_user ON user_devices(user_id, last_seen_at DESC);
