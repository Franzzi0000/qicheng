-- 允许把重要历史快照固定在列表顶部，并避免被 20 份上限自动清理
ALTER TABLE chapter_snapshots ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0;