/**
 * 局域网同步 v1：数据打包、按作品双向合并、冲突处理、应用与基线维护。
 * 传输层（发现、加密、审批）在 Rust `lan_sync.rs`；本文件只负责应用层消息内容。
 *
 * 同步范围：作品（含回收站状态）、卷、章节（含回收站状态）、作品资料、大纲节点、
 * 伏笔、灵感（作品级 + 全局）、硬删除墓碑。
 * 不同步：API Key / 模型配置、AI 会话、章节历史快照、提示词库、行文偏好、
 * 主题/字体/导出偏好、章节目标、各设备的「上次打开章节」。
 */
import {
  createChapterSnapshot,
  getSyncDatabase,
  newLocalId,
  readAppMeta,
  writeAppMeta,
} from "./db";
import { runRollingBackup } from "./backup";

export const LAN_SYNC_FORMAT = "qicheng-lan-sync";
export const LAN_SYNC_VERSION = 1;

export type SyncEntityType =
  | "work"
  | "volume"
  | "chapter"
  | "asset"
  | "outline"
  | "foreshadowing"
  | "inspiration";

export type SyncVolume = {
  id: string;
  workId: string;
  title: string;
  sortOrder: number;
  createdAt: number;
  updatedAt: number;
};

export type SyncChapter = {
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
  deletedAt: number | null;
};

export type SyncAsset = {
  id: string;
  workId: string;
  kind: string;
  title: string;
  aliases: string[];
  content: string;
  summary: string;
  category: string;
  meta: Record<string, string>;
  source: string;
  createdAt: number;
  updatedAt: number;
  deletedAt: number | null;
};

export type SyncOutlineNode = {
  id: string;
  workId: string;
  type: string;
  parentId: string | null;
  title: string;
  summary: string;
  notes: string;
  beats: string[];
  status: string;
  chapterId: string | null;
  characterIds: string[];
  loreIds: string[];
  sortOrder: number;
  source: string;
  createdAt: number;
  updatedAt: number;
};

export type SyncForeshadowing = {
  id: string;
  workId: string;
  title: string;
  detail: string;
  status: string;
  plantChapterId: string | null;
  plannedResolveChapterId: string | null;
  resolveChapterId: string | null;
  resolveNote: string;
  createdAt: number;
  updatedAt: number;
};

export type SyncInspiration = {
  id: string;
  workId: string | null;
  originLabel: string;
  title: string;
  content: string;
  tags: string[];
  status: string;
  pinned: boolean;
  linkedOutlineId: string | null;
  linkedChapterId: string | null;
  createdAt: number;
  updatedAt: number;
  deletedAt: number | null;
};

export type SyncWork = {
  id: string;
  title: string;
  intro: string;
  genres: string[];
  /** 自定义封面（Data URL）；旧版本同步包可能缺省 */
  coverImage?: string;
  createdAt: number;
  updatedAt: number;
  deletedAt: number | null;
  volumes: SyncVolume[];
  chapters: SyncChapter[];
  assets: SyncAsset[];
  outlineNodes: SyncOutlineNode[];
  foreshadowings: SyncForeshadowing[];
  inspirations: SyncInspiration[];
};

export type SyncTombstone = {
  entityType: SyncEntityType;
  entityId: string;
  workId: string;
  deletedAt: number;
};

export type SyncPackage = {
  format: typeof LAN_SYNC_FORMAT;
  version: typeof LAN_SYNC_VERSION;
  exportedAt: number;
  deviceId: string;
  deviceName: string;
  works: SyncWork[];
  globalInspirations: SyncInspiration[];
  tombstones: SyncTombstone[];
};

export type LanSyncIdentity = {
  deviceId: string;
  deviceCode: string;
  deviceName: string;
};

/* ------------------------------------------------------------------ */
/* 设备身份（设备码 + 设备名）                                          */
/* ------------------------------------------------------------------ */

const DEVICE_META_KEY = "lan_sync_identity_v1";
const CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";

function randomCode(length: number): string {
  const out: string[] = [];
  const values = new Uint32Array(length);
  if (typeof crypto !== "undefined" && crypto.getRandomValues) {
    crypto.getRandomValues(values);
  } else {
    for (let i = 0; i < length; i++) values[i] = Math.floor(Math.random() * 0xffffffff);
  }
  for (let i = 0; i < length; i++) out.push(CODE_ALPHABET[values[i] % CODE_ALPHABET.length]);
  return out.join("");
}

function defaultDeviceName(): string {
  const ua = typeof navigator !== "undefined" ? navigator.userAgent : "";
  if (/Android/i.test(ua)) return "Android 设备";
  if (/Windows/i.test(ua)) return "Windows 电脑";
  if (/Mac/i.test(ua)) return "Mac 电脑";
  return "本机";
}

export function normalizeDeviceCodeInput(raw: string): string {
  const compact = raw.replace(/[^A-Za-z0-9]/g, "").toUpperCase();
  const body = compact.startsWith("QC") ? compact.slice(2) : compact;
  return body ? `QC${body}` : "";
}

export function formatDeviceCodeDisplay(code: string): string {
  const raw = normalizeDeviceCodeInput(code).replace(/^QC/, "");
  if (raw.length === 8) return `QC-${raw.slice(0, 4)}-${raw.slice(4)}`;
  return code;
}

export function normalizeSyncCodeInput(raw: string): string {
  return raw.replace(/[^A-Za-z0-9]/g, "").toUpperCase();
}

export async function loadLanSyncIdentity(): Promise<LanSyncIdentity> {
  const raw = await readAppMeta(DEVICE_META_KEY);
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as Partial<LanSyncIdentity>;
      if (parsed.deviceId && parsed.deviceCode) {
        return {
          deviceId: String(parsed.deviceId),
          deviceCode: String(parsed.deviceCode),
          deviceName: String(parsed.deviceName || defaultDeviceName()),
        };
      }
    } catch {
      /* 损坏则重建 */
    }
  }
  const identity: LanSyncIdentity = {
    deviceId: newLocalId(),
    deviceCode: formatDeviceCodeDisplay("QC" + randomCode(8)),
    deviceName: defaultDeviceName(),
  };
  await writeAppMeta(DEVICE_META_KEY, JSON.stringify(identity));
  return identity;
}

export async function saveLanSyncDeviceName(identity: LanSyncIdentity, name: string): Promise<LanSyncIdentity> {
  const next: LanSyncIdentity = {
    ...identity,
    deviceName: name.trim().slice(0, 24) || defaultDeviceName(),
  };
  await writeAppMeta(DEVICE_META_KEY, JSON.stringify(next));
  return next;
}

/* ------------------------------------------------------------------ */
/* 基础解析 / 哈希                                                      */
/* ------------------------------------------------------------------ */

function str(v: unknown): string {
  return v == null ? "" : String(v);
}

function num(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

function nullableNum(v: unknown): number | null {
  if (v == null) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function nullableStr(v: unknown): string | null {
  return v == null ? null : String(v);
}

function parseStringArray(v: unknown): string[] {
  try {
    const parsed = JSON.parse(str(v) || "[]");
    return Array.isArray(parsed) ? parsed.map((x) => String(x)) : [];
  } catch {
    return [];
  }
}

function parseStringRecord(v: unknown): Record<string, string> {
  try {
    const parsed = JSON.parse(str(v) || "{}");
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Record<string, string> = {};
    for (const key of Object.keys(parsed).sort()) out[key] = str((parsed as Record<string, unknown>)[key]);
    return out;
  } catch {
    return {};
  }
}

function canonical(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return "[" + value.map(canonical).join(",") + "]";
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort();
  return "{" + keys.map((k) => JSON.stringify(k) + ":" + canonical(obj[k])).join(",") + "}";
}

/** 64 位级同步内容指纹，仅用于冲突检测与基线比较，不用于安全用途。 */
function stringHash(text: string): string {
  let h1 = 0x811c9dc5 >>> 0;
  let h2 = 0x9e3779b9 >>> 0;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ c, 0x85ebca6b) >>> 0;
  }
  return h1.toString(16).padStart(8, "0") + h2.toString(16).padStart(8, "0");
}

const SOFT_DELETED_HASH = "__deleted__";
const PURGED_HASH = "__purged__";
export const DELETED_HASH = SOFT_DELETED_HASH;

type SyncWorkMeta = {
  id: string;
  title: string;
  intro: string;
  genres: string[];
  coverImage: string;
  createdAt: number;
  updatedAt: number;
  deletedAt: number | null;
};

type SyncRowBase = {
  id: string;
  updatedAt?: number;
  createdAt?: number;
  deletedAt?: number | null;
};

type EntityState<T extends SyncRowBase> = { row: T } | { tombstone: SyncTombstone } | null;

function rowDeletedAt(row: SyncRowBase): number | null {
  return row.deletedAt == null ? null : Number(row.deletedAt);
}

function hashState(type: SyncEntityType, state: EntityState<SyncRowBase>): string | null {
  if (!state) return null;
  if ("tombstone" in state) return PURGED_HASH;
  const row = state.row;
  if (rowDeletedAt(row) != null) return SOFT_DELETED_HASH;
  switch (type) {
    case "work": {
      const r = row as SyncWorkMeta;
      return stringHash(canonical([r.title, r.intro, r.genres, r.coverImage ?? "", r.createdAt, r.deletedAt ?? null]));
    }
    case "volume": {
      const r = row as SyncVolume;
      return stringHash(canonical([r.workId, r.title, r.sortOrder, r.createdAt]));
    }
    case "chapter": {
      const r = row as SyncChapter;
      return stringHash(
        canonical([
          r.workId,
          r.volumeId,
          r.title,
          r.content,
          r.plainText,
          r.wordCount,
          r.sortOrder,
          r.createdAt,
        ]),
      );
    }
    case "asset": {
      const r = row as SyncAsset;
      return stringHash(
        canonical([
          r.workId,
          r.kind,
          r.title,
          r.aliases,
          r.content,
          r.summary,
          r.category,
          r.meta,
          r.source,
          r.createdAt,
        ]),
      );
    }
    case "outline": {
      const r = row as SyncOutlineNode;
      return stringHash(
        canonical([
          r.workId,
          r.type,
          r.parentId,
          r.title,
          r.summary,
          r.notes,
          r.beats,
          r.status,
          r.chapterId,
          r.characterIds,
          r.loreIds,
          r.sortOrder,
          r.source,
          r.createdAt,
        ]),
      );
    }
    case "foreshadowing": {
      const r = row as SyncForeshadowing;
      return stringHash(
        canonical([
          r.workId,
          r.title,
          r.detail,
          r.status,
          r.plantChapterId,
          r.plannedResolveChapterId,
          r.resolveChapterId,
          r.resolveNote,
          r.createdAt,
        ]),
      );
    }
    case "inspiration": {
      const r = row as SyncInspiration;
      return stringHash(
        canonical([
          r.workId ?? null,
          r.originLabel,
          r.title,
          r.content,
          r.tags,
          r.status,
          r.pinned,
          r.linkedOutlineId,
          r.linkedChapterId,
          r.createdAt,
        ]),
      );
    }
  }
}

