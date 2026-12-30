import type { AssetKind, OutlineNode, WorkAsset } from "./db";

export const CHARACTER_ROLES = ["主角", "重要配角", "普通配角", "反派", "龙套", "其他"];

export const LORE_CATEGORIES = [
  "地理地点",
  "历史",
  "势力 / 宗门",
  "力量体系 / 规则",
  "物品 / 功法",
  "种族 / 生物",
  "其他",
];

export type AssetFieldDef = {
  key: string;
  label: string;
  placeholder: string;
  multiline?: boolean;
};

export const CHARACTER_FIELDS: AssetFieldDef[] = [
  { key: "identity", label: "身份 / 阵营", placeholder: "写清身份、所属势力或阵营，以及目前的处境" },
  { key: "personality", label: "性格", placeholder: "用几个关键词或短句概括性格特点、习惯与在意的事", multiline: true },
  { key: "appearance", label: "外貌 / 标志", placeholder: "外貌特征、常穿服饰、容易辨认的标志或气质" },
  { key: "background", label: "背景经历", placeholder: "出身、过去发生过什么", multiline: true },
  { key: "motivation", label: "动机 / 目标", placeholder: "他现在最想做成什么、怕失去什么", multiline: true },
  { key: "ability", label: "能力 / 弱点", placeholder: "功法、特长、克制与弱点" },
  { key: "status", label: "当前状态", placeholder: "当前处境、伤势、所在地或正在做的事" },
  { key: "relations", label: "人物关系", placeholder: "每行一条，写明两人关系与态度，如「师徒」「对手」「互相试探的盟友」", multiline: true },
];

export const LORE_FIELDS: AssetFieldDef[] = [
  {
    key: "keyPoints",
    label: "核心规则 / 要点",
    placeholder: "用短句或换行写清关键规则、限制、禁忌、代价",
    multiline: true,
  },
  {
    key: "history",
    label: "背景 / 起源",
    placeholder: "它怎么来的、经历过什么变化",
    multiline: true,
  },
];

export function assetCategory(asset: WorkAsset): string {
  if (asset.category.trim()) return asset.category.trim();
  if (asset.kind === "character") return "其他";
  if (asset.kind === "lore") return "其他";
  return "";
}

/** 给作者看的可读文本，也作为 AI 参考的正文（保留旧资料 content 兼容）。 */
export function assetAiText(asset: WorkAsset): string {
  const lines: string[] = [];
  if (asset.summary.trim()) lines.push(asset.summary.trim());
  const defs = asset.kind === "character" ? CHARACTER_FIELDS : asset.kind === "lore" ? LORE_FIELDS : [];
  for (const def of defs) {
    const value = (asset.meta[def.key] ?? "").trim();
    if (value) lines.push(`${def.label}：${value}`);
  }
  const contentText = asset.content.trim();
  if (contentText && contentText !== asset.summary.trim()) {
    if (lines.length) lines.push(`备注：${contentText}`);
    else lines.push(contentText);
  }
  if (!lines.length) return "（暂无补充）";
  return lines.join("\n");
}

/** 从旧版纯文本资料里提取一个简短摘要，避免列表里整段铺开。 */
export function deriveSummaryFromContent(content: string): string {
  const first = content
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find(Boolean);
  if (!first) return "";
  return first.length > 72 ? `${first.slice(0, 72)}…` : first;
}

export type NamingAssetTarget = {
  kind: AssetKind;
  category: string;
};

/** AI 起名的类别 → 作品中心的结构化分类。 */
export function namingAssetTarget(categoryId: string, customCategory = ""): NamingAssetTarget {
  switch (categoryId) {
    case "character":
      return { kind: "character", category: "其他" };
    case "place":
      return { kind: "lore", category: "地理地点" };
    case "sect":
      return { kind: "lore", category: "势力 / 宗门" };
    case "weapon":
      return { kind: "lore", category: "物品 / 功法" };
    case "skill":
      return { kind: "lore", category: "力量体系 / 规则" };
    case "pill":
      return { kind: "lore", category: "物品 / 功法" };
    case "treasure":
      return { kind: "lore", category: "物品 / 功法" };
    default:
      return { kind: "lore", category: customCategory.trim() || "其他" };
  }
}

export const OUTLINE_STATUS_LABEL: Record<string, string> = {
  planned: "待写",
  writing: "写作中",
  done: "已完成",
  note: "自由记录",
};

export type OutlineSections = {
  premise: OutlineNode | null;
  volumes: { volume: OutlineNode; chapters: OutlineNode[] }[];
  looseChapters: OutlineNode[];
  notes: OutlineNode[];
};

export function groupOutlineNodes(nodes: OutlineNode[]): OutlineSections {
  const premise = nodes.find((n) => n.type === "premise") ?? null;
  const volumes = nodes
    .filter((n) => n.type === "volume")
    .sort((a, b) => a.sortOrder - b.sortOrder || a.createdAt - b.createdAt);
  const volumeIds = new Set(volumes.map((v) => v.id));
  const chapterNodes = nodes
    .filter((n) => n.type === "chapter")
    .sort((a, b) => a.sortOrder - b.sortOrder || a.createdAt - b.createdAt);
  const byParent = new Map<string, OutlineNode[]>();
  for (const v of volumes) byParent.set(v.id, []);
  const looseChapters: OutlineNode[] = [];
  for (const n of chapterNodes) {
    if (n.parentId && volumeIds.has(n.parentId)) {
      byParent.get(n.parentId)?.push(n);
    } else {
      looseChapters.push(n);
    }
  }
  return {
    premise,
    volumes: volumes.map((volume) => ({ volume, chapters: byParent.get(volume.id) ?? [] })),
    looseChapters,
    notes: nodes
      .filter((n) => n.type === "note")
      .sort((a, b) => b.updatedAt - a.updatedAt),
  };
}

export function nextOutlineSort(nodes: OutlineNode[], type: OutlineNode["type"], parentId: string | null): number {
  const siblings = nodes.filter((n) => n.type === type && (n.parentId ?? null) === (parentId ?? null));
  if (!siblings.length) return 0;
  return Math.max(...siblings.map((n) => n.sortOrder)) + 1;
}