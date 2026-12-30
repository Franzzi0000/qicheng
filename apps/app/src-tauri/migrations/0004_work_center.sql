-- 作品中心：结构化资料、大纲节点、灵感库（全局 / 作品）
ALTER TABLE work_assets ADD COLUMN summary TEXT NOT NULL DEFAULT '';
ALTER TABLE work_assets ADD COLUMN category TEXT NOT NULL DEFAULT '';
ALTER TABLE work_assets ADD COLUMN meta TEXT NOT NULL DEFAULT '{}';
ALTER TABLE work_assets ADD COLUMN source TEXT NOT NULL DEFAULT 'manual';

CREATE TABLE IF NOT EXISTS outline_nodes (
  id TEXT PRIMARY KEY NOT NULL,
  work_id TEXT NOT NULL,
  type TEXT NOT NULL DEFAULT 'chapter',
  parent_id TEXT,
  title TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  beats TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'planned',
  chapter_id TEXT,
  character_ids TEXT NOT NULL DEFAULT '[]',
  lore_ids TEXT NOT NULL DEFAULT '[]',
  sort_order INTEGER NOT NULL DEFAULT 0,
  source TEXT NOT NULL DEFAULT 'manual',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  FOREIGN KEY (work_id) REFERENCES works(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_outline_nodes_work ON outline_nodes(work_id, type, sort_order);

CREATE TABLE IF NOT EXISTS inspirations (
  id TEXT PRIMARY KEY NOT NULL,
  work_id TEXT,
  origin_label TEXT NOT NULL DEFAULT '',
  title TEXT NOT NULL DEFAULT '',
  content TEXT NOT NULL DEFAULT '',
  tags TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'inbox',
  pinned INTEGER NOT NULL DEFAULT 0,
  linked_outline_id TEXT,
  linked_chapter_id TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  FOREIGN KEY (work_id) REFERENCES works(id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS idx_inspirations_work ON inspirations(work_id, updated_at);
CREATE INDEX IF NOT EXISTS idx_inspirations_updated ON inspirations(updated_at);

-- 旧版「大纲」类作品资料迁移为自由大纲节点，保留原文，不再重复出现在资料列表。
INSERT INTO outline_nodes
  (id, work_id, type, parent_id, title, summary, notes, beats, status, chapter_id, character_ids, lore_ids, sort_order, source, created_at, updated_at)
SELECT
  id, work_id, 'note', NULL, title, substr(content, 1, 160), content, '[]', 'note', NULL, '[]', '[]', 0, 'legacy', created_at, updated_at
FROM work_assets
WHERE kind = 'outline';

DELETE FROM work_assets WHERE kind = 'outline';