function stateTime(state: EntityState<SyncRowBase>): number {
  if (!state) return 0;
  if ("tombstone" in state) return num(state.tombstone.deletedAt);
  const d = rowDeletedAt(state.row);
  const u = num(state.row.updatedAt);
  return d != null ? Math.max(d, u) : u;
}

function isStateDeleted(state: EntityState<SyncRowBase>): boolean {
  if (!state) return true;
  if ("tombstone" in state) return true;
  return rowDeletedAt(state.row) != null;
}

function tombstoneKey(t: { entityType: string; entityId: string }): string {
  return `${t.entityType}:${t.entityId}`;
}

function dedupeTombstones(list: SyncTombstone[]): SyncTombstone[] {
  const map = new Map<string, SyncTombstone>();
  for (const t of list) {
    const key = tombstoneKey(t);
    const prev = map.get(key);
    if (!prev || num(t.deletedAt) > num(prev.deletedAt)) map.set(key, t);
  }
  return [...map.values()];
}

function makeTombstone(
  entityType: SyncEntityType,
  entityId: string,
  workId: string,
  deletedAt: number,
): SyncTombstone {
  return { entityType, entityId, workId, deletedAt };
}

/* ------------------------------------------------------------------ */
/* 本地打包                                                              */
/* ------------------------------------------------------------------ */

type RawRow = Record<string, unknown>;

function mapWorkMeta(row: RawRow): SyncWorkMeta {
  return {
    id: str(row.id),
    title: str(row.title),
    intro: str(row.intro),
    genres: parseStringArray(row.genres),
    coverImage: str(row.cover_image),
    createdAt: num(row.created_at),
    updatedAt: num(row.updated_at),
    deletedAt: nullableNum(row.deleted_at),
  };
}

function mapVolume(row: RawRow): SyncVolume {
  return {
    id: str(row.id),
    workId: str(row.work_id),
    title: str(row.title),
    sortOrder: num(row.sort_order),
    createdAt: num(row.created_at),
    updatedAt: num(row.updated_at),
  };
}

function mapChapter(row: RawRow): SyncChapter {
  return {
    id: str(row.id),
    workId: str(row.work_id),
    volumeId: str(row.volume_id),
    title: str(row.title),
    content: str(row.content),
    plainText: str(row.plain_text),
    wordCount: num(row.word_count),
    sortOrder: num(row.sort_order),
    createdAt: num(row.created_at),
    updatedAt: num(row.updated_at),
    deletedAt: nullableNum(row.deleted_at),
  };
}

function mapAsset(row: RawRow): SyncAsset {
  return {
    id: str(row.id),
    workId: str(row.work_id),
    kind: str(row.kind),
    title: str(row.title),
    aliases: parseStringArray(row.aliases),
    content: str(row.content),
    summary: str(row.summary),
    category: str(row.category),
    meta: parseStringRecord(row.meta),
    source: str(row.source),
    createdAt: num(row.created_at),
    updatedAt: num(row.updated_at),
    deletedAt: nullableNum(row.deleted_at),
  };
}

function mapOutline(row: RawRow): SyncOutlineNode {
  return {
    id: str(row.id),
    workId: str(row.work_id),
    type: str(row.type),
    parentId: nullableStr(row.parent_id),
    title: str(row.title),
    summary: str(row.summary),
    notes: str(row.notes),
    beats: parseStringArray(row.beats),
    status: str(row.status),
    chapterId: nullableStr(row.chapter_id),
    characterIds: parseStringArray(row.character_ids),
    loreIds: parseStringArray(row.lore_ids),
    sortOrder: num(row.sort_order),
    source: str(row.source),
    createdAt: num(row.created_at),
    updatedAt: num(row.updated_at),
  };
}

function mapForeshadowing(row: RawRow): SyncForeshadowing {
  return {
    id: str(row.id),
    workId: str(row.work_id),
    title: str(row.title),
    detail: str(row.detail),
    status: str(row.status),
    plantChapterId: nullableStr(row.plant_chapter_id),
    plannedResolveChapterId: nullableStr(row.planned_resolve_chapter_id),
    resolveChapterId: nullableStr(row.resolve_chapter_id),
    resolveNote: str(row.resolve_note),
    createdAt: num(row.created_at),
    updatedAt: num(row.updated_at),
  };
}

function mapInspiration(row: RawRow): SyncInspiration {
  return {
    id: str(row.id),
    workId: row.work_id == null ? null : str(row.work_id),
    originLabel: str(row.origin_label),
    title: str(row.title),
    content: str(row.content),
    tags: parseStringArray(row.tags),
    status: str(row.status),
    pinned: Number(row.pinned) !== 0,
    linkedOutlineId: nullableStr(row.linked_outline_id),
    linkedChapterId: nullableStr(row.linked_chapter_id),
    createdAt: num(row.created_at),
    updatedAt: num(row.updated_at),
    deletedAt: nullableNum(row.deleted_at),
  };
}

function mapTombstone(row: RawRow): SyncTombstone {
  return {
    entityType: str(row.entity_type) as SyncEntityType,
    entityId: str(row.entity_id),
    workId: str(row.work_id),
    deletedAt: num(row.deleted_at),
  };
}

export async function exportLocalSyncPackage(identity?: LanSyncIdentity): Promise<SyncPackage> {
  const db = await getSyncDatabase();
  const who = identity ?? (await loadLanSyncIdentity());
  const [workRows, volumeRows, chapterRows, assetRows, outlineRows, foreshadowRows, inspirationRows, tombstoneRows] =
    await Promise.all([
      db.select<RawRow[]>("SELECT * FROM works"),
      db.select<RawRow[]>("SELECT * FROM volumes ORDER BY sort_order, created_at"),
      db.select<RawRow[]>("SELECT * FROM chapters ORDER BY sort_order, created_at"),
      db.select<RawRow[]>("SELECT * FROM work_assets ORDER BY updated_at"),
      db.select<RawRow[]>("SELECT * FROM outline_nodes ORDER BY sort_order, created_at"),
      db.select<RawRow[]>("SELECT * FROM foreshadowings ORDER BY created_at"),
      db.select<RawRow[]>("SELECT * FROM inspirations ORDER BY created_at"),
      db.select<RawRow[]>("SELECT * FROM sync_tombstones"),
    ]);
  const worksMap = new Map<string, SyncWork>();
  for (const row of workRows) {
    const meta = mapWorkMeta(row);
    worksMap.set(meta.id, {
      ...meta,
      volumes: [],
      chapters: [],
      assets: [],
      outlineNodes: [],
      foreshadowings: [],
      inspirations: [],
    });
  }
  for (const row of volumeRows) {
    const v = mapVolume(row);
    worksMap.get(v.workId)?.volumes.push(v);
  }
  for (const row of chapterRows) {
    const c = mapChapter(row);
    worksMap.get(c.workId)?.chapters.push(c);
  }
  for (const row of assetRows) {
    const a = mapAsset(row);
    worksMap.get(a.workId)?.assets.push(a);
  }
  for (const row of outlineRows) {
    const o = mapOutline(row);
    worksMap.get(o.workId)?.outlineNodes.push(o);
  }
  for (const row of foreshadowRows) {
    const f = mapForeshadowing(row);
    worksMap.get(f.workId)?.foreshadowings.push(f);
  }
  const globalInspirations: SyncInspiration[] = [];
  for (const row of inspirationRows) {
    const i = mapInspiration(row);
    if (i.workId) worksMap.get(i.workId)?.inspirations.push(i);
    else globalInspirations.push(i);
  }
  return {
    format: LAN_SYNC_FORMAT,
    version: LAN_SYNC_VERSION,
    exportedAt: Date.now(),
    deviceId: who.deviceId,
    deviceName: who.deviceName,
    works: [...worksMap.values()],
    globalInspirations,
    tombstones: tombstoneRows.map(mapTombstone),
  };
}

export function isSyncPackage(value: unknown): value is SyncPackage {
  if (!value || typeof value !== "object") return false;
  const p = value as Partial<SyncPackage>;
  return (
    p.format === LAN_SYNC_FORMAT &&
    p.version === LAN_SYNC_VERSION &&
    Array.isArray(p.works) &&
    Array.isArray(p.globalInspirations) &&
    Array.isArray(p.tombstones) &&
    typeof p.deviceId === "string"
  );
}

/* ------------------------------------------------------------------ */
/* 基线                                                                  */
/* ------------------------------------------------------------------ */

type BaselineMap = Map<string, string>;

async function loadBaselines(): Promise<BaselineMap> {
  const db = await getSyncDatabase();
  const rows = await db.select<{ entityType: string; entityId: string; baseHash: string }[]>(
    "SELECT entity_type AS entityType, entity_id AS entityId, base_hash AS baseHash FROM sync_baselines",
  );
  const map: BaselineMap = new Map();
  for (const r of rows) map.set(`${r.entityType}:${r.entityId}`, r.baseHash);
  return map;
}

function baselineOf(baselines: BaselineMap, type: SyncEntityType, id: string): string | null {
  return baselines.get(`${type}:${id}`) ?? null;
}

/* ------------------------------------------------------------------ */
/* 状态集合与通用合并                                                    */
/* ------------------------------------------------------------------ */

type EntityPair<T extends SyncRowBase> = {
  id: string;
  local: EntityState<T>;
  remote: EntityState<T>;
};

function collectPairs<T extends SyncRowBase>(
  type: SyncEntityType,
  localRows: T[],
  remoteRows: T[],
  localTombs: SyncTombstone[],
  remoteTombs: SyncTombstone[],
  workId: string,
): EntityPair<T>[] {
  const localRowMap = new Map(localRows.map((r) => [r.id, r]));
  const remoteRowMap = new Map(remoteRows.map((r) => [r.id, r]));
  const localTombMap = new Map(
    localTombs.filter((t) => t.entityType === type).map((t) => [t.entityId, t]),
  );
  const remoteTombMap = new Map(
    remoteTombs.filter((t) => t.entityType === type).map((t) => [t.entityId, t]),
  );
  const ids = new Set<string>([
    ...localRowMap.keys(),
    ...remoteRowMap.keys(),
    ...localTombMap.keys(),
    ...remoteTombMap.keys(),
  ]);
  const out: EntityPair<T>[] = [];
  for (const id of [...ids].sort()) {
    const lr = localRowMap.get(id);
    const rr = remoteRowMap.get(id);
    const lt = localTombMap.get(id);
    const rt = remoteTombMap.get(id);
    out.push({
      id,
      local: lr ? { row: lr } : lt ? { tombstone: lt } : null,
      remote: rr ? { row: rr } : rt ? { tombstone: rt } : null,
    });
  }
  void workId;
  return out;
}

