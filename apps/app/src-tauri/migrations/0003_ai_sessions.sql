CREATE TABLE IF NOT EXISTS ai_sessions (
  id TEXT PRIMARY KEY NOT NULL,
  work_id TEXT NOT NULL,
  chapter_id TEXT NOT NULL DEFAULT '',
  mode TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  FOREIGN KEY (work_id) REFERENCES works(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_ai_sessions_work ON ai_sessions(work_id, updated_at);
