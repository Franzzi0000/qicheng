import Database from "@tauri-apps/plugin-sql";
import type { ModelSettings } from "./modelConfig";
import type { PromptItem } from "./promptLibrary";
import type { StylePrefsSnapshot } from "./stylePreferences";

export type Work = {
  id: string;
  title: string;
  intro: string;
  genres: string[];
  /** 自定义封面（压缩后的 Data URL）；为空时使用自动生成的渐变封面 */
  coverImage: string;
  chapters: number;
  words: number;
  createdAt: number;
  updatedAt: number;
  lastChapterId: string | null;
};

export type Volume = {
  id: string;
  workId: string;
  title: string;
  sortOrder: number;
  createdAt: number;
  updatedAt: number;
};

export type Chapter = {
  id: string;
  workId: string;
  volumeId: string;
  title: string;
  content: string;
  plainText: string;
  wordCount: number;
  sortOrder: number;
  createdAt: number;
  updatedAt: number;
};

export type WorkspaceData = {
  work: Work;
  volumes: Volume[];
  chapters: Chapter[];
};


export type AssetKind = "character" | "lore" | "outline" | "style";

export type WorkAsset = {
  id: string;
  workId: string;
  kind: AssetKind;
  title: string;
  aliases: string[];
  content: string;
  /** 作者视角的一句话摘要，同时用于列表预览 */
  summary: string;
  /** 人物定位 / 世界观分类等 */
  category: string;
  /** 结构化字段（人物档案、世界观条目） */
  meta: Record<string, string>;
  /** manual | ai | ai-naming | legacy */
  source: string;
  createdAt: number;
  updatedAt: number;
};

export type SaveWorkAssetInput = {
  id?: string;
  workId: string;
  kind: AssetKind;
  title: string;
  aliases: string[];
  content: string;
  summary?: string;
  category?: string;
  meta?: Record<string, string>;
  source?: string;
};

type WorkAssetRow = {
  id: string;
  workId: string;
  kind: string;
  title: string;
  aliases: string;
  content: string;
  summary: string | null;
  category: string | null;
  meta: string | null;
  source: string | null;
  createdAt: number;
  updatedAt: number;
};

const ASSET_KINDS: AssetKind[] = ["character", "lore", "outline", "style"];

function parseAssetKind(raw: unknown): AssetKind {
  return typeof raw === "string" && (ASSET_KINDS as string[]).includes(raw)
    ? (raw as AssetKind)
    : "character";
}

function parseAliases(raw: unknown): string[] {
  if (Array.isArray(raw)) {
    return raw.filter((a): a is string => typeof a === "string" && a.trim().length > 0);
  }
  if (typeof raw === "string" && raw.trim()) {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        return Array.from(
          new Set(parsed.filter((a): a is string => typeof a === "string" && a.trim().length > 0)),
        );
      }
    } catch {
      return raw
        .split(/[，,、\n]/)
        .map((a) => a.trim())
        .filter(Boolean);
    }
  }
  return [];
}

function parseMeta(raw: unknown): Record<string, string> {
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
      if (typeof v === "string") out[k] = v;
    }
    return out;
  }
  if (typeof raw === "string" && raw.trim()) {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        const out: Record<string, string> = {};
        for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
          if (typeof v === "string") out[k] = v;
        }
        return out;
      }
    } catch {
      return {};
    }
  }
  return {};
}

function rowToAsset(row: WorkAssetRow): WorkAsset {
  return {
    id: row.id,
    workId: row.workId,
    kind: parseAssetKind(row.kind),
    title: row.title ?? "",
    aliases: parseAliases(row.aliases),
    content: row.content ?? "",
    summary: row.summary ?? "",
    category: row.category ?? "",
    meta: parseMeta(row.meta),
    source: row.source ?? "manual",
    createdAt: Number(row.createdAt) || Date.now(),
    updatedAt: Number(row.updatedAt) || Date.now(),
  };
}

export async function listWorkAssets(workId: string): Promise<WorkAsset[]> {
  const db = await getDb();
  const rows = await db.select<WorkAssetRow[]>(
    `SELECT id, work_id AS workId, kind, title, aliases, content, summary, category, meta, source,
            created_at AS createdAt, updated_at AS updatedAt
       FROM work_assets
      WHERE work_id = $1 AND deleted_at IS NULL
      ORDER BY kind ASC, updated_at DESC`,
    [workId],
  );
  return rows.map(rowToAsset);
}

export async function saveWorkAsset(input: SaveWorkAssetInput): Promise<WorkAsset> {
  const db = await getDb();
  const now = Date.now();
  const title = input.title.trim();
  if (!title) throw new Error("请填写资料标题。");
  const aliases = Array.from(new Set(input.aliases.map((a) => a.trim()).filter(Boolean)));
  const kind = parseAssetKind(input.kind);
  const summary = (input.summary ?? "").trim();
  const category = (input.category ?? "").trim();
  const meta = parseMeta(input.meta ?? {});
  const source = (input.source ?? "manual").trim() || "manual";
  if (input.id) {
    const prev = await db.select<{ createdAt: number }[]>(
      "SELECT created_at AS createdAt FROM work_assets WHERE id = $1 AND work_id = $2",
      [input.id, input.workId],
    );
    await db.execute(
      `UPDATE work_assets
          SET kind = $1, title = $2, aliases = $3, content = $4,
              summary = $5, category = $6, meta = $7, source = $8, updated_at = $9
        WHERE id = $10 AND work_id = $11`,
      [
        kind, title, JSON.stringify(aliases), input.content,
        summary, category, JSON.stringify(meta), source, now, input.id, input.workId,
      ],
    );
    return {
      id: input.id,
      workId: input.workId,
      kind,
      title,
      aliases,
      content: input.content,
      summary,
      category,
      meta,
      source,
      createdAt: Number(prev[0]?.createdAt) || now,
      updatedAt: now,
    };
  }
  const id = uid();
  await db.execute(
    `INSERT INTO work_assets
      (id, work_id, kind, title, aliases, content, summary, category, meta, source, created_at, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
    [
      id, input.workId, kind, title, JSON.stringify(aliases), input.content,
      summary, category, JSON.stringify(meta), source, now, now,
    ],
  );
  return {
    id, workId: input.workId, kind, title, aliases, content: input.content,
    summary, category, meta, source, createdAt: now, updatedAt: now,
  };
}

export async function deleteWorkAsset(id: string): Promise<void> {
  const db = await getDb();
  await db.execute("UPDATE work_assets SET deleted_at = $1, updated_at = $1 WHERE id = $2 AND deleted_at IS NULL", [
    Date.now(),
    id,
  ]);
}

/** 彻底删除一条人物/世界观/文风资料（回收站彻底删除时调用），并清理大纲关联。 */
export async function purgeWorkAsset(id: string): Promise<void> {
  const db = await getDb();
  const owners = await db.select<{ workId: string }[]>(
    "SELECT work_id AS workId FROM work_assets WHERE id = $1",
    [id],
  );
  const workId = owners[0]?.workId;
  if (workId) await recordSyncTombstone(db, "asset", id, workId, Date.now());
  await db.execute("DELETE FROM work_assets WHERE id = $1", [id]);
  if (!workId) return;
  // 清理章节大纲里对已删除人物/设定的关联，避免留下悬空 ID。
  const nodes = await db.select<{ id: string; characterIds: string; loreIds: string }[]>(
    "SELECT id, character_ids AS characterIds, lore_ids AS loreIds FROM outline_nodes WHERE work_id = $1",
    [workId],
  );
  const now = Date.now();
  for (const row of nodes) {
    const chars = parseStringArray(row.characterIds);
    const lore = parseStringArray(row.loreIds);
    const nextChars = chars.filter((x) => x !== id);
    const nextLore = lore.filter((x) => x !== id);
    if (nextChars.length === chars.length && nextLore.length === lore.length) continue;
    await db.execute(
      "UPDATE outline_nodes SET character_ids = $1, lore_ids = $2, updated_at = $3 WHERE id = $4",
      [JSON.stringify(nextChars), JSON.stringify(nextLore), now, row.id],
    );
  }
}

export type ForeshadowingStatus = "planned" | "planted" | "resolved" | "abandoned";

export const FORESHADOWING_STATUS_LABEL: Record<ForeshadowingStatus, string> = {
  planned: "计划中",
  planted: "待回收",
  resolved: "已回收",
  abandoned: "已放弃",
};

export type Foreshadowing = {
  id: string;
  workId: string;
  title: string;
  detail: string;
  status: ForeshadowingStatus;
  plantChapterId: string | null;
  plannedResolveChapterId: string | null;
  resolveChapterId: string | null;
  resolveNote: string;
  createdAt: number;
  updatedAt: number;
};

export type SaveForeshadowingInput = {
  id?: string;
  workId: string;
  title: string;
  detail?: string;
  status: ForeshadowingStatus;
  plantChapterId?: string | null;
  plannedResolveChapterId?: string | null;
  resolveChapterId?: string | null;
  resolveNote?: string;
};

type ForeshadowingRow = {
  id: string;
  workId: string;
  title: string;
  detail: string | null;
  status: string;
  plantChapterId: string | null;
  plannedResolveChapterId: string | null;
  resolveChapterId: string | null;
  resolveNote: string | null;
  createdAt: number;
  updatedAt: number;
};

const FORESHADOWING_COLUMNS = `id, work_id AS workId, title, detail, status,
  plant_chapter_id AS plantChapterId, planned_resolve_chapter_id AS plannedResolveChapterId,
  resolve_chapter_id AS resolveChapterId, resolve_note AS resolveNote,
  created_at AS createdAt, updated_at AS updatedAt`;

function parseForeshadowingStatus(raw: unknown): ForeshadowingStatus {
  return raw === "planted" || raw === "resolved" || raw === "abandoned" ? raw : "planned";
}

function cleanChapterRef(raw: string | null | undefined): string | null {
  return typeof raw === "string" && raw.trim() ? raw.trim() : null;
}

function rowToForeshadowing(row: ForeshadowingRow): Foreshadowing {
  return {
    id: row.id,
    workId: row.workId,
    title: row.title ?? "",
    detail: row.detail ?? "",
    status: parseForeshadowingStatus(row.status),
    plantChapterId: row.plantChapterId ?? null,
    plannedResolveChapterId: row.plannedResolveChapterId ?? null,
    resolveChapterId: row.resolveChapterId ?? null,
    resolveNote: row.resolveNote ?? "",
    createdAt: Number(row.createdAt) || Date.now(),
    updatedAt: Number(row.updatedAt) || Date.now(),
  };
}

export async function listForeshadowings(workId: string): Promise<Foreshadowing[]> {
  const db = await getDb();
  const rows = await db.select<ForeshadowingRow[]>(
    `SELECT ${FORESHADOWING_COLUMNS}
       FROM foreshadowings
      WHERE work_id = $1
      ORDER BY updated_at DESC, created_at DESC`,
    [workId],
  );
  return rows.map(rowToForeshadowing);
}

export async function saveForeshadowing(input: SaveForeshadowingInput): Promise<Foreshadowing> {
  const db = await getDb();
  const now = Date.now();
  const title = input.title.trim();
  if (!title) throw new Error("请填写伏笔名称。");
  const status = parseForeshadowingStatus(input.status);
  const detail = (input.detail ?? "").trim();
  const plantChapterId = cleanChapterRef(input.plantChapterId);
  const plannedResolveChapterId = cleanChapterRef(input.plannedResolveChapterId);
  const resolveChapterId = status === "resolved" ? cleanChapterRef(input.resolveChapterId) : null;
  const resolveNote = status === "resolved" ? (input.resolveNote ?? "").trim() : "";

  if (input.id) {
    const prev = await db.select<{ createdAt: number }[]>(
      "SELECT created_at AS createdAt FROM foreshadowings WHERE id = $1 AND work_id = $2",
      [input.id, input.workId],
    );
    if (!prev.length) throw new Error("伏笔不存在或已被删除。");
    await db.execute(
      `UPDATE foreshadowings
          SET title = $1, detail = $2, status = $3, plant_chapter_id = $4,
              planned_resolve_chapter_id = $5, resolve_chapter_id = $6,
              resolve_note = $7, updated_at = $8
        WHERE id = $9 AND work_id = $10`,
      [
        title, detail, status, plantChapterId, plannedResolveChapterId,
        resolveChapterId, resolveNote, now, input.id, input.workId,
      ],
    );
    return {
      id: input.id,
      workId: input.workId,
      title,
      detail,
      status,
      plantChapterId,
      plannedResolveChapterId,
      resolveChapterId,
      resolveNote,
      createdAt: Number(prev[0]?.createdAt) || now,
      updatedAt: now,
    };
  }

  const id = uid();
  await db.execute(
    `INSERT INTO foreshadowings
      (id, work_id, title, detail, status, plant_chapter_id,
       planned_resolve_chapter_id, resolve_chapter_id, resolve_note, created_at, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
    [
      id, input.workId, title, detail, status, plantChapterId,
      plannedResolveChapterId, resolveChapterId, resolveNote, now, now,
    ],
  );
  return {
    id,
    workId: input.workId,
    title,
    detail,
    status,
    plantChapterId,
    plannedResolveChapterId,
    resolveChapterId,
    resolveNote,
    createdAt: now,
    updatedAt: now,
  };
}

export async function deleteForeshadowing(id: string): Promise<void> {
  const db = await getDb();
  const rows = await db.select<{ workId: string }[]>(
    "SELECT work_id AS workId FROM foreshadowings WHERE id = $1",
    [id],
  );
  if (rows[0]?.workId) await recordSyncTombstone(db, "foreshadowing", id, rows[0].workId, Date.now());
  await db.execute("DELETE FROM foreshadowings WHERE id = $1", [id]);
}

export type OutlineNodeType = "premise" | "volume" | "chapter" | "note";
export type OutlineNodeStatus = "planned" | "writing" | "done" | "note";

export type OutlineNode = {
  id: string;
  workId: string;
  type: OutlineNodeType;
  parentId: string | null;
  title: string;
  summary: string;
  notes: string;
  beats: string[];
  status: OutlineNodeStatus;
  chapterId: string | null;
  characterIds: string[];
  loreIds: string[];
  sortOrder: number;
  source: string;
  createdAt: number;
  updatedAt: number;
};

export type SaveOutlineNodeInput = {
  id?: string;
  workId: string;
  type: OutlineNodeType;
  parentId?: string | null;
  title: string;
  summary?: string;
  notes?: string;
  beats?: string[];
  status?: OutlineNodeStatus;
  chapterId?: string | null;
  characterIds?: string[];
  loreIds?: string[];
  sortOrder?: number;
  source?: string;
};

type OutlineNodeRow = {
  id: string;
  workId: string;
  type: string;
  parentId: string | null;
  title: string;
  summary: string | null;
  notes: string | null;
  beats: string | null;
  status: string | null;
  chapterId: string | null;
  characterIds: string | null;
  loreIds: string | null;
  sortOrder: number;
  source: string | null;
  createdAt: number;
  updatedAt: number;
};

function parseStringArray(raw: unknown): string[] {
  if (Array.isArray(raw)) {
    return Array.from(new Set(raw.filter((x): x is string => typeof x === "string" && x.trim().length > 0).map((x) => x.trim())));
  }
  if (typeof raw === "string" && raw.trim()) {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) return parseStringArray(parsed);
    } catch {
      return [];
    }
  }
  return [];
}