type MergeOutcome<T extends SyncRowBase> = {
  state: EntityState<T>;
  source: "local" | "remote" | "none";
};

function mergeGenericState<T extends SyncRowBase>(
  type: SyncEntityType,
  id: string,
  workId: string,
  local: EntityState<T>,
  remote: EntityState<T>,
  baseline: string | null,
  preferLocalOnTie: boolean,
): MergeOutcome<T> {
  const lh = hashState(type, local as EntityState<SyncRowBase>);
  const rh = hashState(type, remote as EntityState<SyncRowBase>);
  if (lh === null && rh === null) return { state: null, source: "none" };
  if (lh === rh) {
    if (local && "row" in local) return { state: local, source: "local" };
    if (remote && "row" in remote) return { state: remote, source: "remote" };
    return { state: local ?? remote, source: local ? "local" : "remote" };
  }
  if (lh === null) {
    if (baseline !== null && rh === baseline) {
      return { state: { tombstone: makeTombstone(type, id, workId, Date.now()) }, source: "local" };
    }
    if (!remote) return { state: null, source: "remote" };
    return { state: remote, source: "remote" };
  }
  if (rh === null) {
    if (baseline !== null && lh === baseline) {
      return { state: { tombstone: makeTombstone(type, id, workId, Date.now()) }, source: "remote" };
    }
    if (!local) return { state: null, source: "local" };
    return { state: local, source: "local" };
  }
  if (baseline !== null) {
    const lc = lh !== baseline;
    const rc = rh !== baseline;
    if (lc && !rc) return { state: local, source: "local" };
    if (!lc && rc) return { state: remote, source: "remote" };
  }
  const lt = stateTime(local as EntityState<SyncRowBase>);
  const rt = stateTime(remote as EntityState<SyncRowBase>);
  if (lt > rt) return { state: local, source: "local" };
  if (rt > lt) return { state: remote, source: "remote" };
  return preferLocalOnTie
    ? { state: local, source: "local" }
    : { state: remote, source: "remote" };
}

/* ------------------------------------------------------------------ */
/* 章节冲突与合并                                                        */
/* ------------------------------------------------------------------ */

export type ConflictChoice = "local" | "remote" | "both";

export type ChapterConflict = {
  chapterId: string;
  workId: string;
  workTitle: string;
  kind: "edit-edit" | "active-vs-deleted";
  local: SyncChapter | null;
  remote: SyncChapter | null;
  localDeleted: boolean;
  remoteDeleted: boolean;
  localUpdatedAt: number;
  remoteUpdatedAt: number;
  localWordCount: number;
  remoteWordCount: number;
  localExcerpt: string;
  remoteExcerpt: string;
  defaultChoice: ConflictChoice;
};

type ChapterRawOutcome = {
  state: EntityState<SyncChapter>;
  source: "local" | "remote" | "none";
  conflict?: {
    kind: "edit-edit" | "active-vs-deleted";
    defaultChoice: ConflictChoice;
  };
};

function mergeChapterRaw(
  local: EntityState<SyncChapter>,
  remote: EntityState<SyncChapter>,
  baseline: string | null,
): ChapterRawOutcome {
  const lh = hashState("chapter", local as EntityState<SyncRowBase>);
  const rh = hashState("chapter", remote as EntityState<SyncRowBase>);
  if (lh === null && rh === null) return { state: null, source: "none" };
  if (lh === rh) {
    if (local && "row" in local) return { state: local, source: "local" };
    if (remote && "row" in remote) return { state: remote, source: "remote" };
    return { state: local ?? remote, source: local ? "local" : "remote" };
  }
  if (lh === null) {
    if (baseline !== null && rh === baseline) {
      return { state: null, source: "local" };
    }
    return { state: remote, source: "remote" };
  }
  if (rh === null) {
    if (baseline !== null && lh === baseline) {
      return { state: null, source: "remote" };
    }
    return { state: local, source: "local" };
  }
  if (baseline !== null) {
    const lc = lh !== baseline;
    const rc = rh !== baseline;
    if (lc && !rc) return { state: local, source: "local" };
    if (!lc && rc) return { state: remote, source: "remote" };
  }
  const lDel = isStateDeleted(local as EntityState<SyncRowBase>);
  const rDel = isStateDeleted(remote as EntityState<SyncRowBase>);
  if (lDel && rDel) {
    // 都是已删除态：软删除行与彻底删除墓碑区分开，彻底删除（或较新的删除）优先。
    const lt = stateTime(local as EntityState<SyncRowBase>);
    const rt = stateTime(remote as EntityState<SyncRowBase>);
    if (lt > rt) return { state: local, source: "local" };
    if (rt > lt) return { state: remote, source: "remote" };
    if (local && "tombstone" in local) return { state: local, source: "local" };
    if (remote && "tombstone" in remote) return { state: remote, source: "remote" };
    return { state: local, source: "local" };
  }
  if (lDel !== rDel) {
    const activeState = lDel ? remote : local;
    const deletedState = lDel ? local : remote;
    if (baseline === null && stateTime(deletedState as EntityState<SyncRowBase>) > stateTime(activeState as EntityState<SyncRowBase>)) {
      // 首次同步：删除时间晚于对端最后编辑，且删除端没有基线，按删除处理。
      return { state: deletedState, source: lDel ? "local" : "remote" };
    }
    return {
      state: activeState,
      source: lDel ? "remote" : "local",
      conflict: { kind: "active-vs-deleted", defaultChoice: lDel ? "remote" : "local" },
    };
  }
  // 双方都是未删除但内容不同（双方都改过，或首次同步两边各自成文）
  return {
    state: local,
    source: "local",
    conflict: { kind: "edit-edit", defaultChoice: "both" },
  };
}

