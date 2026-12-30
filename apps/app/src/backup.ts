import {
  exportBackupData,
  importBackupData,
  type BackupAiSessionData,
  type BackupAssetData,
  type BackupFileData,
  type BackupForeshadowingData,
  type BackupInspirationData,
  type BackupOutlineNodeData,
  type BackupWorkData,
  type ImportBackupResult,
} from "./db";
import { invoke } from "@tauri-apps/api/core";
import {
  hasSavedModelSettings,
  loadModelSettings,
  normalizeModelSettings,
  restoreModelSettingsBackup,
  type ModelSettings,
  type RestoreModelBackupResult,
} from "./modelConfig";
import {
  hasSavedPromptLibrary,
  loadPromptLibrary,
  restorePromptLibraryBackup,
  type PromptItem,
  type RestorePromptBackupResult,
} from "./promptLibrary";
import {
  exportStylePreferences,
  hasSavedStylePreferences,
  restoreStylePreferencesBackup,
  type RestoreStyleBackupResult,
  type StylePrefsSnapshot,
} from "./stylePreferences";

type AndroidBackupBridge = {
  exportBackup?: (filename: string, content: string) => string;
  exportFile?: (filename: string, content: string, mime: string) => string;
  pickBackup?: () => void;
};

declare global {
  interface Window {
    AndroidBackup?: AndroidBackupBridge;
    __nwBackupPicked?: (text: string) => void;
  }
}

let pendingPick: ((text: string) => void) | null = null;

function getBridge(): AndroidBackupBridge | undefined {
  return window.AndroidBackup;
}

export function makeBackupFilename(date = new Date()): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `novel-workbench-backup-${date.getFullYear()}${p(date.getMonth() + 1)}${p(
    date.getDate(),
  )}-${p(date.getHours())}${p(date.getMinutes())}.json`;
}

export type ParsedBackup =
  | { file: BackupFileData; error?: undefined }
  | { file?: undefined; error: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const ASSET_KINDS = ["character", "lore", "outline", "style"];

function normalizeAssets(raw: unknown, workId: string): BackupAssetData[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((a) => {
    if (!isRecord(a) || typeof a.id !== "string" || !a.id) return [];
    const kind =
      typeof a.kind === "string" && ASSET_KINDS.includes(a.kind) ? a.kind : "character";
    const aliases = Array.isArray(a.aliases)
      ? a.aliases.filter((x): x is string => typeof x === "string" && x.trim().length > 0)
      : [];
    const meta: Record<string, string> = {};
    if (isRecord(a.meta)) {
      for (const [k, v] of Object.entries(a.meta)) {
        if (typeof v === "string") meta[k] = v;
      }
    }
    return [
      {
        id: a.id,
        workId,
        kind: kind as BackupAssetData["kind"],
        title: typeof a.title === "string" ? a.title : "",
        aliases,
        content: typeof a.content === "string" ? a.content : "",
        summary: typeof a.summary === "string" ? a.summary : "",
        category: typeof a.category === "string" ? a.category : "",
        meta,
        source: typeof a.source === "string" && a.source ? a.source : "manual",
        createdAt: Number(a.createdAt) || 0,
        updatedAt: Number(a.updatedAt) || 0,
      },
    ];
  });
}

function normalizeStringArray(raw: unknown): string[] {
  return Array.isArray(raw)
    ? Array.from(new Set(raw.filter((x): x is string => typeof x === "string" && x.trim().length > 0).map((x) => x.trim())))
    : [];
}

function normalizeOutlineNodes(raw: unknown, workId: string): BackupOutlineNodeData[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((n) => {
    if (!isRecord(n) || typeof n.id !== "string" || !n.id) return [];
    const type = n.type === "premise" || n.type === "volume" || n.type === "chapter" || n.type === "note" ? n.type : "chapter";
    const status = n.status === "planned" || n.status === "writing" || n.status === "done" || n.status === "note" ? n.status : "planned";
    return [
      {
        id: n.id,
        workId,
        type,
        parentId: typeof n.parentId === "string" && n.parentId ? n.parentId : null,
        title: typeof n.title === "string" ? n.title : "",
        summary: typeof n.summary === "string" ? n.summary : "",
        notes: typeof n.notes === "string" ? n.notes : "",
        beats: normalizeStringArray(n.beats),
        status,
        chapterId: typeof n.chapterId === "string" && n.chapterId ? n.chapterId : null,
        characterIds: normalizeStringArray(n.characterIds),
        loreIds: normalizeStringArray(n.loreIds),
        sortOrder: Number(n.sortOrder) || 0,
        source: typeof n.source === "string" && n.source ? n.source : "manual",
        createdAt: Number(n.createdAt) || 0,
        updatedAt: Number(n.updatedAt) || 0,
      },
    ];
  });
}

function normalizeForeshadowings(raw: unknown, workId: string): BackupForeshadowingData[] {
  if (!Array.isArray(raw)) return [];
  const ref = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);
  return raw.flatMap((item) => {
    if (!isRecord(item) || typeof item.id !== "string" || !item.id) return [];
    const title = typeof item.title === "string" ? item.title.trim() : "";
    if (!title) return [];
    const status =
      item.status === "planted" || item.status === "resolved" || item.status === "abandoned"
        ? item.status
        : "planned";
    return [
      {
        id: item.id,
        workId,
        title,
        detail: typeof item.detail === "string" ? item.detail : "",
        status,
        plantChapterId: ref(item.plantChapterId),
        plannedResolveChapterId: ref(item.plannedResolveChapterId),
        resolveChapterId: status === "resolved" ? ref(item.resolveChapterId) : null,
        resolveNote: status === "resolved" && typeof item.resolveNote === "string" ? item.resolveNote : "",
        createdAt: Number(item.createdAt) || 0,
        updatedAt: Number(item.updatedAt) || 0,
      },
    ];
  });
}