function parseOutlineType(raw: unknown): OutlineNodeType {
  return raw === "premise" || raw === "volume" || raw === "chapter" || raw === "note" ? raw : "chapter";
}

function parseOutlineStatus(raw: unknown): OutlineNodeStatus {
  return raw === "planned" || raw === "writing" || raw === "done" || raw === "note" ? raw : "planned";
}

function rowToOutline(row: OutlineNodeRow): OutlineNode {
  return {
    id: row.id,
    workId: row.workId,
    type: parseOutlineType(row.type),
    parentId: row.parentId ?? null,
    title: row.title ?? "",
    summary: row.summary ?? "",
    notes: row.notes ?? "",
    beats: parseStringArray(row.beats),
    status: parseOutlineStatus(row.status),
    chapterId: row.chapterId ?? null,
    characterIds: parseStringArray(row.characterIds),
    loreIds: parseStringArray(row.loreIds),
    sortOrder: Number(row.sortOrder) || 0,
    source: row.source ?? "manual",
    createdAt: Number(row.createdAt) || Date.now(),
    updatedAt: Number(row.updatedAt) || Date.now(),
  };
}

export async function listOutlineNodes(workId: string): Promise<OutlineNode[]> {
  const db = await getDb();
  const rows = await db.select<OutlineNodeRow[]>(
    `SELECT id, work_id AS workId, type, parent_id AS parentId, title, summary, notes, beats,
            status, chapter_id AS chapterId, character_ids AS characterIds, lore_ids AS loreIds,
            sort_order AS sortOrder, source, created_at AS createdAt, updated_at AS updatedAt
       FROM outline_nodes
      WHERE work_id = $1
      ORDER BY sort_order ASC, created_at ASC`,
    [workId],
  );
  return rows.map(rowToOutline);
}

export async function saveOutlineNode(input: SaveOutlineNodeInput): Promise<OutlineNode> {
  const db = await getDb();
  const now = Date.now();
  const title = input.title.trim();
  if (!title) throw new Error("请填写大纲标题。");
  const type = parseOutlineType(input.type);
  const status = parseOutlineStatus(input.status ?? (type === "note" ? "note" : "planned"));
  const beats = parseStringArray(input.beats ?? []);
  const characterIds = parseStringArray(input.characterIds ?? []);
  const loreIds = parseStringArray(input.loreIds ?? []);
  const summary = (input.summary ?? "").trim();
  const notes = input.notes ?? "";
  const parentId = input.parentId ?? null;
  const chapterId = input.chapterId ?? null;
  const sortOrder = Number.isFinite(input.sortOrder) ? Number(input.sortOrder) : 0;
  const source = (input.source ?? "manual").trim() || "manual";
  if (input.id) {
    const prev = await db.select<{ createdAt: number; sortOrder: number }[]>(
      "SELECT created_at AS createdAt, sort_order AS sortOrder FROM outline_nodes WHERE id = $1 AND work_id = $2",
      [input.id, input.workId],
    );
    const keepOrder = input.sortOrder === undefined ? Number(prev[0]?.sortOrder) || 0 : sortOrder;
    await db.execute(
      `UPDATE outline_nodes
          SET type = $1, parent_id = $2, title = $3, summary = $4, notes = $5, beats = $6,
              status = $7, chapter_id = $8, character_ids = $9, lore_ids = $10,
              sort_order = $11, source = $12, updated_at = $13
        WHERE id = $14 AND work_id = $15`,
      [
        type, parentId, title, summary, notes, JSON.stringify(beats), status, chapterId,
        JSON.stringify(characterIds), JSON.stringify(loreIds), keepOrder, source, now, input.id, input.workId,
      ],
    );
    return {
      id: input.id, workId: input.workId, type, parentId, title, summary, notes, beats, status,
      chapterId, characterIds, loreIds, sortOrder: keepOrder, source,
      createdAt: Number(prev[0]?.createdAt) || now, updatedAt: now,
    };
  }
  const id = uid();
  await db.execute(
    `INSERT INTO outline_nodes
      (id, work_id, type, parent_id, title, summary, notes, beats, status, chapter_id,
       character_ids, lore_ids, sort_order, source, created_at, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)`,
    [
      id, input.workId, type, parentId, title, summary, notes, JSON.stringify(beats), status, chapterId,
      JSON.stringify(characterIds), JSON.stringify(loreIds), sortOrder, source, now, now,
    ],
  );
  return {
    id, workId: input.workId, type, parentId, title, summary, notes, beats, status,
    chapterId, characterIds, loreIds, sortOrder, source, createdAt: now, updatedAt: now,
  };
}

export async function deleteOutlineNode(id: string): Promise<void> {
  const db = await getDb();
  const rows = await db.select<{ workId: string }[]>(
    "SELECT work_id AS workId FROM outline_nodes WHERE id = $1",
    [id],
  );
  if (rows[0]?.workId) await recordSyncTombstone(db, "outline", id, rows[0].workId, Date.now());
  await db.execute("DELETE FROM outline_nodes WHERE id = $1", [id]);
}

export type InspirationStatus = "inbox" | "used" | "archived";

export type InspirationRecord = {
  id: string;
  /** null 表示全局灵感（不关联任何作品） */
  workId: string | null;
  /** 来源作品名（移回全局或从其他作品复制时保留） */
  originLabel: string;
  title: string;
  content: string;
  tags: string[];
  status: InspirationStatus;
  pinned: boolean;
  linkedOutlineId: string | null;
  linkedChapterId: string | null;
  createdAt: number;
  updatedAt: number;
};

export type SaveInspirationInput = {
  id?: string;
  workId?: string | null;
  originLabel?: string;
  title?: string;
  content: string;
  tags?: string[];
  status?: InspirationStatus;
  pinned?: boolean;
  linkedOutlineId?: string | null;
  linkedChapterId?: string | null;
};

type InspirationRow = {
  id: string;
  workId: string | null;
  originLabel: string | null;
  title: string | null;
  content: string | null;
  tags: string | null;
  status: string | null;
  pinned: number | null;
  linkedOutlineId: string | null;
  linkedChapterId: string | null;
  createdAt: number;
  updatedAt: number;
};

function parseInspirationStatus(raw: unknown): InspirationStatus {
  return raw === "used" || raw === "archived" ? raw : "inbox";
}

function rowToInspiration(row: InspirationRow): InspirationRecord {
  return {
    id: row.id,
    workId: row.workId ?? null,
    originLabel: row.originLabel ?? "",
    title: row.title ?? "",
    content: row.content ?? "",
    tags: parseStringArray(row.tags),
    status: parseInspirationStatus(row.status),
    pinned: Boolean(Number(row.pinned)),
    linkedOutlineId: row.linkedOutlineId ?? null,
    linkedChapterId: row.linkedChapterId ?? null,
    createdAt: Number(row.createdAt) || Date.now(),
    updatedAt: Number(row.updatedAt) || Date.now(),
  };
}

const INSPIRATION_COLUMNS = `id, work_id AS workId, origin_label AS originLabel, title, content, tags,
  status, pinned, linked_outline_id AS linkedOutlineId, linked_chapter_id AS linkedChapterId,
  created_at AS createdAt, updated_at AS updatedAt`;

export async function listWorkInspirations(workId: string): Promise<InspirationRecord[]> {
  const db = await getDb();
  const rows = await db.select<InspirationRow[]>(
    `SELECT ${INSPIRATION_COLUMNS}
       FROM inspirations
      WHERE work_id = $1 AND deleted_at IS NULL
      ORDER BY pinned DESC, updated_at DESC`,
    [workId],
  );
  return rows.map(rowToInspiration);
}

export async function listGlobalInspirations(): Promise<InspirationRecord[]> {
  const db = await getDb();
  const rows = await db.select<InspirationRow[]>(
    `SELECT ${INSPIRATION_COLUMNS}
       FROM inspirations
      WHERE work_id IS NULL AND deleted_at IS NULL
      ORDER BY pinned DESC, updated_at DESC`,
  );
  return rows.map(rowToInspiration);
}