function excerptOf(row: SyncChapter | null, max = 120): string {
  if (!row) return "";
  const raw = (row.plainText || row.content || "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
  return raw.length > max ? raw.slice(0, max) + "…" : raw;
}

function activeRowOf<T extends SyncRowBase>(state: EntityState<T>): T | null {
  if (!state || !("row" in state)) return null;
  if (rowDeletedAt(state.row) != null) return null;
  return state.row;
}

/* ------------------------------------------------------------------ */
/* 作品级合并                                                            */
/* ------------------------------------------------------------------ */

function workMetaOf(work: SyncWork): SyncWorkMeta {
  return {
    id: work.id,
    title: work.title,
    intro: work.intro,
    genres: work.genres,
    coverImage: work.coverImage ?? "",
    createdAt: work.createdAt,
    updatedAt: work.updatedAt,
    deletedAt: work.deletedAt,
  };
}

function scopedTombstones(pkg: SyncPackage, workId: string): SyncTombstone[] {
  return pkg.tombstones.filter(
    (t) => t.workId === workId || (t.entityType === "work" && t.entityId === workId),
  );
}

function sideTouchedSinceBaseline(side: SyncPackage, workId: string, baselines: BaselineMap): boolean {
  const work = side.works.find((w) => w.id === workId);
  if (!work) return false;
  const check = (type: SyncEntityType, row: SyncRowBase): boolean => {
    const base = baselineOf(baselines, type, row.id);
    return base === null || base !== hashState(type, { row });
  };
  if (check("work", workMetaOf(work))) return true;
  for (const v of work.volumes) if (check("volume", v)) return true;
  for (const c of work.chapters) if (check("chapter", c)) return true;
  for (const a of work.assets) if (check("asset", a)) return true;
  for (const o of work.outlineNodes) if (check("outline", o)) return true;
  for (const f of work.foreshadowings) if (check("foreshadowing", f)) return true;
  for (const i of work.inspirations) if (check("inspiration", i)) return true;
  return false;
}

type WorkMergeOptions = {
  localPkg: SyncPackage;
  remotePkg: SyncPackage;
  workId: string;
  baselines: BaselineMap;
  choices: Record<string, ConflictChoice>;
  createConflictCopies: boolean;
  preferLocalOnTie: boolean;
  now: number;
};

type WorkMergeResult = {
  work: SyncWork | null;
  tombstones: SyncTombstone[];
  conflicts: ChapterConflict[];
  notes: string[];
  movedGlobal: SyncInspiration[];
};

function resolveStateAsOutcome<T extends SyncRowBase>(
  type: SyncEntityType,
  id: string,
  workId: string,
  state: EntityState<T>,
  now: number,
): { row: T | null; tombstone: SyncTombstone | null } {
  if (!state) return { row: null, tombstone: makeTombstone(type, id, workId, now) };
  if ("row" in state) return { row: state.row, tombstone: null };
  return { row: null, tombstone: state.tombstone };
}

function mergeWork(options: WorkMergeOptions): WorkMergeResult {
  const { localPkg, remotePkg, workId, baselines, choices, createConflictCopies, preferLocalOnTie, now } = options;
  const localWork = localPkg.works.find((w) => w.id === workId) ?? null;
  const remoteWork = remotePkg.works.find((w) => w.id === workId) ?? null;
  const localScopedTombs = scopedTombstones(localPkg, workId);
  const remoteScopedTombs = scopedTombstones(remotePkg, workId);
  const allScopedTombs = dedupeTombstones([...localScopedTombs, ...remoteScopedTombs]);

  const localWorkTomb = localScopedTombs.find((t) => t.entityType === "work" && t.entityId === workId) ?? null;
  const remoteWorkTomb = remoteScopedTombs.find((t) => t.entityType === "work" && t.entityId === workId) ?? null;
  const localWorkState: EntityState<SyncWorkMeta> = localWork
    ? { row: workMetaOf(localWork) }
    : localWorkTomb
      ? { tombstone: localWorkTomb }
      : null;
  const remoteWorkState: EntityState<SyncWorkMeta> = remoteWork
    ? { row: workMetaOf(remoteWork) }
    : remoteWorkTomb
      ? { tombstone: remoteWorkTomb }
      : null;

  if (!localWorkState && !remoteWorkState) {
    return { work: null, tombstones: allScopedTombs, conflicts: [], notes: [], movedGlobal: [] };
  }

  const notes: string[] = [];
  const workOutcome = mergeGenericState<SyncWorkMeta>(
    "work",
    workId,
    workId,
    localWorkState,
    remoteWorkState,
    baselineOf(baselines, "work", workId),
    preferLocalOnTie,
  );

  // 保护：一端删除作品（含彻底删除），另一端仍有本地未同步的修改时，保留有修改的一端。
  if (isStateDeleted(workOutcome.state as EntityState<SyncRowBase>)) {
    const localDeleted = isStateDeleted(localWorkState as EntityState<SyncRowBase>);
    const remoteDeleted = isStateDeleted(remoteWorkState as EntityState<SyncRowBase>);
    if (localDeleted !== remoteDeleted) {
      const activeSide = localDeleted ? remotePkg : localPkg;
      const activeState = localDeleted ? remoteWorkState : localWorkState;
      const activeRow = activeState && "row" in activeState ? activeState.row : null;
      if (activeRow && activeRow.deletedAt == null && sideTouchedSinceBaseline(activeSide, workId, baselines)) {
        workOutcome.state = { row: activeRow };
        notes.push(
          localDeleted
            ? "本机已删除该作品，但对方仍有未同步的修改，已保留对方内容。"
            : "对方已删除该作品，但本机仍有未同步的修改，已保留本机内容。",
        );
      }
    }
  }

  // 作品彻底删除（墓碑）
  if (!workOutcome.state || "tombstone" in workOutcome.state) {
    const tomb = workOutcome.state && "tombstone" in workOutcome.state ? workOutcome.state.tombstone : makeTombstone("work", workId, "", now);
    const tombstones = dedupeTombstones([...allScopedTombs, tomb]);
    return { work: null, tombstones, conflicts: [], notes, movedGlobal: [] };
  }

  const meta = workOutcome.state.row;
  const workSoftDeleted = meta.deletedAt != null;
  const tombMap = new Map<string, SyncTombstone>();
  for (const t of allScopedTombs) {
    if (t.entityType === "work" && t.entityId === workId) continue;
    tombMap.set(tombstoneKey(t), t);
  }
  // 若最终作品有行，则作品的硬删除墓碑要移除
  tombMap.delete(`work:${workId}`);

  const setTombstone = (type: SyncEntityType, id: string, tombstone: SyncTombstone | null) => {
    const key = `${type}:${id}`;
    if (tombstone) tombMap.set(key, tombstone);
    else tombMap.delete(key);
  };

  const localTombs = localScopedTombs.filter((t) => t.entityType !== "work");
  const remoteTombs = remoteScopedTombs.filter((t) => t.entityType !== "work");

  // 卷
  const volumePairs = collectPairs("volume", localWork?.volumes ?? [], remoteWork?.volumes ?? [], localTombs, remoteTombs, workId);
  const mergedVolumes: SyncVolume[] = [];
  for (const pair of volumePairs) {
    const out = mergeGenericState<SyncVolume>(
      "volume",
      pair.id,
      workId,
      pair.local,
      pair.remote,
      baselineOf(baselines, "volume", pair.id),
      preferLocalOnTie,
    );
    const resolved = resolveStateAsOutcome("volume", pair.id, workId, out.state, now);
    if (resolved.row) mergedVolumes.push(resolved.row);
    if (resolved.tombstone) setTombstone("volume", pair.id, resolved.tombstone);
    else if (resolved.row) setTombstone("volume", pair.id, null);
  }

  // 章节（含冲突处理）
  const conflicts: ChapterConflict[] = [];
  const chapterPairs = collectPairs("chapter", localWork?.chapters ?? [], remoteWork?.chapters ?? [], localTombs, remoteTombs, workId);
  const mergedChapters: SyncChapter[] = [];
  const conflictCopies: SyncChapter[] = [];
  let needsRenumber = false;
  for (const pair of chapterPairs) {
    const raw = mergeChapterRaw(pair.local, pair.remote, baselineOf(baselines, "chapter", pair.id));
    let chosen: EntityState<SyncChapter> = raw.state;
    if (raw.conflict) {
      const localRow = pair.local && "row" in pair.local ? pair.local.row : null;
      const remoteRow = pair.remote && "row" in pair.remote ? pair.remote.row : null;
      const conflict: ChapterConflict = {
        chapterId: pair.id,
        workId,
        workTitle: meta.title,
        kind: raw.conflict.kind,
        local: localRow,
        remote: remoteRow,
        localDeleted: isStateDeleted(pair.local as EntityState<SyncRowBase>),
        remoteDeleted: isStateDeleted(pair.remote as EntityState<SyncRowBase>),
        localUpdatedAt: localRow?.updatedAt ?? 0,
        remoteUpdatedAt: remoteRow?.updatedAt ?? 0,
        localWordCount: localRow?.wordCount ?? 0,
        remoteWordCount: remoteRow?.wordCount ?? 0,
        localExcerpt: excerptOf(localRow),
        remoteExcerpt: excerptOf(remoteRow),
        defaultChoice: raw.conflict.defaultChoice,
      };
      conflicts.push(conflict);
      const choice = choices[pair.id] ?? conflict.defaultChoice;
      if (choice === "local") {
        chosen = pair.local;
      } else if (choice === "remote") {
        chosen = pair.remote;
      } else {
        // both
        const localActive = activeRowOf(pair.local);
        const remoteActive = activeRowOf(pair.remote);
        if (createConflictCopies && localActive && remoteActive) {
          chosen = pair.local;
          const peerLabel = remotePkg.deviceName || "另一台设备";
          const copy: SyncChapter = {
            ...remoteActive,
            id: newLocalId(),
            workId,
            volumeId: localActive.volumeId || remoteActive.volumeId,
            title: `${remoteActive.title || "未命名章节"}（来自「${peerLabel}」的冲突副本）`,
            sortOrder: localActive.sortOrder,
            createdAt: now,
            updatedAt: now,
            deletedAt: null,
          };
          conflictCopies.push(copy);
          needsRenumber = true;
        } else if (localActive && remoteActive && !createConflictCopies) {
          chosen = pair.local;
        } else {
          // 一端已删除：默认保留未删除的一端
          chosen = raw.conflict.defaultChoice === "local" ? pair.local : pair.remote;
        }
      }
    }
    const resolved = resolveStateAsOutcome("chapter", pair.id, workId, chosen, now);
    if (resolved.row) mergedChapters.push(resolved.row);
    if (resolved.tombstone) setTombstone("chapter", pair.id, resolved.tombstone);
    else if (resolved.row) setTombstone("chapter", pair.id, null);
  }
  for (const copy of conflictCopies) mergedChapters.push(copy);

  if (needsRenumber) {
    const byVolume = new Map<string, SyncChapter[]>();
    for (const ch of mergedChapters) {
      if (ch.deletedAt != null) continue;
      const arr = byVolume.get(ch.volumeId) ?? [];
      arr.push(ch);
      byVolume.set(ch.volumeId, arr);
    }
    for (const arr of byVolume.values()) {
      arr.sort((a, b) => a.sortOrder - b.sortOrder || a.createdAt - b.createdAt || a.id.localeCompare(b.id));
      arr.forEach((ch, idx) => {
        ch.sortOrder = idx;
      });
    }
  }

  // 资料
  const assetPairs = collectPairs("asset", localWork?.assets ?? [], remoteWork?.assets ?? [], localTombs, remoteTombs, workId);
  const mergedAssets: SyncAsset[] = [];
  for (const pair of assetPairs) {
    const out = mergeGenericState<SyncAsset>(
      "asset",
      pair.id,
      workId,
      pair.local,
      pair.remote,
      baselineOf(baselines, "asset", pair.id),
      preferLocalOnTie,
    );
    const resolved = resolveStateAsOutcome("asset", pair.id, workId, out.state, now);
    if (resolved.row) mergedAssets.push(resolved.row);
    if (resolved.tombstone) setTombstone("asset", pair.id, resolved.tombstone);
    else if (resolved.row) setTombstone("asset", pair.id, null);
  }

  // 章节最终 id 集合（含回收站中的章节行）
  const mergedChapterIds = new Set(mergedChapters.map((c) => c.id));

  // 大纲节点
  const outlinePairs = collectPairs("outline", localWork?.outlineNodes ?? [], remoteWork?.outlineNodes ?? [], localTombs, remoteTombs, workId);
  const mergedOutline: SyncOutlineNode[] = [];
  for (const pair of outlinePairs) {
    const out = mergeGenericState<SyncOutlineNode>(
      "outline",
      pair.id,
      workId,
      pair.local,
      pair.remote,
      baselineOf(baselines, "outline", pair.id),
      preferLocalOnTie,
    );
    const resolved = resolveStateAsOutcome("outline", pair.id, workId, out.state, now);
    if (resolved.row) {
      const row = resolved.row;
      mergedOutline.push({
        ...row,
        chapterId: row.chapterId && mergedChapterIds.has(row.chapterId) ? row.chapterId : null,
      });
    }
    if (resolved.tombstone) setTombstone("outline", pair.id, resolved.tombstone);
    else if (resolved.row) setTombstone("outline", pair.id, null);
  }

  // 伏笔
  const foreshadowPairs = collectPairs(
    "foreshadowing",
    localWork?.foreshadowings ?? [],
    remoteWork?.foreshadowings ?? [],
    localTombs,
    remoteTombs,
    workId,
  );
  const mergedForeshadowings: SyncForeshadowing[] = [];
  for (const pair of foreshadowPairs) {
    const out = mergeGenericState<SyncForeshadowing>(
      "foreshadowing",
      pair.id,
      workId,
      pair.local,
      pair.remote,
      baselineOf(baselines, "foreshadowing", pair.id),
      preferLocalOnTie,
    );
    const resolved = resolveStateAsOutcome("foreshadowing", pair.id, workId, out.state, now);
    if (resolved.row) {
      const row = resolved.row;
      mergedForeshadowings.push({
        ...row,
        plantChapterId: row.plantChapterId && mergedChapterIds.has(row.plantChapterId) ? row.plantChapterId : null,
        plannedResolveChapterId:
          row.plannedResolveChapterId && mergedChapterIds.has(row.plannedResolveChapterId) ? row.plannedResolveChapterId : null,
        resolveChapterId: row.resolveChapterId && mergedChapterIds.has(row.resolveChapterId) ? row.resolveChapterId : null,
      });
    }
    if (resolved.tombstone) setTombstone("foreshadowing", pair.id, resolved.tombstone);
    else if (resolved.row) setTombstone("foreshadowing", pair.id, null);
  }

  // 作品关联灵感
  const inspirationPairs = collectPairs(
    "inspiration",
    localWork?.inspirations ?? [],
    remoteWork?.inspirations ?? [],
    localTombs,
    remoteTombs,
    workId,
  );
  const mergedWorkInspirations: SyncInspiration[] = [];
  for (const pair of inspirationPairs) {
    const out = mergeGenericState<SyncInspiration>(
      "inspiration",
      pair.id,
      workId,
      pair.local,
      pair.remote,
      baselineOf(baselines, "inspiration", pair.id),
      preferLocalOnTie,
    );
    const resolved = resolveStateAsOutcome("inspiration", pair.id, workId, out.state, now);
    if (resolved.row) mergedWorkInspirations.push({ ...resolved.row, workId });
    if (resolved.tombstone) setTombstone("inspiration", pair.id, resolved.tombstone);
    else if (resolved.row) setTombstone("inspiration", pair.id, null);
  }

  // 保证章节引用的卷一定存在（防止对端卷已删除但章节仍保留导致外键失败）
  const volumeIds = new Set(mergedVolumes.map((v) => v.id));
  for (const ch of mergedChapters) {
    if (volumeIds.has(ch.volumeId)) continue;
    const candidate =
      localWork?.volumes.find((v) => v.id === ch.volumeId) ??
      remoteWork?.volumes.find((v) => v.id === ch.volumeId) ?? {
        id: ch.volumeId,
        workId,
        title: "默认卷",
        sortOrder: 0,
        createdAt: now,
        updatedAt: now,
      };
    mergedVolumes.push(candidate);
    volumeIds.add(candidate.id);
    setTombstone("volume", candidate.id, null);
  }

  const movedGlobal: SyncInspiration[] = [];
  let finalWorkInspirations: SyncInspiration[] = mergedWorkInspirations;
  if (workSoftDeleted) {
    const originLabel = meta.title ? `来自《${meta.title}》` : "来自回收站作品";
    for (const insp of mergedWorkInspirations) {
      movedGlobal.push({
        ...insp,
        workId: null,
        originLabel: insp.originLabel || originLabel,
      });
      setTombstone("inspiration", insp.id, null);
      // 从作品级移出后，作品级墓碑不再保留
      tombMap.delete(`inspiration:${insp.id}`);
    }
    finalWorkInspirations = [];
  }

  const work: SyncWork = {
    id: meta.id,
    title: meta.title,
    intro: meta.intro,
    genres: meta.genres,
    createdAt: meta.createdAt,
    updatedAt: meta.updatedAt,
    deletedAt: meta.deletedAt,
    volumes: mergedVolumes,
    chapters: mergedChapters,
    assets: mergedAssets,
    outlineNodes: mergedOutline,
    foreshadowings: mergedForeshadowings,
    inspirations: finalWorkInspirations,
  };

  // 作品自身若行存在，不应保留 work 墓碑（已在上面删除）
  return {
    work,
    tombstones: [...tombMap.values()],
    conflicts,
    notes,
    movedGlobal,
  };
}

/* ------------------------------------------------------------------ */
/* 全局灵感合并                                                          */
/* ------------------------------------------------------------------ */

type GlobalMergeResult = {
  rows: SyncInspiration[];
  tombstones: SyncTombstone[];
};

function mergeGlobalInspirations(
  localPkg: SyncPackage,
  remotePkg: SyncPackage,
  extraRows: SyncInspiration[],
  baselines: BaselineMap,
  preferLocalOnTie: boolean,
  now: number,
): GlobalMergeResult {
  const localTombs = localPkg.tombstones.filter((t) => t.entityType === "inspiration" && t.workId === "");
  const remoteTombs = remotePkg.tombstones.filter((t) => t.entityType === "inspiration" && t.workId === "");
  const pairs = collectPairs(
    "inspiration",
    localPkg.globalInspirations,
    remotePkg.globalInspirations,
    localTombs,
    remoteTombs,
    "",
  );
  const rowsMap = new Map<string, SyncInspiration>();
  const tombMap = new Map<string, SyncTombstone>();
  for (const t of dedupeTombstones([...localTombs, ...remoteTombs])) tombMap.set(tombstoneKey(t), t);

  for (const pair of pairs) {
    const out = mergeGenericState<SyncInspiration>(
      "inspiration",
      pair.id,
      "",
      pair.local,
      pair.remote,
      baselineOf(baselines, "inspiration", pair.id),
      preferLocalOnTie,
    );
    const resolved = resolveStateAsOutcome("inspiration", pair.id, "", out.state, now);
    if (resolved.row) {
      rowsMap.set(pair.id, { ...resolved.row, workId: null });
      tombMap.delete(`inspiration:${pair.id}`);
    } else if (resolved.tombstone) {
      tombMap.set(`inspiration:${pair.id}`, resolved.tombstone);
    }
  }

  for (const extra of extraRows) {
    const existing = rowsMap.get(extra.id);
    const tomb = tombMap.get(`inspiration:${extra.id}`);
    const rowTime = extra.deletedAt != null ? Math.max(extra.updatedAt, extra.deletedAt) : extra.updatedAt;
    if (!existing) {
      if (tomb && tomb.deletedAt > rowTime) continue;
      rowsMap.set(extra.id, { ...extra, workId: null });
      tombMap.delete(`inspiration:${extra.id}`);
      continue;
    }
    const existingTime =
      existing.deletedAt != null ? Math.max(existing.updatedAt, existing.deletedAt) : existing.updatedAt;
    if (rowTime > existingTime || (rowTime === existingTime && preferLocalOnTie)) {
      rowsMap.set(extra.id, { ...extra, workId: null });
    }
    tombMap.delete(`inspiration:${extra.id}`);
  }

  return { rows: [...rowsMap.values()], tombstones: [...tombMap.values()] };
}

/* ------------------------------------------------------------------ */
/* 同步预览                                                              */
/* ------------------------------------------------------------------ */

export type WorkChangeKind =
  | "same"
  | "new-from-remote"
  | "download"
  | "upload"
  | "update"
  | "conflict"
  | "delete-local"
  | "delete-remote"
  | "restore";

export type WorkPreviewItem = {
  workId: string;
  title: string;
  change: WorkChangeKind;
  defaultSelected: boolean;
  localPresent: boolean;
  remotePresent: boolean;
  newChapters: number;
  updatedChapters: number;
  deletedChapters: number;
  conflictChapters: number;
  otherChanges: number;
  notes: string[];
};

export type GlobalInspirationPreview = {
  newFromRemote: number;
  upload: number;
  update: number;
  deletedLocal: number;
  total: number;
};

export type SyncPreview = {
  works: WorkPreviewItem[];
  conflicts: ChapterConflict[];
  globalInspirations: GlobalInspirationPreview;
  remoteDeviceName: string;
  remoteDeviceId: string;
};

function workFingerprints(work: SyncWork | null): string[] {
  if (!work) return [];
  const out: string[] = [];
  out.push("work:" + hashState("work", { row: workMetaOf(work) }));
  for (const v of work.volumes) out.push(`volume:${v.id}:${hashState("volume", { row: v })}`);
  for (const c of work.chapters) out.push(`chapter:${c.id}:${hashState("chapter", { row: c })}`);
  for (const a of work.assets) out.push(`asset:${a.id}:${hashState("asset", { row: a })}`);
  for (const o of work.outlineNodes) out.push(`outline:${o.id}:${hashState("outline", { row: o })}`);
  for (const f of work.foreshadowings) out.push(`foreshadowing:${f.id}:${hashState("foreshadowing", { row: f })}`);
  for (const i of work.inspirations) out.push(`inspiration:${i.id}:${hashState("inspiration", { row: i })}`);
  out.sort();
  return out;
}

function workEqual(a: SyncWork | null, b: SyncWork | null): boolean {
  if (!a || !b) return a === b;
  return canonical(workFingerprints(a)) === canonical(workFingerprints(b));
}

function childChanges(base: SyncWork | null, target: SyncWork | null): { added: number; updated: number; deleted: number; other: number } {
  const activeMap = (work: SyncWork | null) => {
    const map = new Map<string, string>();
    if (!work) return map;
    for (const c of work.chapters) {
      if (c.deletedAt == null) map.set(c.id, hashState("chapter", { row: c }) ?? "");
    }
    return map;
  };
  const bm = activeMap(base);
  const tm = activeMap(target);
  let added = 0;
  let updated = 0;
  let deleted = 0;
  for (const [id, h] of tm) {
    if (!bm.has(id)) added++;
    else if (bm.get(id) !== h) updated++;
  }
  for (const id of bm.keys()) if (!tm.has(id)) deleted++;

  const countEntityDiff = <T extends SyncRowBase>(a: T[], b: T[], type: SyncEntityType): number => {
    const am = new Map<string, string>();
    const bm2 = new Map<string, string>();
    for (const row of a) if (rowDeletedAt(row) == null) am.set(row.id, hashState(type, { row }) ?? "");
    for (const row of b) if (rowDeletedAt(row) == null) bm2.set(row.id, hashState(type, { row }) ?? "");
    let diff = 0;
    for (const [id, h] of bm2) {
      if (!am.has(id) || am.get(id) !== h) diff++;
    }
    for (const id of am.keys()) if (!bm2.has(id)) diff++;
    return diff;
  };
  let other = 0;
  other += countEntityDiff(base?.volumes ?? [], target?.volumes ?? [], "volume");
  other += countEntityDiff(base?.assets ?? [], target?.assets ?? [], "asset");
  other += countEntityDiff(base?.outlineNodes ?? [], target?.outlineNodes ?? [], "outline");
  other += countEntityDiff(base?.foreshadowings ?? [], target?.foreshadowings ?? [], "foreshadowing");
  other += countEntityDiff(base?.inspirations ?? [], target?.inspirations ?? [], "inspiration");
  if (base && target) {
    const bmMeta = workMetaOf(base);
    const tmMeta = workMetaOf(target);
    if (
      bmMeta.title !== tmMeta.title ||
      bmMeta.intro !== tmMeta.intro ||
      canonical(bmMeta.genres) !== canonical(tmMeta.genres) ||
      (bmMeta.coverImage ?? "") !== (tmMeta.coverImage ?? "")
    ) {
      other++;
    }
  }
  return { added, updated, deleted, other };
}

export async function buildSyncPreview(remote: SyncPackage): Promise<SyncPreview> {
  const [local, baselines] = await Promise.all([exportLocalSyncPackage(), loadBaselines()]);
  const preferLocalOnTie = local.deviceId >= remote.deviceId;
  const now = Date.now();
  const workIds = new Set<string>();
  for (const w of local.works) workIds.add(w.id);
  for (const w of remote.works) workIds.add(w.id);
  for (const t of local.tombstones) if (t.entityType === "work") workIds.add(t.entityId);
  for (const t of remote.tombstones) if (t.entityType === "work") workIds.add(t.entityId);

  const works: WorkPreviewItem[] = [];
  const allConflicts: ChapterConflict[] = [];
  const allMovedGlobal: SyncInspiration[] = [];

  for (const workId of [...workIds].sort()) {
    const localWork = local.works.find((w) => w.id === workId) ?? null;
    const remoteWork = remote.works.find((w) => w.id === workId) ?? null;
    if (!localWork && !remoteWork) {
      const localTomb = local.tombstones.some((t) => t.entityType === "work" && t.entityId === workId);
      const remoteTomb = remote.tombstones.some((t) => t.entityType === "work" && t.entityId === workId);
      if (localTomb && remoteTomb) continue;
      if (!localTomb && !remoteTomb) continue;
    }
    const result = mergeWork({
      localPkg: local,
      remotePkg: remote,
      workId,
      baselines,
      choices: {},
      createConflictCopies: false,
      preferLocalOnTie,
      now,
    });
    allMovedGlobal.push(...result.movedGlobal);
    allConflicts.push(...result.conflicts);

    const merged = result.work;
    const localChanged = !workEqual(localWork, merged);
    const remoteChanged = !workEqual(remoteWork, merged);
    if (!localChanged && !remoteChanged) continue;

    const mergedDeleted = !merged || merged.deletedAt != null;
    const remoteActive = !!remoteWork && remoteWork.deletedAt == null;
    const localSoftDeleted = !!localWork && localWork.deletedAt != null;

    let change: WorkChangeKind;
    if (mergedDeleted) {
      if (localWork) change = "delete-local";
      else if (remoteActive) change = "delete-remote";
      else change = "same";
    } else if (!localWork) {
      change = "new-from-remote";
    } else if (localSoftDeleted) {
      change = "restore";
    } else if (result.conflicts.length > 0) {
      change = "conflict";
    } else if (localChanged && remoteChanged) {
      change = "update";
    } else if (localChanged) {
      change = "download";
    } else {
      change = "upload";
    }
    if (change === "same") continue;

    const diffs = childChanges(localWork, merged);
    works.push({
      workId,
      title: merged?.title ?? localWork?.title ?? remoteWork?.title ?? "（已删除作品）",
      change,
      defaultSelected: true,
      localPresent: !!localWork,
      remotePresent: !!remoteWork,
      newChapters: diffs.added,
      updatedChapters: diffs.updated,
      deletedChapters: diffs.deleted,
      conflictChapters: result.conflicts.length,
      otherChanges: diffs.other,
      notes: result.notes,
    });
  }

  // 全局灵感统计
  const globalMerged = mergeGlobalInspirations(local, remote, allMovedGlobal, baselines, preferLocalOnTie, now);
  const localGlobalActive = new Map(
    local.globalInspirations
      .filter((i) => i.deletedAt == null)
      .map((i) => [i.id, hashState("inspiration", { row: i }) ?? ""]),
  );
  const mergedGlobalActive = new Map(
    globalMerged.rows
      .filter((i) => i.deletedAt == null)
      .map((i) => [i.id, hashState("inspiration", { row: i }) ?? ""]),
  );
  const remoteGlobalActive = new Map(
    remote.globalInspirations
      .filter((i) => i.deletedAt == null)
      .map((i) => [i.id, hashState("inspiration", { row: i }) ?? ""]),
  );
  let giNew = 0;
  let giUpload = 0;
  let giUpdate = 0;
  let giDeleted = 0;
  for (const [id, h] of mergedGlobalActive) {
    const lh = localGlobalActive.get(id);
    const rh = remoteGlobalActive.get(id);
    if (!lh) giNew++;
    else if (lh !== h) {
      if (rh && rh !== h) giUpload++; // 本机版本被覆盖，计入上传给对端的变化
      else giUpdate++;
    }
  }
  for (const id of localGlobalActive.keys()) {
    if (!mergedGlobalActive.has(id)) giDeleted++;
  }

  return {
    works,
    conflicts: allConflicts,
    globalInspirations: {
      newFromRemote: giNew,
      upload: giUpload,
      update: giUpdate,
      deletedLocal: giDeleted,
      total: mergedGlobalActive.size,
    },
    remoteDeviceName: remote.deviceName || "另一台设备",
    remoteDeviceId: remote.deviceId,
  };
}

/* ------------------------------------------------------------------ */
/* 生成最终合并包                                                         */
/* ------------------------------------------------------------------ */

export type SyncSummary = {
  selectedWorks: number;
  changedWorks: number;
  newWorks: number;
  deletedWorks: number;
  chaptersAdded: number;
  chaptersUpdated: number;
  chaptersDeleted: number;
  conflictsResolved: number;
  conflictCopiesCreated: number;
  globalInspirationsAdded: number;
  globalInspirationsUpdated: number;
};

export async function buildMergedSyncPackage(input: {
  remote: SyncPackage;
  selectedWorkIds: string[];
  conflictChoices: Record<string, ConflictChoice>;
}): Promise<{ mergedPackage: SyncPackage; summary: SyncSummary }> {
  const [local, baselines, identity] = await Promise.all([
    exportLocalSyncPackage(),
    loadBaselines(),
    loadLanSyncIdentity(),
  ]);
  local.deviceId = identity.deviceId;
  local.deviceName = identity.deviceName;
  const remote = input.remote;
  const preferLocalOnTie = local.deviceId >= remote.deviceId;
  const now = Date.now();
  const selected = new Set(input.selectedWorkIds);
  const mergedWorks: SyncWork[] = [];
  const mergedTombs: SyncTombstone[] = [];
  const movedGlobal: SyncInspiration[] = [];
  const summary: SyncSummary = {
    selectedWorks: selected.size,
    changedWorks: 0,
    newWorks: 0,
    deletedWorks: 0,
    chaptersAdded: 0,
    chaptersUpdated: 0,
    chaptersDeleted: 0,
    conflictsResolved: 0,
    conflictCopiesCreated: 0,
    globalInspirationsAdded: 0,
    globalInspirationsUpdated: 0,
  };

  for (const workId of selected) {
    const localWork = local.works.find((w) => w.id === workId) ?? null;
    const remoteWork = remote.works.find((w) => w.id === workId) ?? null;
    const localTouched = local.tombstones.some((t) => t.workId === workId || (t.entityType === "work" && t.entityId === workId));
    const remoteTouched = remote.tombstones.some((t) => t.workId === workId || (t.entityType === "work" && t.entityId === workId));
    if (!localWork && !remoteWork && !localTouched && !remoteTouched) continue;

    const result = mergeWork({
      localPkg: local,
      remotePkg: remote,
      workId,
      baselines,
      choices: input.conflictChoices,
      createConflictCopies: true,
      preferLocalOnTie,
      now,
    });
    movedGlobal.push(...result.movedGlobal);
    mergedTombs.push(...result.tombstones);
    summary.conflictsResolved += result.conflicts.length;
    for (const c of result.conflicts) {
      const choice = input.conflictChoices[c.chapterId] ?? c.defaultChoice;
      if (choice === "both" && c.local && c.remote && !c.localDeleted && !c.remoteDeleted) {
        summary.conflictCopiesCreated++;
      }
    }

    if (result.work) mergedWorks.push(result.work);
    else if (!localWork) summary.newWorks += 0;

    const merged = result.work;
    if (!workEqual(localWork, merged)) {
      summary.changedWorks++;
      if (!localWork && merged && merged.deletedAt == null) summary.newWorks++;
      if (localWork && localWork.deletedAt == null && (!merged || merged.deletedAt != null)) summary.deletedWorks++;
      const diffs = childChanges(localWork, merged);
      summary.chaptersAdded += diffs.added;
      summary.chaptersUpdated += diffs.updated;
      summary.chaptersDeleted += diffs.deleted;
    }
  }

  const globalMerged = mergeGlobalInspirations(local, remote, movedGlobal, baselines, preferLocalOnTie, now);
  const localGlobalActive = new Map(
    local.globalInspirations
      .filter((i) => i.deletedAt == null)
      .map((i) => [i.id, hashState("inspiration", { row: i }) ?? ""]),
  );
  for (const row of globalMerged.rows) {
    if (row.deletedAt != null) continue;
    const h = hashState("inspiration", { row }) ?? "";
    const old = localGlobalActive.get(row.id);
    if (!old) summary.globalInspirationsAdded++;
    else if (old !== h) summary.globalInspirationsUpdated++;
  }

  const tombstones = dedupeTombstones([...mergedTombs, ...globalMerged.tombstones]).filter((t) => {
    // 只保留已选作品范围与全局灵感范围的墓碑
    if (t.entityType === "inspiration" && t.workId === "") return true;
    return selected.has(t.workId) || (t.entityType === "work" && selected.has(t.entityId));
  });

  const mergedPackage: SyncPackage = {
    format: LAN_SYNC_FORMAT,
    version: LAN_SYNC_VERSION,
    exportedAt: now,
    deviceId: local.deviceId,
    deviceName: local.deviceName,
    works: mergedWorks,
    globalInspirations: globalMerged.rows,
    tombstones,
  };
  return { mergedPackage, summary };
}

/* ------------------------------------------------------------------ */
/* 应用合并包（客户端 / 主机共用）                                        */
/* ------------------------------------------------------------------ */

export type ApplySyncResult = {
  appliedWorks: number;
  snapshotsCreated: number;
  backupWritten: boolean;
  backupSlot: number | null;
  backupMessage: string;
};

type Db = Awaited<ReturnType<typeof getSyncDatabase>>;

async function clearTombstone(db: Db, entityType: string, entityId: string): Promise<void> {
  await db.execute("DELETE FROM sync_tombstones WHERE entity_type = $1 AND entity_id = $2", [entityType, entityId]);
}

async function putTombstone(db: Db, t: SyncTombstone): Promise<void> {
  await db.execute(
    `INSERT INTO sync_tombstones (entity_type, entity_id, work_id, deleted_at)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT(entity_type, entity_id) DO UPDATE SET
       work_id = excluded.work_id,
       deleted_at = excluded.deleted_at`,
    [t.entityType, t.entityId, t.workId, t.deletedAt],
  );
}

async function upsertWorkRow(db: Db, work: SyncWork): Promise<void> {
  await db.execute(
    `INSERT INTO works (id, title, intro, genres, cover_image, last_chapter_id, created_at, updated_at, deleted_at)
     VALUES ($1, $2, $3, $4, $5, NULL, $6, $7, $8)
     ON CONFLICT(id) DO UPDATE SET
       title = excluded.title,
       intro = excluded.intro,
       genres = excluded.genres,
       cover_image = excluded.cover_image,
       created_at = excluded.created_at,
       updated_at = excluded.updated_at,
       deleted_at = excluded.deleted_at`,
    [
      work.id,
      work.title,
      work.intro,
      JSON.stringify(work.genres ?? []),
      work.coverImage ?? "",
      work.createdAt,
      work.updatedAt,
      work.deletedAt,
    ],
  );
}

async function upsertVolumeRow(db: Db, v: SyncVolume): Promise<void> {
  await db.execute(
    `INSERT INTO volumes (id, work_id, title, sort_order, created_at, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6)
     ON CONFLICT(id) DO UPDATE SET
       work_id = excluded.work_id,
       title = excluded.title,
       sort_order = excluded.sort_order,
       created_at = excluded.created_at,
       updated_at = excluded.updated_at`,
    [v.id, v.workId, v.title, v.sortOrder, v.createdAt, v.updatedAt],
  );
}

async function upsertChapterRow(db: Db, c: SyncChapter): Promise<void> {
  await db.execute(
    `INSERT INTO chapters (id, work_id, volume_id, title, content, plain_text, word_count, sort_order, created_at, updated_at, deleted_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
     ON CONFLICT(id) DO UPDATE SET
       work_id = excluded.work_id,
       volume_id = excluded.volume_id,
       title = excluded.title,
       content = excluded.content,
       plain_text = excluded.plain_text,
       word_count = excluded.word_count,
       sort_order = excluded.sort_order,
       created_at = excluded.created_at,
       updated_at = excluded.updated_at,
       deleted_at = excluded.deleted_at`,
    [c.id, c.workId, c.volumeId, c.title, c.content, c.plainText, c.wordCount, c.sortOrder, c.createdAt, c.updatedAt, c.deletedAt],
  );
}

async function upsertAssetRow(db: Db, a: SyncAsset): Promise<void> {
  await db.execute(
    `INSERT INTO work_assets (id, work_id, kind, title, aliases, content, summary, category, meta, source, created_at, updated_at, deleted_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
     ON CONFLICT(id) DO UPDATE SET
       work_id = excluded.work_id,
       kind = excluded.kind,
       title = excluded.title,
       aliases = excluded.aliases,
       content = excluded.content,
       summary = excluded.summary,
       category = excluded.category,
       meta = excluded.meta,
       source = excluded.source,
       created_at = excluded.created_at,
       updated_at = excluded.updated_at,
       deleted_at = excluded.deleted_at`,
    [
      a.id,
      a.workId,
      a.kind,
      a.title,
      JSON.stringify(a.aliases ?? []),
      a.content,
      a.summary,
      a.category,
      JSON.stringify(a.meta ?? {}),
      a.source,
      a.createdAt,
      a.updatedAt,
      a.deletedAt,
    ],
  );
}

async function upsertOutlineRow(db: Db, o: SyncOutlineNode): Promise<void> {
  await db.execute(
    `INSERT INTO outline_nodes (id, work_id, type, parent_id, title, summary, notes, beats, status, chapter_id, character_ids, lore_ids, sort_order, source, created_at, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)
     ON CONFLICT(id) DO UPDATE SET
       work_id = excluded.work_id,
       type = excluded.type,
       parent_id = excluded.parent_id,
       title = excluded.title,
       summary = excluded.summary,
       notes = excluded.notes,
       beats = excluded.beats,
       status = excluded.status,
       chapter_id = excluded.chapter_id,
       character_ids = excluded.character_ids,
       lore_ids = excluded.lore_ids,
       sort_order = excluded.sort_order,
       source = excluded.source,
       created_at = excluded.created_at,
       updated_at = excluded.updated_at`,
    [
      o.id,
      o.workId,
      o.type,
      o.parentId,
      o.title,
      o.summary,
      o.notes,
      JSON.stringify(o.beats ?? []),
      o.status,
      o.chapterId,
      JSON.stringify(o.characterIds ?? []),
      JSON.stringify(o.loreIds ?? []),
      o.sortOrder,
      o.source,
      o.createdAt,
      o.updatedAt,
    ],
  );
}

async function upsertForeshadowingRow(db: Db, f: SyncForeshadowing): Promise<void> {
  await db.execute(
    `INSERT INTO foreshadowings (id, work_id, title, detail, status, plant_chapter_id, planned_resolve_chapter_id, resolve_chapter_id, resolve_note, created_at, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
     ON CONFLICT(id) DO UPDATE SET
       work_id = excluded.work_id,
       title = excluded.title,
       detail = excluded.detail,
       status = excluded.status,
       plant_chapter_id = excluded.plant_chapter_id,
       planned_resolve_chapter_id = excluded.planned_resolve_chapter_id,
       resolve_chapter_id = excluded.resolve_chapter_id,
       resolve_note = excluded.resolve_note,
       created_at = excluded.created_at,
       updated_at = excluded.updated_at`,
    [
      f.id,
      f.workId,
      f.title,
      f.detail,
      f.status,
      f.plantChapterId,
      f.plannedResolveChapterId,
      f.resolveChapterId,
      f.resolveNote,
      f.createdAt,
      f.updatedAt,
    ],
  );
}

async function upsertInspirationRow(db: Db, i: SyncInspiration): Promise<void> {
  await db.execute(
    `INSERT INTO inspirations (id, work_id, origin_label, title, content, tags, status, pinned, linked_outline_id, linked_chapter_id, created_at, updated_at, deleted_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
     ON CONFLICT(id) DO UPDATE SET
       work_id = excluded.work_id,
       origin_label = excluded.origin_label,
       title = excluded.title,
       content = excluded.content,
       tags = excluded.tags,
       status = excluded.status,
       pinned = excluded.pinned,
       linked_outline_id = excluded.linked_outline_id,
       linked_chapter_id = excluded.linked_chapter_id,
       created_at = excluded.created_at,
       updated_at = excluded.updated_at,
       deleted_at = excluded.deleted_at`,
    [
      i.id,
      i.workId,
      i.originLabel,
      i.title,
      i.content,
      JSON.stringify(i.tags ?? []),
      i.status,
      i.pinned ? 1 : 0,
      i.linkedOutlineId,
      i.linkedChapterId,
      i.createdAt,
      i.updatedAt,
      i.deletedAt,
    ],
  );
}

async function deleteWorkRows(db: Db, workId: string): Promise<void> {
  await db.execute("DELETE FROM chapter_snapshots WHERE work_id = $1", [workId]);
  await db.execute("DELETE FROM foreshadowings WHERE work_id = $1", [workId]);
  await db.execute("DELETE FROM outline_nodes WHERE work_id = $1", [workId]);
  await db.execute("DELETE FROM work_assets WHERE work_id = $1", [workId]);
  await db.execute("DELETE FROM inspirations WHERE work_id = $1", [workId]);
  await db.execute("DELETE FROM chapters WHERE work_id = $1", [workId]);
  await db.execute("DELETE FROM volumes WHERE work_id = $1", [workId]);
  await db.execute("DELETE FROM works WHERE id = $1", [workId]);
}

async function writeBaseline(
  db: Db,
  entityType: SyncEntityType,
  entityId: string,
  workId: string,
  hash: string,
  syncedAt: number,
): Promise<void> {
  await db.execute(
    `INSERT INTO sync_baselines (entity_type, entity_id, work_id, base_hash, synced_at)
     VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT(entity_type, entity_id) DO UPDATE SET
       work_id = excluded.work_id,
       base_hash = excluded.base_hash,
       synced_at = excluded.synced_at`,
    [entityType, entityId, workId, hash, syncedAt],
  );
}

export async function applyMergedSyncPackage(input: {
  mergedPackage: SyncPackage;
  selectedWorkIds: string[];
  peerName: string;
}): Promise<ApplySyncResult> {
  if (!isSyncPackage(input.mergedPackage)) throw new Error("同步数据格式不正确");
  const merged = input.mergedPackage;
  const peerName = input.peerName || "另一台设备";

  let backupWritten = false;
  let backupSlot: number | null = null;
  let backupMessage = "";
  try {
    const backup = await runRollingBackup({ force: true });
    backupWritten = !!(backup as { written?: boolean }).written;
    backupSlot = (backup as { slot?: number }).slot ?? null;
    backupMessage = (backup as { message?: string }).message ?? "";
  } catch (err) {
    backupMessage = err instanceof Error ? err.message : String(err);
  }

  const db = await getSyncDatabase();
  const now = Date.now();
  const selected = new Set(input.selectedWorkIds);
  let snapshotsCreated = 0;
  let appliedWorks = 0;

  const tombstoneCache = new Map<string, SyncTombstone>();
  for (const t of merged.tombstones) tombstoneCache.set(tombstoneKey(t), t);
  const findTombstone = (type: SyncEntityType, id: string): SyncTombstone | null =>
    tombstoneCache.get(`${type}:${id}`) ?? null;

  // 1) 全局灵感（先做，保证从回收站作品移出的灵感能脱离 work_id 外键）
  const mergedGlobalIds = new Set(merged.globalInspirations.map((i) => i.id));
  for (const insp of merged.globalInspirations) {
    await upsertInspirationRow(db, { ...insp, workId: null });
    await clearTombstone(db, "inspiration", insp.id);
  }
  const localGlobalRows = await db.select<{ id: string }[]>("SELECT id FROM inspirations WHERE work_id IS NULL");
  for (const row of localGlobalRows) {
    if (!mergedGlobalIds.has(row.id)) {
      await db.execute("DELETE FROM inspirations WHERE id = $1 AND work_id IS NULL", [row.id]);
    }
  }
  const globalTombs = merged.tombstones.filter((t) => t.entityType === "inspiration" && t.workId === "");
  for (const t of globalTombs) {
    if (!mergedGlobalIds.has(t.entityId)) await putTombstone(db, t);
  }
  await db.execute("DELETE FROM sync_baselines WHERE work_id = '' AND entity_type = 'inspiration'");
  for (const insp of merged.globalInspirations) {
    const row: SyncInspiration = { ...insp, workId: null };
    const h = hashState("inspiration", { row });
    if (h) await writeBaseline(db, "inspiration", insp.id, "", h, now);
  }
  for (const t of globalTombs) {
    if (!mergedGlobalIds.has(t.entityId)) await writeBaseline(db, "inspiration", t.entityId, "", PURGED_HASH, now);
  }

  // 2) 逐个作品应用
  for (const workId of selected) {
    const work = merged.works.find((w) => w.id === workId) ?? null;
    appliedWorks++;

    if (!work) {
      // 彻底删除（墓碑）或无数据
      await deleteWorkRows(db, workId);
      await db.execute("DELETE FROM sync_baselines WHERE work_id = $1", [workId]);
      const workTomb = findTombstone("work", workId);
      if (workTomb) {
        await putTombstone(db, { ...workTomb, workId: "" });
        await writeBaseline(db, "work", workId, workId, PURGED_HASH, now);
      }
      const scopedTombs = merged.tombstones.filter(
        (t) => t.workId === workId || (t.entityType === "work" && t.entityId === workId),
      );
      for (const t of scopedTombs) {
        if (t.entityType === "work" && t.entityId === workId) continue;
        await putTombstone(db, t);
        await writeBaseline(db, t.entityType, t.entityId, workId, PURGED_HASH, now);
      }
      continue;
    }

    // 读取本机旧章节用于同步前快照
    const oldChapters = await db.select<RawRow[]>("SELECT * FROM chapters WHERE work_id = $1", [workId]).then((rows) =>
      rows.map(mapChapter),
    );
    const mergedChapterMap = new Map(work.chapters.map((c) => [c.id, c]));
    for (const old of oldChapters) {
      if (old.deletedAt != null) continue;
      const next = mergedChapterMap.get(old.id);
      if (next && next.deletedAt == null && next.content === old.content && next.title === old.title) continue;
      const reason = !next || next.deletedAt != null
        ? `局域网同步前自动保存（与「${peerName}」同步时被删除）`
        : `局域网同步前自动保存（被「${peerName}」的版本覆盖）`;
      try {
        await createChapterSnapshot({
          chapterId: old.id,
          workId,
          chapterTitle: old.title,
          content: old.content,
          plainText: old.plainText,
          wordCount: old.wordCount,
          reason,
        });
        snapshotsCreated++;
      } catch {
        /* 快照失败不阻塞同步 */
      }
    }

    // 作品行
    await upsertWorkRow(db, work);
    await clearTombstone(db, "work", workId);

    // 卷：先 upsert 新卷
    for (const v of work.volumes) {
      await upsertVolumeRow(db, { ...v, workId });
      await clearTombstone(db, "volume", v.id);
    }

    // 章节：先 upsert，再处理消失的章节
    const mergedChapterIds = new Set(work.chapters.map((c) => c.id));
    for (const c of work.chapters) {
      const volumeOk = work.volumes.some((v) => v.id === c.volumeId);
      await upsertChapterRow(db, {
        ...c,
        workId,
        volumeId: volumeOk ? c.volumeId : c.volumeId,
      });
      await clearTombstone(db, "chapter", c.id);
    }
    const localChapterIds = (await db.select<{ id: string }[]>("SELECT id FROM chapters WHERE work_id = $1", [workId])).map(
      (r) => r.id,
    );
    for (const id of localChapterIds) {
      if (mergedChapterIds.has(id)) continue;
      await db.execute("DELETE FROM chapter_snapshots WHERE chapter_id = $1", [id]);
      await db.execute("DELETE FROM chapters WHERE id = $1", [id]);
      const t = findTombstone("chapter", id);
      if (t) await putTombstone(db, t);
      else await putTombstone(db, makeTombstone("chapter", id, workId, now));
    }

    // 删除合并结果中不存在的旧卷（此时引用它们的旧章节已处理）
    const mergedVolumeIds = new Set(work.volumes.map((v) => v.id));
    const localVolumeIds = (await db.select<{ id: string }[]>("SELECT id FROM volumes WHERE work_id = $1", [workId])).map(
      (r) => r.id,
    );
    for (const id of localVolumeIds) {
      if (mergedVolumeIds.has(id)) continue;
      await db.execute("DELETE FROM volumes WHERE id = $1", [id]);
      const t = findTombstone("volume", id);
      if (t) await putTombstone(db, t);
      else await putTombstone(db, makeTombstone("volume", id, workId, now));
    }

    // 资料
    const mergedAssetIds = new Set(work.assets.map((a) => a.id));
    for (const a of work.assets) {
      await upsertAssetRow(db, { ...a, workId });
      await clearTombstone(db, "asset", a.id);
    }
    for (const r of await db.select<{ id: string }[]>("SELECT id FROM work_assets WHERE work_id = $1", [workId])) {
      if (mergedAssetIds.has(r.id)) continue;
      await db.execute("DELETE FROM work_assets WHERE id = $1", [r.id]);
      const t = findTombstone("asset", r.id);
      await putTombstone(db, t ?? makeTombstone("asset", r.id, workId, now));
    }

    // 大纲
    const mergedOutlineIds = new Set(work.outlineNodes.map((o) => o.id));
    for (const o of work.outlineNodes) {
      await upsertOutlineRow(db, {
        ...o,
        workId,
        chapterId: o.chapterId && mergedChapterIds.has(o.chapterId) ? o.chapterId : null,
      });
      await clearTombstone(db, "outline", o.id);
    }
    for (const r of await db.select<{ id: string }[]>("SELECT id FROM outline_nodes WHERE work_id = $1", [workId])) {
      if (mergedOutlineIds.has(r.id)) continue;
      await db.execute("DELETE FROM outline_nodes WHERE id = $1", [r.id]);
      const t = findTombstone("outline", r.id);
      await putTombstone(db, t ?? makeTombstone("outline", r.id, workId, now));
    }

    // 伏笔
    const mergedForeshadowIds = new Set(work.foreshadowings.map((f) => f.id));
    for (const f of work.foreshadowings) {
      await upsertForeshadowingRow(db, {
        ...f,
        workId,
        plantChapterId: f.plantChapterId && mergedChapterIds.has(f.plantChapterId) ? f.plantChapterId : null,
        plannedResolveChapterId:
          f.plannedResolveChapterId && mergedChapterIds.has(f.plannedResolveChapterId) ? f.plannedResolveChapterId : null,
        resolveChapterId: f.resolveChapterId && mergedChapterIds.has(f.resolveChapterId) ? f.resolveChapterId : null,
      });
      await clearTombstone(db, "foreshadowing", f.id);
    }
    for (const r of await db.select<{ id: string }[]>("SELECT id FROM foreshadowings WHERE work_id = $1", [workId])) {
      if (mergedForeshadowIds.has(r.id)) continue;
      await db.execute("DELETE FROM foreshadowings WHERE id = $1", [r.id]);
      const t = findTombstone("foreshadowing", r.id);
      await putTombstone(db, t ?? makeTombstone("foreshadowing", r.id, workId, now));
    }

    // 作品级灵感：先删掉合并结果中不存在的（已移到全局的灵感 work_id 已为 NULL，不会被误删）
    const mergedInspIds = new Set(work.inspirations.map((i) => i.id));
    const localLinked = await db.select<{ id: string }[]>("SELECT id FROM inspirations WHERE work_id = $1", [workId]);
    for (const r of localLinked) {
      if (mergedInspIds.has(r.id)) continue;
      await db.execute("DELETE FROM inspirations WHERE id = $1 AND work_id = $2", [r.id, workId]);
      const t = findTombstone("inspiration", r.id);
      if (t) await putTombstone(db, t);
      else await putTombstone(db, makeTombstone("inspiration", r.id, workId, now));
    }
    for (const insp of work.inspirations) {
      await upsertInspirationRow(db, { ...insp, workId });
      await clearTombstone(db, "inspiration", insp.id);
    }

    // 写入本作品范围内仍需保留的墓碑
    const scopedTombs = merged.tombstones.filter(
      (t) => t.workId === workId || (t.entityType === "work" && t.entityId === workId),
    );
    for (const t of scopedTombs) {
      if (t.entityType === "work" && t.entityId === workId) continue; // 作品行存在
      const rowExists = (() => {
        switch (t.entityType) {
          case "volume":
            return work.volumes.some((x) => x.id === t.entityId);
          case "chapter":
            return work.chapters.some((x) => x.id === t.entityId);
          case "asset":
            return work.assets.some((x) => x.id === t.entityId);
          case "outline":
            return work.outlineNodes.some((x) => x.id === t.entityId);
          case "foreshadowing":
            return work.foreshadowings.some((x) => x.id === t.entityId);
          case "inspiration":
            return work.inspirations.some((x) => x.id === t.entityId);
          default:
            return false;
        }
      })();
      if (!rowExists) await putTombstone(db, t);
    }

    // 基线：整作品范围重建
    await db.execute("DELETE FROM sync_baselines WHERE work_id = $1", [workId]);
    await writeBaseline(db, "work", workId, workId, hashState("work", { row: workMetaOf(work) }) ?? DELETED_HASH, now);
    for (const v of work.volumes) {
      const h = hashState("volume", { row: v });
      if (h) await writeBaseline(db, "volume", v.id, workId, h, now);
    }
    for (const c of work.chapters) {
      const h = hashState("chapter", { row: c });
      if (h) await writeBaseline(db, "chapter", c.id, workId, h, now);
    }
    for (const a of work.assets) {
      const h = hashState("asset", { row: a });
      if (h) await writeBaseline(db, "asset", a.id, workId, h, now);
    }
    for (const o of work.outlineNodes) {
      const h = hashState("outline", { row: o });
      if (h) await writeBaseline(db, "outline", o.id, workId, h, now);
    }
    for (const f of work.foreshadowings) {
      const h = hashState("foreshadowing", { row: f });
      if (h) await writeBaseline(db, "foreshadowing", f.id, workId, h, now);
    }
    for (const i of work.inspirations) {
      const h = hashState("inspiration", { row: i });
      if (h) await writeBaseline(db, "inspiration", i.id, workId, h, now);
    }
    for (const t of scopedTombs) {
      if (t.entityType === "work") continue;
      const rowExists = (() => {
        switch (t.entityType) {
          case "volume":
            return work.volumes.some((x) => x.id === t.entityId);
          case "chapter":
            return work.chapters.some((x) => x.id === t.entityId);
          case "asset":
            return work.assets.some((x) => x.id === t.entityId);
          case "outline":
            return work.outlineNodes.some((x) => x.id === t.entityId);
          case "foreshadowing":
            return work.foreshadowings.some((x) => x.id === t.entityId);
          case "inspiration":
            return work.inspirations.some((x) => x.id === t.entityId);
          default:
            return false;
        }
      })();
      if (!rowExists) await writeBaseline(db, t.entityType, t.entityId, workId, PURGED_HASH, now);
    }
  }

  return {
    appliedWorks,
    snapshotsCreated,
    backupWritten,
    backupSlot,
    backupMessage,
  };
}