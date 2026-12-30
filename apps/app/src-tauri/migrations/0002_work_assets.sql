CREATE TABLE IF NOT EXISTS work_assets (
  id TEXT PRIMARY KEY NOT NULL,
  work_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  aliases TEXT NOT NULL DEFAULT '[]',
  content TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  FOREIGN KEY (work_id) REFERENCES works(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_work_assets_work ON work_assets(work_id, kind, updated_at);
