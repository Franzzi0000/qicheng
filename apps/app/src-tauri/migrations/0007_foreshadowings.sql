CREATE TABLE IF NOT EXISTS foreshadowings (
  id TEXT PRIMARY KEY NOT NULL,
  work_id TEXT NOT NULL,
  title TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'planned',
  plant_chapter_id TEXT,
  planned_resolve_chapter_id TEXT,
  resolve_chapter_id TEXT,
  resolve_note TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  FOREIGN KEY (work_id) REFERENCES works(id) ON DELETE CASCADE,
  FOREIGN KEY (plant_chapter_id) REFERENCES chapters(id) ON DELETE SET NULL,
  FOREIGN KEY (planned_resolve_chapter_id) REFERENCES chapters(id) ON DELETE SET NULL,
  FOREIGN KEY (resolve_chapter_id) REFERENCES chapters(id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS idx_foreshadowings_work_status
  ON foreshadowings(work_id, status);
CREATE INDEX IF NOT EXISTS idx_foreshadowings_work_plant
  ON foreshadowings(work_id, plant_chapter_id);
CREATE INDEX IF NOT EXISTS idx_foreshadowings_work_planned
  ON foreshadowings(work_id, planned_resolve_chapter_id);
CREATE INDEX IF NOT EXISTS idx_foreshadowings_work_resolve
  ON foreshadowings(work_id, resolve_chapter_id);