export async function saveInspiration(input: SaveInspirationInput): Promise<InspirationRecord> {
  const db = await getDb();
  const now = Date.now();
  const content = input.content.trim();
  if (!content) throw new Error("请先写下灵感内容。");
  const title = (input.title ?? "").trim();
  const tags = parseStringArray(input.tags ?? []);
  const status = parseInspirationStatus(input.status ?? "inbox");
  const pinned = input.pinned ? 1 : 0;
  const workId = input.workId ?? null;
  const originLabel = (input.originLabel ?? "").trim();
  const linkedOutlineId = workId ? input.linkedOutlineId ?? null : null;
  const linkedChapterId = workId ? input.linkedChapterId ?? null : null;
  if (input.id) {
    const prev = await db.select<{ createdAt: number; originLabel: string; workId: string | null }[]>(
      "SELECT created_at AS createdAt, origin_label AS originLabel, work_id AS workId FROM inspirations WHERE id = $1",
      [input.id],
    );
    await db.execute(
      `UPDATE inspirations
          SET work_id = $1, origin_label = $2, title = $3, content = $4, tags = $5,
              status = $6, pinned = $7, linked_outline_id = $8, linked_chapter_id = $9, updated_at = $10
        WHERE id = $11`,
      [
        workId, originLabel || prev[0]?.originLabel || "", title, content, JSON.stringify(tags),
        status, pinned, linkedOutlineId, linkedChapterId, now, input.id,
      ],
    );
    return {
      id: input.id, workId, originLabel: originLabel || prev[0]?.originLabel || "", title, content, tags,
      status, pinned: Boolean(pinned), linkedOutlineId, linkedChapterId,
      createdAt: Number(prev[0]?.createdAt) || now, updatedAt: now,
    };
  }
  const id = uid();
  await db.execute(
    `INSERT INTO inspirations
      (id, work_id, origin_label, title, content, tags, status, pinned,
       linked_outline_id, linked_chapter_id, created_at, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
    [
      id, workId, originLabel, title, content, JSON.stringify(tags), status, pinned,
      linkedOutlineId, linkedChapterId, now, now,
    ],
  );
  return {
    id, workId, originLabel, title, content, tags, status, pinned: Boolean(pinned),
    linkedOutlineId, linkedChapterId, createdAt: now, updatedAt: now,
  };
}

export async function deleteInspiration(id: string): Promise<void> {
  const db = await getDb();
  await db.execute("UPDATE inspirations SET deleted_at = $1, updated_at = $1 WHERE id = $2 AND deleted_at IS NULL", [
    Date.now(),
    id,
  ]);
}

export async function moveInspiration(
  id: string,
  targetWorkId: string | null,
  originLabel = "",
): Promise<void> {
  const db = await getDb();
  await db.execute(
    `UPDATE inspirations
        SET work_id = $1, origin_label = $2, linked_outline_id = NULL, linked_chapter_id = NULL, updated_at = $3
      WHERE id = $4`,
    [targetWorkId, targetWorkId ? "" : originLabel.trim(), Date.now(), id],
  );
}

export type CreateWorkInput = {
  title: string;
  intro: string;
  genres: string[];
};

export type SaveChapterInput = {
  id: string;
  workId: string;
  title: string;
  content: string;
  plainText: string;
  wordCount: number;
  updatedAt: number;
};

const DB_URL = "sqlite:novel-workbench.db";
const LEGACY_STORAGE_KEY = "novel-workbench.works.v1";
const META_LEGACY_IMPORTED = "legacy_imported_v1";

let dbPromise: Promise<Database> | null = null;

function uid(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
    return crypto.randomUUID();
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export function countWords(text: string): number {
  return text.replace(/\s+/g, "").length;
}

function parseGenres(raw: unknown): string[] {
  if (Array.isArray(raw)) {
    return raw.filter((g): g is string => typeof g === "string" && g.trim().length > 0);
  }
  if (typeof raw === "string" && raw.trim()) {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        const list = parsed.filter(
          (g): g is string => typeof g === "string" && g.trim().length > 0,
        );
        if (list.length) return Array.from(new Set(list));
      }
    } catch {
      return [raw.trim()];
    }
  }
  return ["未分类"];
}

async function getDb(): Promise<Database> {
  if (!dbPromise) {
    dbPromise = Database.load(DB_URL).catch((err) => {
      dbPromise = null;
      throw err;
    });
  }
  return dbPromise;
}

async function setMeta(key: string, value: string): Promise<void> {
  const db = await getDb();
  await db.execute(
    "INSERT INTO app_meta (key, value) VALUES ($1, $2) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    [key, value],
  );
}

async function getMeta(key: string): Promise<string | null> {
  const db = await getDb();
  const rows = await db.select<{ value: string }[]>(
    "SELECT value FROM app_meta WHERE key = $1",
    [key],
  );
  return rows[0]?.value ?? null;
}

/** 供局域网同步引擎复用的底层数据库连接（同一插件连接池，不另开连接）。 */
export async function getSyncDatabase(): Promise<Database> {
  return getDb();
}

export function newLocalId(): string {
  return uid();
}

export async function readAppMeta(key: string): Promise<string | null> {
  return getMeta(key);
}

export async function writeAppMeta(key: string, value: string): Promise<void> {
  await setMeta(key, value);
}

/** 记录硬删除墓碑，供局域网同步把删除操作传播到其他设备。 */
async function recordSyncTombstone(
  db: Database,
  entityType: string,
  entityId: string,
  workId: string | null | undefined,
  deletedAt: number,
): Promise<void> {
  await db.execute(
    `INSERT INTO sync_tombstones (entity_type, entity_id, work_id, deleted_at)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT(entity_type, entity_id) DO UPDATE SET
       work_id = excluded.work_id,
       deleted_at = excluded.deleted_at`,
    [entityType, entityId, workId ?? "", deletedAt],
  );
}

type LegacyWork = {
  id?: string;
  title?: string;
  intro?: string;
  genres?: unknown;
  genre?: unknown;
  updatedAt?: number;
  createdAt?: number;
};

/** 首次升级到 SQLite 版本时，把 M0 存在 localStorage 里的作品迁移进来。 */
async function importLegacyWorks(db: Database): Promise<void> {
  if (await getMeta(META_LEGACY_IMPORTED)) return;
  let legacy: LegacyWork[] = [];
  try {
    const raw = localStorage.getItem(LEGACY_STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : null;
    if (Array.isArray(parsed)) legacy = parsed as LegacyWork[];
  } catch {
    legacy = [];
  }

  if (legacy.length > 0) {
    const existing = await db.select<{ count: number }[]>(
      "SELECT COUNT(*) AS count FROM works",
    );
    if ((existing[0]?.count ?? 0) === 0) {
      for (const item of legacy) {
        if (!item || typeof item.title !== "string" || !item.title.trim()) continue;
        const now = typeof item.updatedAt === "number" ? item.updatedAt : Date.now();
        const createdAt = typeof item.createdAt === "number" ? item.createdAt : now;
        const genres = parseGenres(item.genres ?? item.genre);
        const workId = typeof item.id === "string" && item.id ? item.id : uid();
        const volumeId = uid();
        const chapterId = uid();
        await db.execute(
          "INSERT OR IGNORE INTO works (id, title, intro, genres, last_chapter_id, created_at, updated_at) VALUES ($1, $2, $3, $4, $5, $6, $7)",
          [
            workId,
            item.title.trim(),
            typeof item.intro === "string" ? item.intro : "",
            JSON.stringify(genres),
            chapterId,
            createdAt,
            now,
          ],
        );
        await db.execute(
          "INSERT INTO volumes (id, work_id, title, sort_order, created_at, updated_at) VALUES ($1, $2, $3, $4, $5, $6)",
          [volumeId, workId, "第一卷", 0, now, now],
        );
        await db.execute(
          "INSERT INTO chapters (id, work_id, volume_id, title, content, plain_text, word_count, sort_order, created_at, updated_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)",
          [chapterId, workId, volumeId, "第一章", "", "", 0, 0, now, now],
        );
      }
    }
  }
  await setMeta(META_LEGACY_IMPORTED, "1");
}

export async function initDatabase(): Promise<void> {
  const db = await getDb();
  await importLegacyWorks(db);
  await purgeExpiredTrash();
}

type WorkRow = {
  id: string;
  title: string;
  intro: string | null;
  genres: string;
  coverImage?: string | null;
  lastChapterId: string | null;
  createdAt: number;
  updatedAt: number;
  chapters: number;
  words: number;
};

function rowToWork(row: WorkRow): Work {
  return {
    id: row.id,
    title: row.title,
    intro: row.intro ?? "",
    genres: parseGenres(row.genres),
    coverImage: row.coverImage ?? "",
    chapters: Number(row.chapters) || 0,
    words: Number(row.words) || 0,
    createdAt: Number(row.createdAt) || Date.now(),
    updatedAt: Number(row.updatedAt) || Date.now(),
    lastChapterId: row.lastChapterId ?? null,
  };
}

export async function listWorks(): Promise<Work[]> {
  const db = await getDb();
  const rows = await db.select<WorkRow[]>(
    `SELECT w.id, w.title, w.intro, w.genres, w.cover_image AS coverImage,
            w.last_chapter_id AS lastChapterId,
            w.created_at AS createdAt, w.updated_at AS updatedAt,
            COUNT(c.id) AS chapters, COALESCE(SUM(c.word_count), 0) AS words
       FROM works w
       LEFT JOIN chapters c ON c.work_id = w.id AND c.deleted_at IS NULL
      WHERE w.deleted_at IS NULL
      GROUP BY w.id
      ORDER BY w.updated_at DESC`,
  );
  return rows.map(rowToWork);
}

export async function createWork(input: CreateWorkInput): Promise<Work> {
  const db = await getDb();
  const now = Date.now();
  const workId = uid();
  const volumeId = uid();
  const chapterId = uid();
  const genres = input.genres.length ? input.genres : ["未分类"];
  try {
    await db.execute(
      "INSERT INTO works (id, title, intro, genres, last_chapter_id, created_at, updated_at) VALUES ($1, $2, $3, $4, $5, $6, $7)",
      [workId, input.title, input.intro, JSON.stringify(genres), chapterId, now, now],
    );
    await db.execute(
      "INSERT INTO volumes (id, work_id, title, sort_order, created_at, updated_at) VALUES ($1, $2, $3, $4, $5, $6)",
      [volumeId, workId, "第一卷", 0, now, now],
    );
    await db.execute(
      "INSERT INTO chapters (id, work_id, volume_id, title, content, plain_text, word_count, sort_order, created_at, updated_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)",
      [chapterId, workId, volumeId, "第一章", "", "", 0, 0, now, now],
    );
  } catch (err) {
    // 清理可能写了一半的数据
    await db.execute("DELETE FROM chapters WHERE work_id = $1", [workId]).catch(() => {});
    await db.execute("DELETE FROM volumes WHERE work_id = $1", [workId]).catch(() => {});
    await db.execute("DELETE FROM works WHERE id = $1", [workId]).catch(() => {});
    throw err;
  }
  return {
    id: workId,
    title: input.title,
    intro: input.intro,
    genres,
    coverImage: "",
    chapters: 1,
    words: 0,
    createdAt: now,
    updatedAt: now,
    lastChapterId: chapterId,
  };
}

export async function renameWork(workId: string, title: string): Promise<void> {
  const db = await getDb();
  const next = title.trim();
  if (!next) throw new Error("作品名不能为空");
  const now = Date.now();
  await db.execute(
    "UPDATE works SET title = $1, updated_at = $2 WHERE id = $3 AND deleted_at IS NULL",
    [next, now, workId],
  );
}

export async function updateWorkCover(workId: string, coverImage: string): Promise<void> {
  const db = await getDb();
  const next = coverImage.startsWith("data:image/") ? coverImage : "";
  const now = Date.now();
  await db.execute(
    "UPDATE works SET cover_image = $1, updated_at = $2 WHERE id = $3 AND deleted_at IS NULL",
    [next, now, workId],
  );
}

export async function deleteWork(workId: string): Promise<void> {
  const db = await getDb();
  const now = Date.now();
  // 作品灵感不随作品进回收站：回到全局灵感库，并记住来源作品名。
  const workRows = await db.select<{ title: string }[]>("SELECT title FROM works WHERE id = $1", [workId]);
  const label = workRows[0]?.title ? `来自《${workRows[0].title}》` : "来自已删除的作品";
  await db.execute(
    `UPDATE inspirations
        SET work_id = NULL,
            linked_outline_id = NULL,
            linked_chapter_id = NULL,
            origin_label = CASE WHEN origin_label = '' THEN $1 ELSE origin_label END,
            updated_at = $2
      WHERE work_id = $3`,
    [label, now, workId],
  );
  await db.execute("UPDATE works SET deleted_at = $1, updated_at = $1 WHERE id = $2 AND deleted_at IS NULL", [
    now,
    workId,
  ]);
}

/** 彻底删除作品及其全部附属数据（回收站彻底删除 / 过期清理时调用）。 */
async function purgeWorkPermanently(workId: string): Promise<void> {
  const db = await getDb();
  const now = Date.now();
  // 先为所有将被物理删除的子记录留下硬删除墓碑，供局域网同步传播删除。
  for (const [entityType, table] of [
    ["volume", "volumes"],
    ["chapter", "chapters"],
    ["asset", "work_assets"],
    ["outline", "outline_nodes"],
    ["foreshadowing", "foreshadowings"],
  ] as const) {
    await db.execute(
      `INSERT INTO sync_tombstones (entity_type, entity_id, work_id, deleted_at)
       SELECT $1, id, work_id, $2 FROM ${table} WHERE work_id = $3
       ON CONFLICT(entity_type, entity_id) DO UPDATE SET
         work_id = excluded.work_id,
         deleted_at = excluded.deleted_at`,
      [entityType, now, workId],
    );
  }
  await db.execute(
    `INSERT INTO sync_tombstones (entity_type, entity_id, work_id, deleted_at)
     SELECT 'inspiration', id, $2, $3 FROM inspirations WHERE work_id = $1
     ON CONFLICT(entity_type, entity_id) DO UPDATE SET
       work_id = excluded.work_id,
       deleted_at = excluded.deleted_at`,
    [workId, workId, now],
  );
  await recordSyncTombstone(db, "work", workId, "", now);
  await db.execute("DELETE FROM chapter_snapshots WHERE work_id = $1", [workId]);
  await db.execute("DELETE FROM foreshadowings WHERE work_id = $1", [workId]);
  await db.execute("DELETE FROM outline_nodes WHERE work_id = $1", [workId]);
  await db.execute("DELETE FROM ai_sessions WHERE work_id = $1", [workId]);
  await db.execute("DELETE FROM work_assets WHERE work_id = $1", [workId]);
  await db.execute("DELETE FROM chapters WHERE work_id = $1", [workId]);
  await db.execute("DELETE FROM volumes WHERE work_id = $1", [workId]);
  await db.execute("DELETE FROM works WHERE id = $1", [workId]);
}

type WorkspaceRow = {
  id: string;
  title: string;
  intro: string | null;
  genres: string;
  coverImage?: string | null;
  lastChapterId: string | null;
  createdAt: number;
  updatedAt: number;
  chapters: number;
  words: number;
};

export async function getWorkspace(workId: string): Promise<WorkspaceData | null> {
  const db = await getDb();
  const workRows = await db.select<WorkspaceRow[]>(
    `SELECT w.id, w.title, w.intro, w.genres, w.cover_image AS coverImage,
            w.last_chapter_id AS lastChapterId,
            w.created_at AS createdAt, w.updated_at AS updatedAt,
            COUNT(c.id) AS chapters, COALESCE(SUM(c.word_count), 0) AS words
       FROM works w
       LEFT JOIN chapters c ON c.work_id = w.id AND c.deleted_at IS NULL
      WHERE w.id = $1 AND w.deleted_at IS NULL
      GROUP BY w.id`,
    [workId],
  );
  if (!workRows.length) return null;

  const volumeRows = await db.select<
    {
      id: string;
      workId: string;
      title: string;
      sortOrder: number;
      createdAt: number;
      updatedAt: number;
    }[]
  >(
    `SELECT id, work_id AS workId, title, sort_order AS sortOrder,
            created_at AS createdAt, updated_at AS updatedAt
       FROM volumes
      WHERE work_id = $1
      ORDER BY sort_order ASC, created_at ASC`,
    [workId],
  );

  const chapterRows = await db.select<
    {
      id: string;
      workId: string;
      volumeId: string;
      title: string;
      content: string;
      plainText: string;
      wordCount: number;
      sortOrder: number;
      createdAt: number;
      updatedAt: number;
    }[]
  >(
    `SELECT id, work_id AS workId, volume_id AS volumeId, title, content,
            plain_text AS plainText, word_count AS wordCount,
            sort_order AS sortOrder, created_at AS createdAt, updated_at AS updatedAt
       FROM chapters
      WHERE work_id = $1 AND deleted_at IS NULL
      ORDER BY sort_order ASC, created_at ASC`,
    [workId],
  );

  const volumes = volumeRows.map((v) => ({
    ...v,
    sortOrder: Number(v.sortOrder) || 0,
    createdAt: Number(v.createdAt) || 0,
    updatedAt: Number(v.updatedAt) || 0,
  }));
  const chapters = chapterRows.map((c) => ({
    ...c,
    content: c.content ?? "",
    plainText: c.plainText ?? "",
    wordCount: Number(c.wordCount) || 0,
    sortOrder: Number(c.sortOrder) || 0,
    createdAt: Number(c.createdAt) || 0,
    updatedAt: Number(c.updatedAt) || 0,
  }));

  return { work: rowToWork(workRows[0]), volumes, chapters };
}

export async function createVolume(workId: string, title: string): Promise<Volume> {
  const db = await getDb();
  const rows = await db.select<{ maxOrder: number | null }[]>(
    "SELECT MAX(sort_order) AS maxOrder FROM volumes WHERE work_id = $1",
    [workId],
  );
  const now = Date.now();
  const volume: Volume = {
    id: uid(),
    workId,
    title,
    sortOrder: (rows[0]?.maxOrder ?? -1) + 1,
    createdAt: now,
    updatedAt: now,
  };
  await db.execute(
    "INSERT INTO volumes (id, work_id, title, sort_order, created_at, updated_at) VALUES ($1, $2, $3, $4, $5, $6)",
    [volume.id, workId, title, volume.sortOrder, now, now],
  );
  await db.execute("UPDATE works SET updated_at = $1 WHERE id = $2", [now, workId]);
  return volume;
}

export async function renameVolume(volumeId: string, title: string): Promise<void> {
  const db = await getDb();
  const now = Date.now();
  await db.execute("UPDATE volumes SET title = $1, updated_at = $2 WHERE id = $3", [
    title,
    now,
    volumeId,
  ]);
  await db.execute(
    "UPDATE works SET updated_at = $1 WHERE id = (SELECT work_id FROM volumes WHERE id = $2)",
    [now, volumeId],
  );
}

export async function createChapter(
  workId: string,
  volumeId: string,
  title: string,
): Promise<Chapter> {
  const db = await getDb();
  const rows = await db.select<{ maxOrder: number | null }[]>(
    "SELECT MAX(sort_order) AS maxOrder FROM chapters WHERE volume_id = $1",
    [volumeId],
  );
  const now = Date.now();
  const chapter: Chapter = {
    id: uid(),
    workId,
    volumeId,
    title,
    content: "",
    plainText: "",
    wordCount: 0,
    sortOrder: (rows[0]?.maxOrder ?? -1) + 1,
    createdAt: now,
    updatedAt: now,
  };
  await db.execute(
    `INSERT INTO chapters (id, work_id, volume_id, title, content, plain_text, word_count, sort_order, created_at, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
    [
      chapter.id,
      workId,
      volumeId,
      title,
      "",
      "",
      0,
      chapter.sortOrder,
      now,
      now,
    ],
  );
  await db.execute("UPDATE works SET updated_at = $1, last_chapter_id = $2 WHERE id = $3", [
    now,
    chapter.id,
    workId,
  ]);
  return chapter;
}

export async function saveChapter(input: SaveChapterInput): Promise<void> {
  const db = await getDb();
  await db.execute(
    `UPDATE chapters
        SET title = $1, content = $2, plain_text = $3, word_count = $4, updated_at = $5
      WHERE id = $6`,
    [input.title, input.content, input.plainText, input.wordCount, input.updatedAt, input.id],
  );
  await db.execute("UPDATE works SET updated_at = $1, last_chapter_id = $2 WHERE id = $3", [
    input.updatedAt,
    input.id,
    input.workId,
  ]);
}

export type ChapterContentUpdate = {
  id: string;
  content: string;
  plainText: string;
  wordCount: number;
  updatedAt: number;
};

export async function saveChapterContentsBatch(
  workId: string,
  items: ChapterContentUpdate[],
): Promise<void> {
  if (!items.length) return;
  const db = await getDb();
  for (const item of items) {
    await db.execute(
      `UPDATE chapters
          SET content = $1, plain_text = $2, word_count = $3, updated_at = $4
        WHERE id = $5`,
      [item.content, item.plainText, item.wordCount, item.updatedAt, item.id],
    );
  }
  await db.execute("UPDATE works SET updated_at = $1 WHERE id = $2", [Date.now(), workId]);
}

export async function renameChapter(chapterId: string, title: string): Promise<void> {
  const db = await getDb();
  const now = Date.now();
  await db.execute("UPDATE chapters SET title = $1, updated_at = $2 WHERE id = $3", [
    title,
    now,
    chapterId,
  ]);
  await db.execute(
    "UPDATE works SET updated_at = $1 WHERE id = (SELECT work_id FROM chapters WHERE id = $2)",
    [now, chapterId],
  );
}

export async function deleteChapter(chapterId: string): Promise<void> {
  const db = await getDb();
  const now = Date.now();
  await db.execute("UPDATE chapters SET deleted_at = $1, updated_at = $1 WHERE id = $2 AND deleted_at IS NULL", [
    now,
    chapterId,
  ]);
  await db.execute(
    "UPDATE works SET updated_at = $1 WHERE id = (SELECT work_id FROM chapters WHERE id = $2)",
    [now, chapterId],
  );
}

/** 彻底删除章节（回收站彻底删除时调用），清理大纲 / 灵感关联与快照。 */
async function purgeChapterPermanently(chapterId: string): Promise<void> {
  const db = await getDb();
  const now = Date.now();
  const owners = await db.select<{ workId: string }[]>(
    "SELECT work_id AS workId FROM chapters WHERE id = $1",
    [chapterId],
  );
  if (owners[0]?.workId) {
    await recordSyncTombstone(db, "chapter", chapterId, owners[0].workId, now);
  }
  await db.execute(
    "UPDATE outline_nodes SET chapter_id = NULL, updated_at = $1 WHERE chapter_id = $2",
    [now, chapterId],
  );
  await db.execute(
    "UPDATE inspirations SET linked_chapter_id = NULL, updated_at = $1 WHERE linked_chapter_id = $2",
    [now, chapterId],
  );
  await db.execute(
    `UPDATE foreshadowings
        SET plant_chapter_id = CASE WHEN plant_chapter_id = $1 THEN NULL ELSE plant_chapter_id END,
            planned_resolve_chapter_id = CASE WHEN planned_resolve_chapter_id = $1 THEN NULL ELSE planned_resolve_chapter_id END,
            resolve_chapter_id = CASE WHEN resolve_chapter_id = $1 THEN NULL ELSE resolve_chapter_id END,
            updated_at = $2
      WHERE plant_chapter_id = $1 OR planned_resolve_chapter_id = $1 OR resolve_chapter_id = $1`,
    [chapterId, now],
  );
  await db.execute("DELETE FROM chapter_snapshots WHERE chapter_id = $1", [chapterId]);
  await db.execute("DELETE FROM chapters WHERE id = $1", [chapterId]);
}

export async function setLastChapter(workId: string, chapterId: string): Promise<void> {
  const db = await getDb();
  await db.execute("UPDATE works SET last_chapter_id = $1 WHERE id = $2", [
    chapterId,
    workId,
  ]);
}
export type BackupAssetData = {
  id: string;
  workId: string;
  kind: AssetKind;
  title: string;
  aliases: string[];
  content: string;
  summary?: string;
  category?: string;
  meta?: Record<string, string>;
  source?: string;
  createdAt: number;
  updatedAt: number;
};

export type BackupOutlineNodeData = Omit<OutlineNode, "workId"> & { workId: string };

export type BackupInspirationData = InspirationRecord;
export type BackupForeshadowingData = Foreshadowing;

export type BackupAiSessionData = {
  id: string;
  workId: string;
  chapterId: string;
  mode: string;
  state: string;
  createdAt: number;
  updatedAt: number;
};

export type BackupWorkData = {
  id: string;
  title: string;
  intro: string;
  genres: string[];
  /** 自定义封面（Data URL，可选，旧备份缺省） */
  coverImage?: string;
  lastChapterId: string | null;
  createdAt: number;
  updatedAt: number;
  volumes: {
    id: string;
    workId: string;
    title: string;
    sortOrder: number;
    createdAt: number;
    updatedAt: number;
  }[];
  chapters: {
    id: string;
    workId: string;
    volumeId: string;
    title: string;
    content: string;
    plainText: string;
    wordCount: number;
    sortOrder: number;
    createdAt: number;
    updatedAt: number;
  }[];
  assets: BackupAssetData[];
  /** AI 创作会话草稿（旧备份可缺省） */
  aiSessions?: BackupAiSessionData[];
  /** 大纲节点（schema v3 起） */
  outlineNodes?: BackupOutlineNodeData[];
  /** 伏笔（schema v4 起） */
  foreshadowings?: BackupForeshadowingData[];
};

export type BackupFileData = {
  format: "novel-workbench-backup";
  /** 1：仅作品/分卷/正文；2：追加资料、提示词、行文偏好、模型和 AI 草稿；3：追加大纲节点与灵感库；4：追加伏笔 */
  schemaVersion: 1 | 2 | 3 | 4;
  exportedAt: number;
  works: BackupWorkData[];
  /** 全局与各作品的灵感（workId 为 null 表示全局；schema v3 起） */
  inspirations?: BackupInspirationData[];
  prompts?: PromptItem[];
  stylePreferences?: StylePrefsSnapshot;
  modelSettings?: ModelSettings;
  /** 导出时是否包含 API Key，仅用于导入预览提示 */
  modelApiKeyIncluded?: boolean;
};

export async function exportBackupData(): Promise<BackupFileData> {
  const db = await getDb();
  const workRows = await db.select<
    {
      id: string;
      title: string;
      intro: string;
      genres: string;
      coverImage: string | null;
      lastChapterId: string | null;
      createdAt: number;
      updatedAt: number;
    }[]
  >(
    `SELECT id, title, intro, genres, cover_image AS coverImage,
            last_chapter_id AS lastChapterId,
            created_at AS createdAt, updated_at AS updatedAt
       FROM works
      WHERE deleted_at IS NULL
      ORDER BY updated_at DESC, created_at DESC`,
  );
  const volumeRows = await db.select<
    {
      id: string;
      workId: string;
      title: string;
      sortOrder: number;
      createdAt: number;
      updatedAt: number;
    }[]
  >(
    `SELECT id, work_id AS workId, title, sort_order AS sortOrder,
            created_at AS createdAt, updated_at AS updatedAt
       FROM volumes
      ORDER BY work_id ASC, sort_order ASC, created_at ASC`,
  );
  const chapterRows = await db.select<
    {
      id: string;
      workId: string;
      volumeId: string;
      title: string;
      content: string;
      plainText: string;
      wordCount: number;
      sortOrder: number;
      createdAt: number;
      updatedAt: number;
    }[]
  >(
    `SELECT id, work_id AS workId, volume_id AS volumeId, title, content,
            plain_text AS plainText, word_count AS wordCount,
            sort_order AS sortOrder, created_at AS createdAt, updated_at AS updatedAt
       FROM chapters
      WHERE deleted_at IS NULL
      ORDER BY work_id ASC, volume_id ASC, sort_order ASC, created_at ASC`,
  );

  const assetRows = await db.select<WorkAssetRow[]>(
    `SELECT id, work_id AS workId, kind, title, aliases, content, summary, category, meta, source,
            created_at AS createdAt, updated_at AS updatedAt
       FROM work_assets
      WHERE deleted_at IS NULL
      ORDER BY work_id ASC, kind ASC, updated_at DESC`,
  );
  const assetsByWork = new Map<string, BackupAssetData[]>();
  for (const a of assetRows) {
    const list = assetsByWork.get(a.workId) ?? [];
    const asset = rowToAsset(a);
    list.push({
      id: asset.id,
      workId: asset.workId,
      kind: asset.kind,
      title: asset.title,
      aliases: asset.aliases,
      content: asset.content,
      summary: asset.summary,
      category: asset.category,
      meta: asset.meta,
      source: asset.source,
      createdAt: asset.createdAt,
      updatedAt: asset.updatedAt,
    });
    assetsByWork.set(a.workId, list);
  }

  const outlineRows = await db.select<OutlineNodeRow[]>(
    `SELECT id, work_id AS workId, type, parent_id AS parentId, title, summary, notes, beats,
            status, chapter_id AS chapterId, character_ids AS characterIds, lore_ids AS loreIds,
            sort_order AS sortOrder, source, created_at AS createdAt, updated_at AS updatedAt
       FROM outline_nodes
      ORDER BY work_id ASC, sort_order ASC, created_at ASC`,
  );
  const outlinesByWork = new Map<string, BackupOutlineNodeData[]>();
  for (const row of outlineRows) {
    const node = rowToOutline(row);
    const list = outlinesByWork.get(node.workId) ?? [];
    list.push(node);
    outlinesByWork.set(node.workId, list);
  }

  const inspirationRows = await db.select<InspirationRow[]>(
    `SELECT ${INSPIRATION_COLUMNS}
       FROM inspirations
      WHERE deleted_at IS NULL
      ORDER BY updated_at DESC`,
  );
  const inspirations = inspirationRows.map(rowToInspiration);

  const foreshadowingRows = await db.select<ForeshadowingRow[]>(
    `SELECT ${FORESHADOWING_COLUMNS}
       FROM foreshadowings
      ORDER BY work_id ASC, updated_at DESC`,
  );
  const foreshadowingsByWork = new Map<string, BackupForeshadowingData[]>();
  for (const row of foreshadowingRows) {
    const item = rowToForeshadowing(row);
    const list = foreshadowingsByWork.get(item.workId) ?? [];
    list.push(item);
    foreshadowingsByWork.set(item.workId, list);
  }

  const aiSessionRows = await db.select<
    {
      id: string;
      workId: string;
      chapterId: string | null;
      mode: string;
      state: string;
      createdAt: number;
      updatedAt: number;
    }[]
  >(
    `SELECT id, work_id AS workId, chapter_id AS chapterId, mode, state,
            created_at AS createdAt, updated_at AS updatedAt
       FROM ai_sessions
      ORDER BY work_id ASC, updated_at DESC`,
  );
  const aiSessionsByWork = new Map<string, BackupAiSessionData[]>();
  for (const s of aiSessionRows) {
    if (!s.workId || !s.id) continue;
    const list = aiSessionsByWork.get(s.workId) ?? [];
    list.push({
      id: s.id,
      workId: s.workId,
      chapterId: s.chapterId ?? "",
      mode: s.mode ?? "",
      state: typeof s.state === "string" ? s.state : "{}",
      createdAt: Number(s.createdAt) || 0,
      updatedAt: Number(s.updatedAt) || 0,
    });
    aiSessionsByWork.set(s.workId, list);
  }

  const volumesByWork = new Map<string, BackupWorkData["volumes"]>();
  for (const v of volumeRows) {
    const list = volumesByWork.get(v.workId) ?? [];
    list.push({
      id: v.id,
      workId: v.workId,
      title: v.title,
      sortOrder: Number(v.sortOrder) || 0,
      createdAt: Number(v.createdAt) || 0,
      updatedAt: Number(v.updatedAt) || 0,
    });
    volumesByWork.set(v.workId, list);
  }
  const chaptersByWork = new Map<string, BackupWorkData["chapters"]>();
  for (const c of chapterRows) {
    const list = chaptersByWork.get(c.workId) ?? [];
    list.push({
      id: c.id,
      workId: c.workId,
      volumeId: c.volumeId,
      title: c.title,
      content: c.content ?? "",
      plainText: c.plainText ?? "",
      wordCount: Number(c.wordCount) || 0,
      sortOrder: Number(c.sortOrder) || 0,
      createdAt: Number(c.createdAt) || 0,
      updatedAt: Number(c.updatedAt) || 0,
    });
    chaptersByWork.set(c.workId, list);
  }

  return {
    format: "novel-workbench-backup",
    schemaVersion: 4,
    exportedAt: Date.now(),
    works: workRows.map((w) => ({
      id: w.id,
      title: w.title,
      intro: w.intro ?? "",
      genres: parseGenres(w.genres),
      coverImage: w.coverImage ?? "",
      lastChapterId: w.lastChapterId ?? null,
      createdAt: Number(w.createdAt) || 0,
      updatedAt: Number(w.updatedAt) || 0,
      volumes: volumesByWork.get(w.id) ?? [],
      chapters: chaptersByWork.get(w.id) ?? [],
      assets: assetsByWork.get(w.id) ?? [],
      aiSessions: aiSessionsByWork.get(w.id) ?? [],
      outlineNodes: outlinesByWork.get(w.id) ?? [],
      foreshadowings: foreshadowingsByWork.get(w.id) ?? [],
    })),
    inspirations,
  };
}

export type ImportBackupResult = {
  importedWorks: number;
  skippedWorks: number;
  importedChapters: number;
  importedVolumes: number;
  importedAssets: number;
  skippedAssets: number;
  importedOutlines: number;
  importedInspirations: number;
  importedForeshadowings: number;
};

async function importWorkAssets(
  workId: string,
  assets: BackupAssetData[] | undefined,
  result: ImportBackupResult,
): Promise<void> {
  if (!Array.isArray(assets)) return;
  const db = await getDb();
  for (const asset of assets) {
    if (!asset || typeof asset.id !== "string" || !asset.id) {
      result.skippedAssets += 1;
      continue;
    }
    const now = Date.now();
    const title = (asset.title ?? "").trim() || "未命名资料";
    // 旧备份里的大纲资料直接迁入新的大纲模块，避免导入后成为孤立资料。
    if (asset.kind === "outline") {
      const existingOutline = await db.select<{ id: string }[]>(
        "SELECT id FROM outline_nodes WHERE id = $1",
        [asset.id],
      );
      if (existingOutline.length) {
        result.skippedAssets += 1;
        continue;
      }
      const content = asset.content ?? "";
      await db.execute(
        `INSERT INTO outline_nodes
          (id, work_id, type, parent_id, title, summary, notes, beats, status, chapter_id,
           character_ids, lore_ids, sort_order, source, created_at, updated_at)
         VALUES ($1, $2, 'note', NULL, $3, $4, $5, '[]', 'note', NULL, '[]', '[]', 0, 'legacy', $6, $7)`,
        [
          asset.id, workId, title, content.slice(0, 160), content,
          Number(asset.createdAt) || now, Number(asset.updatedAt) || now,
        ],
      );
      result.importedOutlines += 1;
      result.importedAssets += 1;
      continue;
    }
    const existing = await db.select<{ id: string }[]>(
      "SELECT id FROM work_assets WHERE id = $1",
      [asset.id],
    );
    if (existing.length) {
      result.skippedAssets += 1;
      continue;
    }
    const aliases = Array.isArray(asset.aliases)
      ? Array.from(new Set(asset.aliases.filter((a) => typeof a === "string" && a.trim())))
      : [];
    await db.execute(
      `INSERT INTO work_assets
        (id, work_id, kind, title, aliases, content, summary, category, meta, source, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
      [
        asset.id,
        workId,
        parseAssetKind(asset.kind),
        title,
        JSON.stringify(aliases),
        asset.content ?? "",
        (asset.summary ?? "").trim() || deriveSummaryForBackup(asset.content ?? ""),
        (asset.category ?? "").trim(),
        JSON.stringify(parseMeta(asset.meta ?? {})),
        (asset.source ?? "manual").trim() || "manual",
        Number(asset.createdAt) || now,
        Number(asset.updatedAt) || now,
      ],
    );
    result.importedAssets += 1;
  }
}

function deriveSummaryForBackup(content: string): string {
  const first = content.split(/\r?\n/).map((line) => line.trim()).find(Boolean) ?? "";
  return first.length > 72 ? `${first.slice(0, 72)}…` : first;
}

async function importWorkOutlineNodes(
  workId: string,
  nodes: BackupOutlineNodeData[] | undefined,
  result: ImportBackupResult,
): Promise<void> {
  if (!Array.isArray(nodes)) return;
  const db = await getDb();
  for (const node of nodes) {
    if (!node || typeof node.id !== "string" || !node.id) continue;
    const existing = await db.select<{ id: string }[]>("SELECT id FROM outline_nodes WHERE id = $1", [node.id]);
    if (existing.length) continue;
    const now = Date.now();
    await db.execute(
      `INSERT INTO outline_nodes
        (id, work_id, type, parent_id, title, summary, notes, beats, status, chapter_id,
         character_ids, lore_ids, sort_order, source, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)`,
      [
        node.id, workId, parseOutlineType(node.type), node.parentId ?? null,
        (node.title ?? "").trim() || "未命名大纲", node.summary ?? "", node.notes ?? "",
        JSON.stringify(parseStringArray(node.beats ?? [])), parseOutlineStatus(node.status),
        node.chapterId ?? null, JSON.stringify(parseStringArray(node.characterIds ?? [])),
        JSON.stringify(parseStringArray(node.loreIds ?? [])), Number(node.sortOrder) || 0,
        node.source ?? "manual", Number(node.createdAt) || now, Number(node.updatedAt) || now,
      ],
    );
    result.importedOutlines += 1;
  }
}

async function importWorkForeshadowings(
  workId: string,
  items: BackupForeshadowingData[] | undefined,
  result: ImportBackupResult,
): Promise<void> {
  if (!Array.isArray(items) || !items.length) return;
  const db = await getDb();
  const chapterRows = await db.select<{ id: string }[]>(
    "SELECT id FROM chapters WHERE work_id = $1",
    [workId],
  );
  const chapterIds = new Set(chapterRows.map((r) => r.id));
  for (const item of items) {
    if (!item || typeof item.id !== "string" || !item.id) continue;
    const title = (item.title ?? "").trim();
    if (!title) continue;
    const existing = await db.select<{ id: string }[]>(
      "SELECT id FROM foreshadowings WHERE id = $1",
      [item.id],
    );
    if (existing.length) continue;
    const now = Date.now();
    const status = parseForeshadowingStatus(item.status);
    const rawPlant = cleanChapterRef(item.plantChapterId);
    const rawPlanned = cleanChapterRef(item.plannedResolveChapterId);
    const rawResolve = cleanChapterRef(item.resolveChapterId);
    const plantChapterId = rawPlant && chapterIds.has(rawPlant) ? rawPlant : null;
    const plannedResolveChapterId = rawPlanned && chapterIds.has(rawPlanned) ? rawPlanned : null;
    const resolveChapterId =
      status === "resolved" && rawResolve && chapterIds.has(rawResolve) ? rawResolve : null;
    await db.execute(
      `INSERT INTO foreshadowings
        (id, work_id, title, detail, status, plant_chapter_id,
         planned_resolve_chapter_id, resolve_chapter_id, resolve_note, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
      [
        item.id, workId, title, item.detail ?? "", status, plantChapterId,
        plannedResolveChapterId, resolveChapterId,
        status === "resolved" ? item.resolveNote ?? "" : "",
        Number(item.createdAt) || now, Number(item.updatedAt) || now,
      ],
    );
    result.importedForeshadowings += 1;
  }
}

async function importInspirations(
  inspirations: BackupInspirationData[] | undefined,
  result: ImportBackupResult,
): Promise<void> {
  if (!Array.isArray(inspirations) || !inspirations.length) return;
  const db = await getDb();
  for (const item of inspirations) {
    if (!item || typeof item.id !== "string" || !item.id) continue;
    const existing = await db.select<{ id: string }[]>("SELECT id FROM inspirations WHERE id = $1", [item.id]);
    if (existing.length) continue;
    let workId = typeof item.workId === "string" && item.workId ? item.workId : null;
    let originLabel = typeof item.originLabel === "string" ? item.originLabel : "";
    if (workId) {
      const w = await db.select<{ title: string }[]>("SELECT title FROM works WHERE id = $1", [workId]);
      if (!w.length) {
        workId = null;
        if (!originLabel && item.workId) originLabel = "来自已删除的作品";
      }
    }
    const now = Date.now();
    await db.execute(
      `INSERT INTO inspirations
        (id, work_id, origin_label, title, content, tags, status, pinned,
         linked_outline_id, linked_chapter_id, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
      [
        item.id, workId, originLabel, item.title ?? "", item.content ?? "",
        JSON.stringify(parseStringArray(item.tags ?? [])), parseInspirationStatus(item.status),
        item.pinned ? 1 : 0, workId ? item.linkedOutlineId ?? null : null,
        workId ? item.linkedChapterId ?? null : null,
        Number(item.createdAt) || now, Number(item.updatedAt) || now,
      ],
    );
    result.importedInspirations += 1;
  }
}

async function importWorkAiSessions(
  workId: string,
  sessions: BackupAiSessionData[] | undefined,
): Promise<void> {
  if (!Array.isArray(sessions) || !sessions.length) return;
  const db = await getDb();
  for (const session of sessions) {
    if (!session || typeof session.id !== "string" || !session.id) continue;
    if (!session.mode || typeof session.state !== "string") continue;
    const existing = await db.select<{ id: string }[]>(
      "SELECT id FROM ai_sessions WHERE id = $1",
      [session.id],
    );
    if (existing.length) continue;
    const now = Date.now();
    await db.execute(
      `INSERT INTO ai_sessions (id, work_id, chapter_id, mode, state, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [
        session.id,
        workId,
        typeof session.chapterId === "string" ? session.chapterId : "",
        session.mode,
        session.state || "{}",
        Number(session.createdAt) || now,
        Number(session.updatedAt) || now,
      ],
    );
  }
}

/**
 * 非破坏性合并导入：ID 已存在的作品整体跳过，不覆盖本机现有内容。
 * 备份中缺失分卷的章节会自动归入一个补建的分卷，避免数据丢失。
 */
export async function importBackupData(data: BackupFileData): Promise<ImportBackupResult> {
  const db = await getDb();
  const result: ImportBackupResult = {
    importedWorks: 0,
    skippedWorks: 0,
    importedChapters: 0,
    importedVolumes: 0,
    importedAssets: 0,
    skippedAssets: 0,
    importedOutlines: 0,
    importedInspirations: 0,
    importedForeshadowings: 0,
  };

  for (const work of data.works) {
    const existing = await db.select<{ id: string }[]>(
      "SELECT id FROM works WHERE id = $1",
      [work.id],
    );
    if (existing.length) {
      result.skippedWorks += 1;
      // 作品已存在时不覆盖正文，但备份里新增的作品资料可以合并进来（按资料 ID 去重）。
      await importWorkAssets(work.id, work.assets, result);
      await importWorkOutlineNodes(work.id, work.outlineNodes, result);
      await importWorkForeshadowings(work.id, work.foreshadowings, result);
      await importWorkAiSessions(work.id, work.aiSessions);
      continue;
    }

    const now = Date.now();
    const fallbackVolumeId = uid();
    let volumes = work.volumes.filter((v) => v.id);
    if (!volumes.length) {
      volumes = [
        {
          id: fallbackVolumeId,
          workId: work.id,
          title: "第一卷",
          sortOrder: 0,
          createdAt: Number(work.createdAt) || now,
          updatedAt: Number(work.updatedAt) || now,
        },
      ];
    }
    const volumeIds = new Set(volumes.map((v) => v.id));
    const defaultVolumeId = volumes[0].id;
    const chapters = work.chapters
      .filter((c) => c.id)
      .map((c) => ({
        ...c,
        volumeId: volumeIds.has(c.volumeId) ? c.volumeId : defaultVolumeId,
      }));

    try {
      await db.execute(
        "INSERT INTO works (id, title, intro, genres, cover_image, last_chapter_id, created_at, updated_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)",
        [
          work.id,
          work.title,
          work.intro ?? "",
          JSON.stringify(work.genres.length ? work.genres : ["未分类"]),
          work.coverImage ?? "",
          work.lastChapterId ?? null,
          Number(work.createdAt) || now,
          Number(work.updatedAt) || now,
        ],
      );
      for (const v of volumes) {
        await db.execute(
          "INSERT INTO volumes (id, work_id, title, sort_order, created_at, updated_at) VALUES ($1, $2, $3, $4, $5, $6)",
          [
            v.id,
            work.id,
            v.title || "未命名分卷",
            Number(v.sortOrder) || 0,
            Number(v.createdAt) || now,
            Number(v.updatedAt) || now,
          ],
        );
        result.importedVolumes += 1;
      }
      for (const c of chapters) {
        await db.execute(
          `INSERT INTO chapters (id, work_id, volume_id, title, content, plain_text, word_count, sort_order, created_at, updated_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
          [
            c.id,
            work.id,
            c.volumeId,
            c.title || "未命名章节",
            c.content ?? "",
            c.plainText ?? "",
            Number(c.wordCount) || 0,
            Number(c.sortOrder) || 0,
            Number(c.createdAt) || now,
            Number(c.updatedAt) || now,
          ],
        );
        result.importedChapters += 1;
      }
      await importWorkAssets(work.id, work.assets, result);
      await importWorkOutlineNodes(work.id, work.outlineNodes, result);
      await importWorkForeshadowings(work.id, work.foreshadowings, result);
      await importWorkAiSessions(work.id, work.aiSessions);
      result.importedWorks += 1;
    } catch (err) {
      await db.execute("DELETE FROM foreshadowings WHERE work_id = $1", [work.id]).catch(() => {});
      await db.execute("DELETE FROM outline_nodes WHERE work_id = $1", [work.id]).catch(() => {});
      await db.execute("DELETE FROM ai_sessions WHERE work_id = $1", [work.id]).catch(() => {});
      await db.execute("DELETE FROM work_assets WHERE work_id = $1", [work.id]).catch(() => {});
      await db.execute("DELETE FROM chapters WHERE work_id = $1", [work.id]).catch(() => {});
      await db.execute("DELETE FROM volumes WHERE work_id = $1", [work.id]).catch(() => {});
      await db.execute("DELETE FROM works WHERE id = $1", [work.id]).catch(() => {});
      throw new Error(`导入《${work.title}》失败：${err instanceof Error ? err.message : String(err)}`);
    }
  }

  await importInspirations(data.inspirations, result);
  return result;
}

export type AiSessionRecord = {
  id: string;
  workId: string;
  chapterId: string;
  mode: string;
  state: string;
  createdAt: number;
  updatedAt: number;
};

type AiSessionRow = {
  id: string;
  workId: string;
  chapterId: string | null;
  mode: string;
  state: string;
  createdAt: number;
  updatedAt: number;
};

export function aiSessionId(workId: string, chapterId: string | null | undefined, mode: string): string {
  return `${workId}::${chapterId ?? ""}::${mode}`;
}

// 会话草稿先在内存里留一份：关闭工具弹层后立刻重开或点「继续上次」时，
// 不必等防抖保存 / 卸载补存落库完成也能看到最新内容。
const aiSessionCache = new Map<string, AiSessionRecord>();

function newestAiSession(rows: AiSessionRecord[]): AiSessionRecord | null {
  if (!rows.length) return null;
  return rows.reduce((best, cur) => (cur.updatedAt > best.updatedAt ? cur : best));
}

function cachedLatestAiSession(
  workId: string,
  chapterId?: string | null,
): AiSessionRecord | null {
  const list = Array.from(aiSessionCache.values()).filter(
    (s) =>
      s.workId === workId &&
      (chapterId === undefined ? true : s.chapterId === (chapterId ?? "")),
  );
  return newestAiSession(list);
}

export async function loadAiSession(
  workId: string,
  chapterId: string | null | undefined,
  mode: string,
): Promise<AiSessionRecord | null> {
  const id = aiSessionId(workId, chapterId, mode);
  const cached = aiSessionCache.get(id);
  if (cached) return cached;
  const db = await getDb();
  const rows = await db.select<AiSessionRow[]>(
    `SELECT id, work_id AS workId, chapter_id AS chapterId, mode, state,
            created_at AS createdAt, updated_at AS updatedAt
       FROM ai_sessions
      WHERE id = $1 AND work_id = $2`,
    [id, workId],
  );
  if (!rows.length) return null;
  const r = rows[0];
  const record: AiSessionRecord = {
    id: r.id,
    workId: r.workId,
    chapterId: r.chapterId ?? "",
    mode: r.mode,
    state: r.state,
    createdAt: Number(r.createdAt) || 0,
    updatedAt: Number(r.updatedAt) || 0,
  };
  aiSessionCache.set(id, record);
  return record;
}

export async function loadLatestAiSession(workId: string): Promise<AiSessionRecord | null> {
  const db = await getDb();
  const rows = await db.select<AiSessionRow[]>(
    `SELECT id, work_id AS workId, chapter_id AS chapterId, mode, state,
            created_at AS createdAt, updated_at AS updatedAt
       FROM ai_sessions
      WHERE work_id = $1
      ORDER BY updated_at DESC
      LIMIT 1`,
    [workId],
  );
  const fromDb: AiSessionRecord | null = rows.length
    ? {
        id: rows[0].id,
        workId: rows[0].workId,
        chapterId: rows[0].chapterId ?? "",
        mode: rows[0].mode,
        state: rows[0].state,
        createdAt: Number(rows[0].createdAt) || 0,
        updatedAt: Number(rows[0].updatedAt) || 0,
      }
    : null;
  if (fromDb) aiSessionCache.set(fromDb.id, fromDb);
  return newestAiSession([fromDb, cachedLatestAiSession(workId)].filter(Boolean) as AiSessionRecord[]);
}

export async function loadLatestAiSessionForChapter(
  workId: string,
  chapterId: string | null | undefined,
): Promise<AiSessionRecord | null> {
  if (!chapterId) return null;
  const db = await getDb();
  const rows = await db.select<AiSessionRow[]>(
    `SELECT id, work_id AS workId, chapter_id AS chapterId, mode, state,
            created_at AS createdAt, updated_at AS updatedAt
       FROM ai_sessions
      WHERE work_id = $1 AND chapter_id = $2
      ORDER BY updated_at DESC
      LIMIT 1`,
    [workId, chapterId],
  );
  const fromDb: AiSessionRecord | null = rows.length
    ? {
        id: rows[0].id,
        workId: rows[0].workId,
        chapterId: rows[0].chapterId ?? "",
        mode: rows[0].mode,
        state: rows[0].state,
        createdAt: Number(rows[0].createdAt) || 0,
        updatedAt: Number(rows[0].updatedAt) || 0,
      }
    : null;
  if (fromDb) aiSessionCache.set(fromDb.id, fromDb);
  return newestAiSession(
    [fromDb, cachedLatestAiSession(workId, chapterId)].filter(Boolean) as AiSessionRecord[],
  );
}

export async function saveAiSession(input: {
  workId: string;
  chapterId: string | null | undefined;
  mode: string;
  state: string;
  updatedAt?: number;
}): Promise<AiSessionRecord> {
  const db = await getDb();
  const id = aiSessionId(input.workId, input.chapterId, input.mode);
  const now = input.updatedAt ?? Date.now();
  const existingCached = aiSessionCache.get(id);
  const optimistic: AiSessionRecord = {
    id,
    workId: input.workId,
    chapterId: input.chapterId ?? "",
    mode: input.mode,
    state: input.state,
    createdAt: existingCached?.createdAt ?? now,
    updatedAt: now,
  };
  aiSessionCache.set(id, optimistic);
  try {
    const existing = await db.select<{ id: string; createdAt: number }[]>(
      "SELECT id, created_at AS createdAt FROM ai_sessions WHERE id = $1",
      [id],
    );
    const createdAt = existing.length ? Number(existing[0].createdAt) || now : now;
    if (existing.length) {
      await db.execute(
        "UPDATE ai_sessions SET chapter_id = $1, mode = $2, state = $3, updated_at = $4 WHERE id = $5",
        [input.chapterId ?? "", input.mode, input.state, now, id],
      );
    } else {
      await db.execute(
        `INSERT INTO ai_sessions (id, work_id, chapter_id, mode, state, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [id, input.workId, input.chapterId ?? "", input.mode, input.state, createdAt, now],
      );
    }
    const record: AiSessionRecord = {
      id,
      workId: input.workId,
      chapterId: input.chapterId ?? "",
      mode: input.mode,
      state: input.state,
      createdAt,
      updatedAt: now,
    };
    aiSessionCache.set(id, record);
    return record;
  } catch (err) {
    if (aiSessionCache.get(id)?.updatedAt === now) {
      if (existingCached) aiSessionCache.set(id, existingCached);
      else aiSessionCache.delete(id);
    }
    throw err;
  }
}

export async function deleteAiSession(
  workId: string,
  chapterId: string | null | undefined,
  mode: string,
): Promise<void> {
  const db = await getDb();
  const id = aiSessionId(workId, chapterId, mode);
  aiSessionCache.delete(id);
  await db.execute("DELETE FROM ai_sessions WHERE id = $1 AND work_id = $2", [id, workId]);
}

/* ==================== 回收站 ==================== */

export const TRASH_RETENTION_DAYS = 30;
const TRASH_RETENTION_MS = TRASH_RETENTION_DAYS * 24 * 60 * 60 * 1000;

export type TrashKind = "work" | "chapter" | "asset" | "inspiration";

export type TrashItem = {
  key: string;
  kind: TrashKind;
  id: string;
  title: string;
  subtitle: string;
  workId: string | null;
  deletedAt: number;
};

const ASSET_KIND_LABEL: Record<string, string> = {
  character: "人物",
  lore: "世界观",
  style: "资料",
  outline: "旧版大纲",
};

function trashPreview(text: string, max = 42): string {
  const clean = text.replace(/\s+/g, " ").trim();
  if (!clean) return "";
  return clean.length > max ? `${clean.slice(0, max)}…` : clean;
}

export async function listTrashItems(): Promise<TrashItem[]> {
  const db = await getDb();
  const items: TrashItem[] = [];

  const works = await db.select<
    { id: string; title: string; intro: string; deletedAt: number; chapters: number; words: number }[]
  >(
    `SELECT w.id, w.title, w.intro, w.deleted_at AS deletedAt,
            (SELECT COUNT(*) FROM chapters c WHERE c.work_id = w.id AND c.deleted_at IS NULL) AS chapters,
            (SELECT COALESCE(SUM(c.word_count), 0) FROM chapters c WHERE c.work_id = w.id AND c.deleted_at IS NULL) AS words
       FROM works w
      WHERE w.deleted_at IS NOT NULL
      ORDER BY w.deleted_at DESC`,
  );
  for (const w of works) {
    items.push({
      key: `work:${w.id}`,
      kind: "work",
      id: w.id,
      title: w.title || "未命名作品",
      subtitle: `作品 · ${Number(w.chapters) || 0} 章 · ${Number(w.words) || 0} 字${w.intro.trim() ? ` · ${trashPreview(w.intro)}` : ""}`,
      workId: w.id,
      deletedAt: Number(w.deletedAt) || 0,
    });
  }

  const chapters = await db.select<
    { id: string; title: string; deletedAt: number; workId: string; workTitle: string | null; volumeTitle: string | null }[]
  >(
    `SELECT c.id, c.title, c.deleted_at AS deletedAt, c.work_id AS workId,
            w.title AS workTitle, v.title AS volumeTitle
       FROM chapters c
       LEFT JOIN works w ON w.id = c.work_id
       LEFT JOIN volumes v ON v.id = c.volume_id
      WHERE c.deleted_at IS NOT NULL
      ORDER BY c.deleted_at DESC`,
  );
  for (const c of chapters) {
    items.push({
      key: `chapter:${c.id}`,
      kind: "chapter",
      id: c.id,
      title: c.title || "未命名章节",
      subtitle: `章节 · 《${c.workTitle || "未知作品"}》${c.volumeTitle ? ` · ${c.volumeTitle}` : ""}`,
      workId: c.workId || null,
      deletedAt: Number(c.deletedAt) || 0,
    });
  }

  const assets = await db.select<
    { id: string; kind: string; title: string; content: string; summary: string; deletedAt: number; workId: string; workTitle: string | null }[]
  >(
    `SELECT a.id, a.kind, a.title, a.content, a.summary, a.deleted_at AS deletedAt,
            a.work_id AS workId, w.title AS workTitle
       FROM work_assets a
       LEFT JOIN works w ON w.id = a.work_id
      WHERE a.deleted_at IS NOT NULL
      ORDER BY a.deleted_at DESC`,
  );
  for (const a of assets) {
    const snippet = trashPreview(a.summary || a.content);
    items.push({
      key: `asset:${a.id}`,
      kind: "asset",
      id: a.id,
      title: a.title || "未命名资料",
      subtitle: `${ASSET_KIND_LABEL[a.kind] || "资料"} · 《${a.workTitle || "未知作品"}》${snippet ? ` · ${snippet}` : ""}`,
      workId: a.workId || null,
      deletedAt: Number(a.deletedAt) || 0,
    });
  }

  const inspos = await db.select<
    { id: string; title: string; content: string; deletedAt: number; workId: string | null; workTitle: string | null; originLabel: string }[]
  >(
    `SELECT i.id, i.title, i.content, i.deleted_at AS deletedAt, i.work_id AS workId,
            w.title AS workTitle, i.origin_label AS originLabel
       FROM inspirations i
       LEFT JOIN works w ON w.id = i.work_id
      WHERE i.deleted_at IS NOT NULL
      ORDER BY i.deleted_at DESC`,
  );
  for (const i of inspos) {
    const snippet = trashPreview(i.content);
    const source = i.workId
      ? `《${i.workTitle || "未知作品"}》`
      : i.originLabel || "全局灵感";
    items.push({
      key: `inspiration:${i.id}`,
      kind: "inspiration",
      id: i.id,
      title: i.title || "未命名灵感",
      subtitle: `灵感 · ${source}${snippet ? ` · ${snippet}` : ""}`,
      workId: i.workId || null,
      deletedAt: Number(i.deletedAt) || 0,
    });
  }

  items.sort((a, b) => b.deletedAt - a.deletedAt);
  return items;
}

export async function restoreTrashItem(kind: TrashKind, id: string): Promise<void> {
  const db = await getDb();
  const now = Date.now();
  if (kind === "work") {
    await db.execute("UPDATE works SET deleted_at = NULL, updated_at = $1 WHERE id = $2", [now, id]);
    await db.execute("DELETE FROM sync_tombstones WHERE entity_type = 'work' AND entity_id = $1", [id]);
    return;
  }
  if (kind === "chapter") {
    const rows = await db.select<{ workId: string }[]>(
      "SELECT work_id AS workId FROM chapters WHERE id = $1",
      [id],
    );
    if (!rows.length) return;
    await db.execute("UPDATE chapters SET deleted_at = NULL, updated_at = $1 WHERE id = $2", [now, id]);
    await db.execute("UPDATE works SET deleted_at = NULL, updated_at = $1 WHERE id = $2", [now, rows[0].workId]);
    await db.execute("DELETE FROM sync_tombstones WHERE (entity_type = 'chapter' AND entity_id = $1) OR (entity_type = 'work' AND entity_id = $2)", [id, rows[0].workId]);
    return;
  }
  if (kind === "asset") {
    const rows = await db.select<{ workId: string }[]>(
      "SELECT work_id AS workId FROM work_assets WHERE id = $1",
      [id],
    );
    if (!rows.length) return;
    await db.execute("UPDATE work_assets SET deleted_at = NULL, updated_at = $1 WHERE id = $2", [now, id]);
    await db.execute("UPDATE works SET deleted_at = NULL, updated_at = $1 WHERE id = $2", [now, rows[0].workId]);
    await db.execute("DELETE FROM sync_tombstones WHERE (entity_type = 'asset' AND entity_id = $1) OR (entity_type = 'work' AND entity_id = $2)", [id, rows[0].workId]);
    return;
  }
  if (kind === "inspiration") {
    await db.execute("UPDATE inspirations SET deleted_at = NULL, updated_at = $1 WHERE id = $2", [now, id]);
    await db.execute("DELETE FROM sync_tombstones WHERE entity_type = 'inspiration' AND entity_id = $1", [id]);
  }
}

export async function purgeTrashItem(kind: TrashKind, id: string): Promise<void> {
  const db = await getDb();
  if (kind === "work") {
    await purgeWorkPermanently(id);
    return;
  }
  if (kind === "chapter") {
    await purgeChapterPermanently(id);
    return;
  }
  if (kind === "asset") {
    await purgeWorkAsset(id);
    return;
  }
  if (kind === "inspiration") {
    const rows = await db.select<{ workId: string | null }[]>(
      "SELECT work_id AS workId FROM inspirations WHERE id = $1",
      [id],
    );
    if (rows.length) await recordSyncTombstone(db, "inspiration", id, rows[0].workId, Date.now());
    await db.execute("DELETE FROM inspirations WHERE id = $1", [id]);
  }
}

export async function emptyTrash(): Promise<number> {
  const items = await listTrashItems();
  for (const item of items) {
    await purgeTrashItem(item.kind, item.id);
  }
  return items.length;
}

/** 清理回收站中超过 30 天的条目（初始化时自动运行）。 */
export async function purgeExpiredTrash(now = Date.now()): Promise<number> {
  const db = await getDb();
  const cutoff = now - TRASH_RETENTION_MS;
  let count = 0;

  const works = await db.select<{ id: string }[]>(
    "SELECT id FROM works WHERE deleted_at IS NOT NULL AND deleted_at < $1",
    [cutoff],
  );
  for (const w of works) {
    await purgeWorkPermanently(w.id);
    count += 1;
  }

  const chapters = await db.select<{ id: string; workId: string }[]>(
    "SELECT id, work_id AS workId FROM chapters WHERE deleted_at IS NOT NULL AND deleted_at < $1",
    [cutoff],
  );
  for (const c of chapters) {
    const parent = await db.select<{ deletedAt: number | null }[]>(
      "SELECT deleted_at AS deletedAt FROM works WHERE id = $1",
      [c.workId],
    );
    if (!parent.length) continue;
    await purgeChapterPermanently(c.id);
    count += 1;
  }

  const assets = await db.select<{ id: string }[]>(
    "SELECT id FROM work_assets WHERE deleted_at IS NOT NULL AND deleted_at < $1",
    [cutoff],
  );
  for (const a of assets) {
    await purgeWorkAsset(a.id);
    count += 1;
  }

  const inspos = await db.select<{ id: string }[]>(
    "SELECT id FROM inspirations WHERE deleted_at IS NOT NULL AND deleted_at < $1",
    [cutoff],
  );
  for (const i of inspos) {
    await db.execute("DELETE FROM inspirations WHERE id = $1", [i.id]);
    count += 1;
  }
  return count;
}

/* ==================== 目录整理：章节移卷 / 章节排序 / 卷排序 ==================== */

export async function moveChapterToVolume(chapterId: string, targetVolumeId: string): Promise<void> {
  const db = await getDb();
  const rows = await db.select<{ workId: string; volumeId: string }[]>(
    "SELECT work_id AS workId, volume_id AS volumeId FROM chapters WHERE id = $1 AND deleted_at IS NULL",
    [chapterId],
  );
  if (!rows.length) throw new Error("章节不存在");
  if (rows[0].volumeId === targetVolumeId) return;
  const target = await db.select<{ workId: string }[]>(
    "SELECT work_id AS workId FROM volumes WHERE id = $1",
    [targetVolumeId],
  );
  if (!target.length || target[0].workId !== rows[0].workId) throw new Error("目标分卷不属于当前作品");
  const maxRows = await db.select<{ maxOrder: number | null }[]>(
    "SELECT MAX(sort_order) AS maxOrder FROM chapters WHERE volume_id = $1 AND deleted_at IS NULL",
    [targetVolumeId],
  );
  const now = Date.now();
  await db.execute(
    "UPDATE chapters SET volume_id = $1, sort_order = $2, updated_at = $3 WHERE id = $4",
    [targetVolumeId, (maxRows[0]?.maxOrder ?? -1) + 1, now, chapterId],
  );
  await db.execute("UPDATE works SET updated_at = $1 WHERE id = $2", [now, rows[0].workId]);
}

export async function moveChapterInVolume(chapterId: string, direction: "up" | "down"): Promise<void> {
  const db = await getDb();
  const rows = await db.select<{ workId: string; volumeId: string }[]>(
    "SELECT work_id AS workId, volume_id AS volumeId FROM chapters WHERE id = $1 AND deleted_at IS NULL",
    [chapterId],
  );
  if (!rows.length) return;
  const siblings = await db.select<{ id: string }[]>(
    `SELECT id FROM chapters
      WHERE volume_id = $1 AND deleted_at IS NULL
      ORDER BY sort_order ASC, created_at ASC`,
    [rows[0].volumeId],
  );
  const idx = siblings.findIndex((s) => s.id === chapterId);
  const swapIdx = direction === "up" ? idx - 1 : idx + 1;
  if (idx < 0 || swapIdx < 0 || swapIdx >= siblings.length) return;
  const order = siblings.map((s) => s.id);
  [order[idx], order[swapIdx]] = [order[swapIdx], order[idx]];
  const now = Date.now();
  for (let i = 0; i < order.length; i += 1) {
    await db.execute("UPDATE chapters SET sort_order = $1, updated_at = $2 WHERE id = $3", [
      i,
      now,
      order[i],
    ]);
  }
  await db.execute("UPDATE works SET updated_at = $1 WHERE id = $2", [now, rows[0].workId]);
}

export async function moveVolumeInWork(volumeId: string, direction: "up" | "down"): Promise<void> {
  const db = await getDb();
  const rows = await db.select<{ workId: string }[]>(
    "SELECT work_id AS workId FROM volumes WHERE id = $1",
    [volumeId],
  );
  if (!rows.length) return;
  const siblings = await db.select<{ id: string }[]>(
    "SELECT id FROM volumes WHERE work_id = $1 ORDER BY sort_order ASC, created_at ASC",
    [rows[0].workId],
  );
  const idx = siblings.findIndex((s) => s.id === volumeId);
  const swapIdx = direction === "up" ? idx - 1 : idx + 1;
  if (idx < 0 || swapIdx < 0 || swapIdx >= siblings.length) return;
  const order = siblings.map((s) => s.id);
  [order[idx], order[swapIdx]] = [order[swapIdx], order[idx]];
  const now = Date.now();
  for (let i = 0; i < order.length; i += 1) {
    await db.execute("UPDATE volumes SET sort_order = $1, updated_at = $2 WHERE id = $3", [i, now, order[i]]);
  }
  await db.execute("UPDATE works SET updated_at = $1 WHERE id = $2", [now, rows[0].workId]);
}

/* ==================== 章节历史快照 ==================== */

export const MAX_SNAPSHOTS_PER_CHAPTER = 20;

export type ChapterSnapshot = {
  id: string;
  chapterId: string;
  workId: string;
  chapterTitle: string;
  content: string;
  plainText: string;
  wordCount: number;
  reason: string;
  pinned: boolean;
  createdAt: number;
};

export type CreateChapterSnapshotInput = {
  chapterId: string;
  workId: string;
  chapterTitle: string;
  content: string;
  plainText: string;
  wordCount: number;
  reason: string;
};

export async function createChapterSnapshot(input: CreateChapterSnapshotInput): Promise<void> {
  const db = await getDb();
  const now = Date.now();
  const latest = await db.select<{ id: string; content: string }[]>(
    "SELECT id, content FROM chapter_snapshots WHERE chapter_id = $1 ORDER BY created_at DESC LIMIT 1",
    [input.chapterId],
  );
  if (latest.length && latest[0].content === input.content) {
    await db.execute(
      "UPDATE chapter_snapshots SET reason = $1, chapter_title = $2, plain_text = $3, word_count = $4, created_at = $5 WHERE id = $6",
      [input.reason, input.chapterTitle, input.plainText, input.wordCount, now, latest[0].id],
    );
    return;
  }
  await db.execute(
    `INSERT INTO chapter_snapshots
      (id, chapter_id, work_id, chapter_title, content, plain_text, word_count, reason, created_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [
      uid(),
      input.chapterId,
      input.workId,
      input.chapterTitle,
      input.content,
      input.plainText,
      input.wordCount,
      input.reason,
      now,
    ],
  );
  await db.execute(
    `DELETE FROM chapter_snapshots
      WHERE chapter_id = $1
        AND pinned = 0
        AND id NOT IN (
          SELECT id FROM chapter_snapshots WHERE chapter_id = $1 ORDER BY created_at DESC LIMIT $2
        )`,
    [input.chapterId, MAX_SNAPSHOTS_PER_CHAPTER],
  );
}

export async function listChapterSnapshots(chapterId: string): Promise<ChapterSnapshot[]> {
  const db = await getDb();
  const rows = await db.select<
    {
      id: string;
      chapterId: string;
      workId: string;
      chapterTitle: string;
      content: string;
      plainText: string;
      wordCount: number;
      reason: string;
      pinned: number;
      createdAt: number;
    }[]
  >(
    `SELECT id, chapter_id AS chapterId, work_id AS workId, chapter_title AS chapterTitle,
            content, plain_text AS plainText, word_count AS wordCount, reason, pinned,
            created_at AS createdAt
       FROM chapter_snapshots
      WHERE chapter_id = $1
      ORDER BY pinned DESC, created_at DESC`,
    [chapterId],
  );
  return rows.map((r) => ({
    ...r,
    content: r.content ?? "",
    plainText: r.plainText ?? "",
    wordCount: Number(r.wordCount) || 0,
    pinned: Boolean(Number(r.pinned)),
    createdAt: Number(r.createdAt) || 0,
  }));
}

export async function setChapterSnapshotPinned(id: string, pinned: boolean): Promise<void> {
  const db = await getDb();
  await db.execute("UPDATE chapter_snapshots SET pinned = $1 WHERE id = $2", [
    pinned ? 1 : 0,
    id,
  ]);
}

export async function deleteChapterSnapshot(id: string): Promise<void> {
  const db = await getDb();
  await db.execute("DELETE FROM chapter_snapshots WHERE id = $1", [id]);
}

/* ==================== 全局搜索 ==================== */

export type GlobalSearchKind =
  | "work"
  | "chapter"
  | "character"
  | "lore"
  | "resource"
  | "outline"
  | "inspiration"
  | "foreshadowing";

export type GlobalSearchResult = {
  key: string;
  kind: GlobalSearchKind;
  title: string;
  subtitle: string;
  snippet: string;
  workId: string | null;
  workTitle: string;
  chapterId: string | null;
  centerTab: "outline" | "character" | "lore" | "inspiration" | "resources" | null;
  globalInspo: boolean;
  foreshadowingId?: string | null;
  foreshadowingChapterId?: string | null;
};

function searchSnippet(source: string, query: string, max = 48): string {
  const clean = source.replace(/\s+/g, " ").trim();
  if (!clean) return "";
  const idx = clean.toLowerCase().indexOf(query.toLowerCase());
  if (idx < 0) return clean.length > max ? `${clean.slice(0, max)}…` : clean;
  const start = Math.max(0, idx - 16);
  const end = Math.min(clean.length, idx + query.length + max - 16);
  return `${start > 0 ? "…" : ""}${clean.slice(start, end)}${end < clean.length ? "…" : ""}`;
}

export async function searchEverything(rawQuery: string): Promise<GlobalSearchResult[]> {
  const q = rawQuery.trim();
  if (!q) return [];
  const db = await getDb();
  const results: GlobalSearchResult[] = [];

  const works = await db.select<
    { id: string; title: string; intro: string; chapters: number; words: number }[]
  >(
    `SELECT w.id, w.title, w.intro,
            (SELECT COUNT(*) FROM chapters c WHERE c.work_id = w.id AND c.deleted_at IS NULL) AS chapters,
            (SELECT COALESCE(SUM(c.word_count), 0) FROM chapters c WHERE c.work_id = w.id AND c.deleted_at IS NULL) AS words
       FROM works w
      WHERE w.deleted_at IS NULL
        AND (instr(lower(w.title), lower($1)) > 0
          OR instr(lower(w.intro), lower($1)) > 0
          OR instr(lower(w.genres), lower($1)) > 0)
      ORDER BY w.updated_at DESC
      LIMIT 5`,
    [q],
  );
  for (const w of works) {
    results.push({
      key: `work:${w.id}`,
      kind: "work",
      title: w.title || "未命名作品",
      subtitle: `作品 · ${Number(w.chapters) || 0} 章 · ${Number(w.words) || 0} 字`,
      snippet: searchSnippet(w.intro, q),
      workId: w.id,
      workTitle: w.title,
      chapterId: null,
      centerTab: null,
      globalInspo: false,
    });
  }

  const chapters = await db.select<
    { id: string; title: string; plainText: string; workId: string; workTitle: string }[]
  >(
    `SELECT c.id, c.title, c.plain_text AS plainText, c.work_id AS workId, w.title AS workTitle
       FROM chapters c
       JOIN works w ON w.id = c.work_id
      WHERE c.deleted_at IS NULL AND w.deleted_at IS NULL
        AND (instr(lower(c.title), lower($1)) > 0 OR instr(lower(c.plain_text), lower($1)) > 0)
      ORDER BY c.updated_at DESC
      LIMIT 8`,
    [q],
  );
  for (const c of chapters) {
    results.push({
      key: `chapter:${c.id}`,
      kind: "chapter",
      title: c.title || "未命名章节",
      subtitle: `章节 · 《${c.workTitle}》`,
      snippet: searchSnippet(c.plainText, q),
      workId: c.workId,
      workTitle: c.workTitle,
      chapterId: c.id,
      centerTab: null,
      globalInspo: false,
    });
  }

  const assets = await db.select<
    { id: string; kind: string; title: string; content: string; summary: string; workId: string; workTitle: string }[]
  >(
    `SELECT a.id, a.kind, a.title, a.content, a.summary, a.work_id AS workId, w.title AS workTitle
       FROM work_assets a
       JOIN works w ON w.id = a.work_id
      WHERE a.deleted_at IS NULL AND w.deleted_at IS NULL
        AND (instr(lower(a.title), lower($1)) > 0
          OR instr(lower(a.content), lower($1)) > 0
          OR instr(lower(a.summary), lower($1)) > 0
          OR instr(lower(a.aliases), lower($1)) > 0)
      ORDER BY a.updated_at DESC
      LIMIT 8`,
    [q],
  );
  for (const a of assets) {
    const isChar = a.kind === "character";
    const isLore = a.kind === "lore";
    const kind: GlobalSearchKind = isChar ? "character" : isLore ? "lore" : "resource";
    const label = isChar ? "人物" : isLore ? "世界观" : "资料";
    results.push({
      key: `asset:${a.id}`,
      kind,
      title: a.title || "未命名资料",
      subtitle: `${label} · 《${a.workTitle}》`,
      snippet: searchSnippet(a.summary || a.content, q),
      workId: a.workId,
      workTitle: a.workTitle,
      chapterId: null,
      centerTab: isChar ? "character" : isLore ? "lore" : "resources",
      globalInspo: false,
    });
  }

  const outlines = await db.select<
    { id: string; title: string; summary: string; notes: string; workId: string; workTitle: string }[]
  >(
    `SELECT o.id, o.title, o.summary, o.notes, o.work_id AS workId, w.title AS workTitle
       FROM outline_nodes o
       JOIN works w ON w.id = o.work_id
      WHERE w.deleted_at IS NULL
        AND (instr(lower(o.title), lower($1)) > 0
          OR instr(lower(o.summary), lower($1)) > 0
          OR instr(lower(o.notes), lower($1)) > 0
          OR instr(lower(o.beats), lower($1)) > 0)
      ORDER BY o.updated_at DESC
      LIMIT 6`,
    [q],
  );
  for (const o of outlines) {
    results.push({
      key: `outline:${o.id}`,
      kind: "outline",
      title: o.title || "未命名大纲",
      subtitle: `大纲 · 《${o.workTitle}》`,
      snippet: searchSnippet(o.summary || o.notes, q),
      workId: o.workId,
      workTitle: o.workTitle,
      chapterId: null,
      centerTab: "outline",
      globalInspo: false,
    });
  }

  const inspos = await db.select<
    { id: string; title: string; content: string; workId: string | null; workTitle: string | null; originLabel: string }[]
  >(
    `SELECT i.id, i.title, i.content, i.work_id AS workId, w.title AS workTitle, i.origin_label AS originLabel
       FROM inspirations i
       LEFT JOIN works w ON w.id = i.work_id
      WHERE i.deleted_at IS NULL AND (i.work_id IS NULL OR w.deleted_at IS NULL)
        AND (instr(lower(i.title), lower($1)) > 0
          OR instr(lower(i.content), lower($1)) > 0
          OR instr(lower(i.tags), lower($1)) > 0
          OR instr(lower(i.origin_label), lower($1)) > 0)
      ORDER BY i.updated_at DESC
      LIMIT 8`,
    [q],
  );
  for (const i of inspos) {
    results.push({
      key: `inspiration:${i.id}`,
      kind: "inspiration",
      title: i.title || "未命名灵感",
      subtitle: i.workId ? `灵感 · 《${i.workTitle || "未知作品"}》` : `灵感 · ${i.originLabel || "全局灵感"}`,
      snippet: searchSnippet(i.content, q),
      workId: i.workId,
      workTitle: i.workTitle || "",
      chapterId: null,
      centerTab: i.workId ? "inspiration" : null,
      globalInspo: !i.workId,
    });
  }

  const foreshadowings = await db.select<
    {
      id: string;
      title: string;
      detail: string;
      status: string;
      resolveNote: string;
      plantChapterId: string | null;
      plannedResolveChapterId: string | null;
      resolveChapterId: string | null;
      workId: string;
      workTitle: string;
    }[]
  >(
    `SELECT f.id, f.title, f.detail, f.status, f.resolve_note AS resolveNote,
            f.plant_chapter_id AS plantChapterId,
            f.planned_resolve_chapter_id AS plannedResolveChapterId,
            f.resolve_chapter_id AS resolveChapterId,
            f.work_id AS workId, w.title AS workTitle
       FROM foreshadowings f
       JOIN works w ON w.id = f.work_id
      WHERE w.deleted_at IS NULL
        AND (instr(lower(f.title), lower($1)) > 0
          OR instr(lower(f.detail), lower($1)) > 0
          OR instr(lower(f.resolve_note), lower($1)) > 0)
      ORDER BY f.updated_at DESC
      LIMIT 8`,
    [q],
  );
  for (const f of foreshadowings) {
    const status = parseForeshadowingStatus(f.status);
    results.push({
      key: `foreshadowing:${f.id}`,
      kind: "foreshadowing",
      title: f.title || "未命名伏笔",
      subtitle: `伏笔 · ${FORESHADOWING_STATUS_LABEL[status]} · 《${f.workTitle}》`,
      snippet: searchSnippet(f.detail || f.resolveNote, q),
      workId: f.workId,
      workTitle: f.workTitle,
      chapterId: null,
      centerTab: null,
      globalInspo: false,
      foreshadowingId: f.id,
      foreshadowingChapterId:
        f.plantChapterId ?? f.resolveChapterId ?? f.plannedResolveChapterId ?? null,
    });
  }

  return results;
}
