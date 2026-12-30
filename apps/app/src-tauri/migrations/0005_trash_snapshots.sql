-- 回收站（软删除）与章节历史快照
ALTER TABLE works ADD COLUMN deleted_at INTEGER;
ALTER TABLE chapters ADD COLUMN deleted_at INTEGER;
ALTER TABLE work_assets ADD COLUMN deleted_at INTEGER;
ALTER TABLE inspirations ADD COLUMN deleted_at INTEGER;

CREATE INDEX IF NOT EXISTS idx_works_deleted ON works(deleted_at, updated_at);
CREATE INDEX IF NOT EXISTS idx_chapters_deleted ON chapters(deleted_at, updated_at);
CREATE INDEX IF NOT EXISTS idx_work_assets_deleted ON work_assets(deleted_at, updated_at);
CREATE INDEX IF NOT EXISTS idx_inspirations_deleted ON inspirations(deleted_at, updated_at);

CREATE TABLE IF NOT EXISTS chapter_snapshots (
  id TEXT PRIMARY KEY NOT NULL,
  chapter_id TEXT NOT NULL,
  work_id TEXT NOT NULL,
  chapter_title TEXT NOT NULL DEFAULT '',
  content TEXT NOT NULL DEFAULT '',
  plain_text TEXT NOT NULL DEFAULT '',
  word_count INTEGER NOT NULL DEFAULT 0,
  reason TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_chapter_snapshots_chapter ON chapter_snapshots(chapter_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_chapter_snapshots_work ON chapter_snapshots(work_id, created_at DESC);