function normalizeInspirations(raw: unknown): BackupInspirationData[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((item) => {
    if (!isRecord(item) || typeof item.id !== "string" || !item.id) return [];
    const content = typeof item.content === "string" ? item.content : "";
    if (!content.trim()) return [];
    const status = item.status === "used" || item.status === "archived" ? item.status : "inbox";
    return [
      {
        id: item.id,
        workId: typeof item.workId === "string" && item.workId ? item.workId : null,
        originLabel: typeof item.originLabel === "string" ? item.originLabel : "",
        title: typeof item.title === "string" ? item.title : "",
        content,
        tags: normalizeStringArray(item.tags),
        status,
        pinned: Boolean(item.pinned),
        linkedOutlineId: typeof item.linkedOutlineId === "string" && item.linkedOutlineId ? item.linkedOutlineId : null,
        linkedChapterId: typeof item.linkedChapterId === "string" && item.linkedChapterId ? item.linkedChapterId : null,
        createdAt: Number(item.createdAt) || 0,
        updatedAt: Number(item.updatedAt) || 0,
      },
    ];
  });
}

function normalizeAiSessions(raw: unknown, workId: string): BackupAiSessionData[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((item) => {
    if (!isRecord(item)) return [];
    if (typeof item.id !== "string" || !item.id) return [];
    if (typeof item.mode !== "string" || !item.mode) return [];
    if (typeof item.state !== "string") return [];
    return [
      {
        id: item.id,
        workId,
        chapterId: typeof item.chapterId === "string" ? item.chapterId : "",
        mode: item.mode,
        state: item.state,
        createdAt: Number(item.createdAt) || 0,
        updatedAt: Number(item.updatedAt) || 0,
      },
    ];
  });
}

function normalizeWork(raw: unknown, index: number): BackupWorkData {
  if (!isRecord(raw)) throw new Error(`第 ${index + 1} 部作品格式错误`);
  if (typeof raw.id !== "string" || !raw.id) throw new Error(`第 ${index + 1} 部作品缺少 ID`);
  if (typeof raw.title !== "string") throw new Error(`第 ${index + 1} 部作品缺少标题`);
  const genres = Array.isArray(raw.genres)
    ? raw.genres.filter((g): g is string => typeof g === "string")
    : [];
  const coverImage =
    typeof raw.coverImage === "string" &&
    raw.coverImage.startsWith("data:image/") &&
    raw.coverImage.length <= 2_000_000
      ? raw.coverImage
      : "";

  const volumes = (Array.isArray(raw.volumes) ? raw.volumes : []).flatMap((v) => {
    if (!isRecord(v) || typeof v.id !== "string" || !v.id) return [];
    return [
      {
        id: v.id,
        workId: raw.id as string,
        title: typeof v.title === "string" ? v.title : "未命名分卷",
        sortOrder: Number(v.sortOrder) || 0,
        createdAt: Number(v.createdAt) || 0,
        updatedAt: Number(v.updatedAt) || 0,
      },
    ];
  });

  const chapters = (Array.isArray(raw.chapters) ? raw.chapters : []).flatMap((c) => {
    if (!isRecord(c) || typeof c.id !== "string" || !c.id) return [];
    return [
      {
        id: c.id,
        workId: raw.id as string,
        volumeId: typeof c.volumeId === "string" ? c.volumeId : "",
        title: typeof c.title === "string" ? c.title : "未命名章节",
        content: typeof c.content === "string" ? c.content : "",
        plainText: typeof c.plainText === "string" ? c.plainText : "",
        wordCount: Number(c.wordCount) || 0,
        sortOrder: Number(c.sortOrder) || 0,
        createdAt: Number(c.createdAt) || 0,
        updatedAt: Number(c.updatedAt) || 0,
      },
    ];
  });

  return {
    id: raw.id,
    title: raw.title,
    intro: typeof raw.intro === "string" ? raw.intro : "",
    genres,
    coverImage,
    lastChapterId: typeof raw.lastChapterId === "string" ? raw.lastChapterId : null,
    createdAt: Number(raw.createdAt) || 0,
    updatedAt: Number(raw.updatedAt) || 0,
    volumes,
    chapters,
    assets: normalizeAssets(raw.assets, raw.id),
    aiSessions: normalizeAiSessions(raw.aiSessions, raw.id),
    outlineNodes: normalizeOutlineNodes(raw.outlineNodes, raw.id),
    foreshadowings: normalizeForeshadowings(raw.foreshadowings, raw.id),
  };
}

