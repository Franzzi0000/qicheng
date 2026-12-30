-- 局域网同步：硬删除墓碑与上次同步基线。
-- 软删除表（works / chapters / work_assets / inspirations）继续用 deleted_at 表达删除；
-- 硬删除表（volumes / outline_nodes / foreshadowings）和回收入站彻底删除会写入墓碑。

CREATE TABLE IF NOT EXISTS sync_tombstones (
  entity_type TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  work_id TEXT NOT NULL DEFAULT '',
  deleted_at INTEGER NOT NULL,
  PRIMARY KEY (entity_type, entity_id)
);

CREATE INDEX IF NOT EXISTS idx_sync_tombstones_work ON sync_tombstones(work_id);

CREATE TABLE IF NOT EXISTS sync_baselines (
  entity_type TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  work_id TEXT NOT NULL DEFAULT '',
  base_hash TEXT NOT NULL,
  synced_at INTEGER NOT NULL,
  PRIMARY KEY (entity_type, entity_id)
);

CREATE INDEX IF NOT EXISTS idx_sync_baselines_work ON sync_baselines(work_id);