function normalizeOptionalPrompts(raw: unknown): PromptItem[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const items = raw.filter(
    (p): p is PromptItem =>
      isRecord(p) && typeof p.id === "string" && Boolean(p.id) && typeof p.instruction === "string",
  );
  return items.length ? items : undefined;
}

function normalizeOptionalStyle(raw: unknown): StylePrefsSnapshot | undefined {
  if (!isRecord(raw) || !Array.isArray(raw.rules)) return undefined;
  const hidden = Array.isArray(raw.hiddenBuiltinIds)
    ? raw.hiddenBuiltinIds.filter((id): id is string => typeof id === "string")
    : [];
  return {
    version: 1,
    rules: raw.rules as unknown as StylePrefsSnapshot["rules"],
    hiddenBuiltinIds: hidden,
  };
}

function containsApiKey(models: ModelSettings | undefined): boolean {
  if (!models) return false;
  return models.profiles.some((p) => p.provider === "openai" && p.openai.apiKey.trim().length > 0);
}

export function parseBackupText(text: string): ParsedBackup {
  const trimmed = text.trim();
  if (!trimmed) return { error: "备份文件为空，无法读取。" };
  let raw: unknown;
  try {
    raw = JSON.parse(trimmed);
  } catch {
    return { error: "文件不是有效的 JSON，可能不是起承的备份文件。" };
  }
  if (!isRecord(raw)) return { error: "备份文件格式不正确。" };
  if (raw.format !== "novel-workbench-backup") {
    return { error: "这不是起承的备份文件。" };
  }
  if (
    raw.schemaVersion !== 1 &&
    raw.schemaVersion !== 2 &&
    raw.schemaVersion !== 3 &&
    raw.schemaVersion !== 4
  ) {
    return { error: "备份文件版本不受支持，请使用当前版本导出的备份。" };
  }
  if (!Array.isArray(raw.works)) return { error: "备份文件中缺少作品列表。" };
  const version = raw.schemaVersion;

  try {
    const works = raw.works.map(normalizeWork);
    if (!works.length && version === 1) return { error: "备份文件中没有作品。" };
    const file: BackupFileData = {
      format: "novel-workbench-backup",
      schemaVersion: version,
      exportedAt: Number(raw.exportedAt) || 0,
      works,
    };
    if (version >= 2) {
      const prompts = normalizeOptionalPrompts(raw.prompts);
      const stylePreferences = normalizeOptionalStyle(raw.stylePreferences);
      const modelSettings = normalizeModelSettings(raw.modelSettings) ?? undefined;
      const inspirations = version >= 3 ? normalizeInspirations(raw.inspirations) : [];
      if (
        !works.length &&
        !prompts &&
        !stylePreferences &&
        !modelSettings &&
        !inspirations.length
      ) {
        return { error: "备份文件中没有任何可导入的内容。" };
      }
      if (prompts) file.prompts = prompts;
      if (stylePreferences) file.stylePreferences = stylePreferences;
      if (modelSettings) file.modelSettings = modelSettings;
      if (version >= 3) file.inspirations = inspirations;
      file.modelApiKeyIncluded =
        typeof raw.modelApiKeyIncluded === "boolean"
          ? raw.modelApiKeyIncluded
          : containsApiKey(modelSettings);
    }
    return { file };
  } catch (err) {
    return { error: err instanceof Error ? err.message : "备份文件内容损坏。" };
  }
}

function browserDownload(filename: string, content: string, mime = "application/json;charset=utf-8"): void {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.style.display = "none";
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

export type ExportBackupOptions = {
  /** 是否把 API Key 明文写入备份文件，默认不包含。 */
  includeApiKey?: boolean;
};

export type ExportBackupOutcome = {
  filename: string;
  works: number;
  chapters: number;
  assets: number;
  promptCount: number;
  customPromptCount: number;
  styleRuleCount: number;
  modelProfileCount: number;
  apiKeyIncluded: boolean;
  location: string;
};

function sanitizeModelSettingsForBackup(
  models: ModelSettings,
  includeApiKey: boolean,
): ModelSettings {
  const cloned = structuredClone(models);
  if (!includeApiKey) {
    for (const profile of cloned.profiles) {
      profile.openai.apiKey = "";
    }
  }
  return cloned;
}

async function buildBackupFileData(includeApiKey: boolean): Promise<{
  data: BackupFileData;
  prompts: PromptItem[];
  stylePreferences: StylePrefsSnapshot;
  modelSettings: ModelSettings;
}> {
  const base = await exportBackupData();
  const prompts = loadPromptLibrary();
  const stylePreferences = exportStylePreferences();
  const modelSettings = sanitizeModelSettingsForBackup(loadModelSettings(), includeApiKey);
  const data: BackupFileData = {
    format: "novel-workbench-backup",
    schemaVersion: 4,
    exportedAt: Date.now(),
    works: base.works,
    inspirations: base.inspirations ?? [],
    prompts,
    stylePreferences,
    modelSettings,
    modelApiKeyIncluded: includeApiKey && containsApiKey(modelSettings),
  };
  return { data, prompts, stylePreferences, modelSettings };
}

export async function exportBackupToFile(
  options: ExportBackupOptions = {},
): Promise<ExportBackupOutcome> {
  const includeApiKey = options.includeApiKey === true;
  const { data, prompts, stylePreferences, modelSettings } = await buildBackupFileData(includeApiKey);
  const filename = makeBackupFilename();
  const content = JSON.stringify(data, null, 2);
  const chapterCount = data.works.reduce((sum, w) => sum + w.chapters.length, 0);
  const assetCount = data.works.reduce((sum, w) => sum + w.assets.length, 0);
  const customPromptCount = prompts.filter((p) => !p.builtin).length;
  const bridge = getBridge();
  const summary = {
    filename,
    works: data.works.length,
    chapters: chapterCount,
    assets: assetCount,
    promptCount: prompts.length,
    customPromptCount,
    styleRuleCount: stylePreferences.rules.length,
    modelProfileCount: modelSettings.profiles.length,
    apiKeyIncluded: data.modelApiKeyIncluded === true,
  };

  if (bridge?.exportBackup) {
    const saved = bridge.exportBackup(filename, content);
    if (!saved) throw new Error("导出失败，请检查存储权限或稍后重试。");
    return { ...summary, location: saved };
  }

  browserDownload(filename, content);
  return { ...summary, location: `浏览器下载：${filename}` };
}

export function pickBackupText(): Promise<string> {
  return new Promise((resolve) => {
    const bridge = getBridge();
    if (bridge?.pickBackup) {
      pendingPick = resolve;
      window.__nwBackupPicked = (text: string) => {
        const handler = pendingPick;
        pendingPick = null;
        handler?.(text);
      };
      try {
        bridge.pickBackup();
      } catch {
        pendingPick = null;
        window.__nwBackupPicked = undefined;
        resolve("");
      }
      return;
    }

    const input = document.createElement("input");
    input.type = "file";
    input.accept = ".json,application/json,text/plain";
    input.style.display = "none";
    input.addEventListener("change", () => {
      const file = input.files?.[0];
      input.remove();
      if (!file) {
        resolve("");
        return;
      }
      file
        .text()
        .then(resolve)
        .catch(() => resolve(""));
    });
    input.addEventListener("cancel", () => {
      input.remove();
      resolve("");
    });
    document.body.appendChild(input);
    input.click();
  });
}

export type BackupRestoreDetails = {
  works: ImportBackupResult;
  prompts?: RestorePromptBackupResult;
  style?: RestoreStyleBackupResult;
  models?: RestoreModelBackupResult;
};

export async function restoreBackupFile(
  file: BackupFileData,
): Promise<BackupRestoreDetails> {
  const works = await importBackupData(file);
  const prompts = file.prompts ? restorePromptLibraryBackup(file.prompts) : undefined;
  const style = file.stylePreferences
    ? restoreStylePreferencesBackup(file.stylePreferences)
    : undefined;
  const models = file.modelSettings
    ? restoreModelSettingsBackup(file.modelSettings)
    : undefined;
  return { works, prompts, style, models };
}

/** 导入预览里提示本机当前是否已有同名设置（决定是直接采用还是合并）。 */
export function backupRestoreModes(): {
  promptsFresh: boolean;
  styleFresh: boolean;
  modelsFresh: boolean;
} {
  return {
    promptsFresh: !hasSavedPromptLibrary(),
    styleFresh: !hasSavedStylePreferences(),
    modelsFresh: !hasSavedModelSettings(),
  };
}

/** 保存一个文本文件（TXT / Markdown 等）；Android 走原生下载目录，浏览器走下载。 */
export async function saveTextFile(
  filename: string,
  content: string,
  mime: string,
): Promise<string> {
  const bridge = getBridge();
  if (bridge?.exportFile) {
    const saved = bridge.exportFile(filename, content, mime);
    if (!saved) throw new Error("导出失败，请检查存储权限或稍后重试。");
    return saved;
  }
  browserDownload(filename, content, mime);
  return `浏览器下载：${filename}`;
}

/* ==================== 自动滚动本地备份 ==================== */

export type RollingBackupMeta = {
  slot: number;
  size: number;
  modifiedAt: number;
};

const ROLLING_META_KEY = "novel-workbench.rolling-backup.v1";
const ROLLING_INTERVAL_MS = 24 * 60 * 60 * 1000;
const ROLLING_SLOTS = 3;

type RollingLocalMeta = { lastAt: number; nextSlot: number };

function hasTauriRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

function readRollingLocalMeta(): RollingLocalMeta {
  try {
    const raw = localStorage.getItem(ROLLING_META_KEY);
    if (!raw) return { lastAt: 0, nextSlot: 1 };
    const parsed = JSON.parse(raw) as Partial<RollingLocalMeta> | null;
    const nextSlot = Number(parsed?.nextSlot);
    return {
      lastAt: Number(parsed?.lastAt) || 0,
      nextSlot: nextSlot >= 1 && nextSlot <= ROLLING_SLOTS ? nextSlot : 1,
    };
  } catch {
    return { lastAt: 0, nextSlot: 1 };
  }
}

function writeRollingLocalMeta(meta: RollingLocalMeta): void {
  try {
    localStorage.setItem(ROLLING_META_KEY, JSON.stringify(meta));
  } catch {
    // 本地元信息写入失败不影响备份文件本身
  }
}

export async function listRollingBackups(): Promise<RollingBackupMeta[]> {
  if (!hasTauriRuntime()) return [];
  try {
    const list = await invoke<RollingBackupMeta[]>("list_rolling_backups");
    return Array.isArray(list) ? list : [];
  } catch (err) {
    console.warn("list rolling backups failed", err);
    return [];
  }
}

export async function readRollingBackup(slot: number): Promise<string> {
  return invoke<string>("read_rolling_backup", { slot });
}

export type RollingBackupResult =
  | { written: true; slot: number }
  | { written: false; reason: "throttled" | "unavailable" | "error"; message?: string };

/** 退出写作页时调用：距上次自动备份满 24 小时才写入，轮换保留最近 3 份（不含 API Key）。 */
export async function runRollingBackup(options: { force?: boolean } = {}): Promise<RollingBackupResult> {
  if (!hasTauriRuntime()) return { written: false, reason: "unavailable" };
  const meta = readRollingLocalMeta();
  const now = Date.now();
  if (!options.force && meta.lastAt && now - meta.lastAt < ROLLING_INTERVAL_MS) {
    return { written: false, reason: "throttled" };
  }
  try {
    const { data } = await buildBackupFileData(false);
    const slot = meta.nextSlot >= 1 && meta.nextSlot <= ROLLING_SLOTS ? meta.nextSlot : 1;
    const content = JSON.stringify(data);
    await invoke<string>("write_rolling_backup", { slot, content });
    writeRollingLocalMeta({
      lastAt: now,
      nextSlot: slot >= ROLLING_SLOTS ? 1 : slot + 1,
    });
    return { written: true, slot };
  } catch (err) {
    console.warn("rolling backup failed", err);
    return { written: false, reason: "error", message: err instanceof Error ? err.message : String(err) };
  }
}

export function rollingBackupIntervalLabel(): string {
  return "24 小时";
}
