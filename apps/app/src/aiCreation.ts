import type { ChatMessage } from "./modelClient";
import type { AssetKind, Foreshadowing, InspirationRecord, OutlineNode, WorkAsset } from "./db";
import { assetAiText } from "./workCenter";
import type { SearchableChapter } from "./editorTools";

export type CreationMode = "idea" | "guide" | "brief" | "naming";

export type CreationReferenceOptions = {
  assets: boolean;
  foreshadowing: boolean;
  prevChapter: boolean;
  currentChapter: boolean;
  styleGuide: boolean;
};

export type ChapterCatalogItem = {
  id: string;
  title: string;
};

export type GuideTurn = {
  role: "assistant" | "user";
  text: string;
  options?: string[];
};

export type NamingCategory =
  | "character"
  | "place"
  | "sect"
  | "weapon"
  | "skill"
  | "pill"
  | "treasure"
  | "custom";

export type NamingItem = {
  name: string;
  meaning: string;
  added?: boolean;
};

export type NamingState = {
  category: NamingCategory;
  customCategory: string;
  styleHint: string;
  avoidChars: string;
  extra: string;
  items: NamingItem[];
  previousNames: string[];
};

export type CreationSessionData = {
  version: 1;
  mode: CreationMode;
  step?: "setup" | "plan" | "chapter" | "guide" | "naming";
  input?: string;
  title?: string;
  targetWords?: number;
  pov?: "auto" | "first" | "third";
  usePlanFirst?: boolean;
  refs?: CreationReferenceOptions;
  planTitle?: string;
  planText?: string;
  resultTitle?: string;
  resultBody?: string;
  followUp?: string;
  guideMessages?: GuideTurn[];
  guidedInput?: string;
  naming?: NamingState;
};

export type CreationSource = {
  workTitle: string;
  workIntro: string;
  genres: string[];
  chapters: SearchableChapter[];
  assets: WorkAsset[];
  styleGuide: string;
  /** 作品中心的大纲节点（schema v4 起） */
  outlineNodes?: OutlineNode[];
  /** 本书的灵感（未关联章节的只做候选，不自动塞入） */
  inspirations?: InspirationRecord[];
  /** 本书伏笔（用于按当前章注入埋设 / 回收提醒） */
  foreshadowings?: Foreshadowing[];
  /** 全书章节顺序（近似目录顺序，用于判断伏笔埋设章相对当前章的先后与显示章节名） */
  chapterCatalog?: ChapterCatalogItem[];
};

export const DEFAULT_TARGET_WORDS = 1500;

export const NAMING_CATEGORIES: {
  id: NamingCategory;
  label: string;
  short: string;
  assetKind: AssetKind;
  hint: string;
}[] = [
  { id: "character", label: "角色名", short: "角色", assetKind: "character", hint: "例如：清冷剑修、话痨少年、隐忍反派" },
  { id: "place", label: "地名", short: "地名", assetKind: "lore", hint: "例如：边陲小城、雪原古战场、浮空仙山" },
  { id: "sect", label: "宗门 / 势力", short: "势力", assetKind: "lore", hint: "例如：正道剑宗、地下商会、没落皇族" },
  { id: "weapon", label: "武器", short: "武器", assetKind: "lore", hint: "例如：残破古剑、带诅咒的匕首" },
  { id: "skill", label: "功法 / 招式", short: "功法", assetKind: "lore", hint: "例如：引雷诀、以伤换命的禁术" },
  { id: "pill", label: "丹药 / 灵草", short: "丹药", assetKind: "lore", hint: "例如：疗伤圣药、会致幻的野草" },
  { id: "treasure", label: "宝物 / 器物", short: "宝物", assetKind: "lore", hint: "例如：能回溯时间的怀表、认主铜镜" },
  { id: "custom", label: "自定义", short: "自定义", assetKind: "lore", hint: "例如：妖兽、节日、民俗、组织职位" },
];

export const DEFAULT_REFS: CreationReferenceOptions = {
  assets: true,
  foreshadowing: true,
  prevChapter: true,
  currentChapter: true,
  styleGuide: true,
};

function cleanFences(raw: string): string {
  return raw
    .replace(/^\s*```[a-zA-Z0-9_-]*\s*/g, "")
    .replace(/```\s*$/g, "")
    .trim();
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function clip(text: string, limit: number): string {
  const t = text.trim();
  if (t.length <= limit) return t;
  return `${t.slice(0, Math.max(0, limit - 1))}…`;
}

function clipTail(text: string, limit: number): string {
  const t = text.trim();
  if (t.length <= limit) return t;
  return `…${t.slice(t.length - Math.max(0, limit - 1))}`;
}

export function htmlToPlainText(html: string): string {
  if (!html || !html.trim()) return "";
  try {
    const doc = new DOMParser().parseFromString(`<body>${html}</body>`, "text/html");
    const blocks = Array.from(doc.body.querySelectorAll("p, h1, h2, h3, h4, h5, h6, pre"));
    if (blocks.length) {
      return blocks
        .map((el) => (el.textContent ?? "").trim())
        .filter(Boolean)
        .join("\n");
    }
    return (doc.body.textContent ?? "").trim();
  } catch {
    return html.replace(/<[^>]+>/g, "").trim();
  }
}

/** 把模型返回的纯文本正文转成段落 HTML，保留首尾空行清理，不插入额外空段。 */
export function textToChapterHtml(text: string): string {
  const normalized = text.replace(/\r\n/g, "\n").trim();
  if (!normalized) return "";
  const paragraphs = normalized
    .split(/\n+/)
    .map((line) => line.trim())
    .filter(Boolean);
  return paragraphs.map((p) => `<p>${escapeHtml(p)}</p>`).join("");
}

function assetScore(asset: WorkAsset, focusText: string): number {
  let score = 0;
  const hay = `${focusText} ${asset.title} ${asset.aliases.join(" ")}`;
  if (asset.title && focusText.includes(asset.title)) score += 5;
  for (const alias of asset.aliases) {
    if (alias && focusText.includes(alias)) score += 3;
  }
  if (asset.kind === "character" && asset.title && hay.includes(asset.title)) score += 1;
  return score;
}

export type BuiltContext = {
  text: string;
  characters: number;
  lore: number;
  outline: number;
  inspiration: number;
  foreshadowing: number;
  style: number;
  hasPrev: boolean;
  hasCurrent: boolean;
  hasStyleGuide: boolean;
  /** 参考内容估算 token（中文约 1 字 ≈ 1.2 token，英文数字约 0.35 token）。 */
  estimatedTokens: number;
  maxChars: number;
  omitted: string[];
};

/** 粗略 token 估算：用于上下文预算警示与裁剪，不依赖具体模型分词器。 */
export function estimateTokens(text: string): number {
  if (!text) return 0;
  let cjk = 0;
  let other = 0;
  for (const ch of text) {
    if (/[\u3400-\u9fff\uf900-\ufaff]/.test(ch)) cjk += 1;
    else other += 1;
  }
  return Math.ceil(cjk * 1.2 + other * 0.35);
}

export type CreationContextOptions = {
  /** 生成章节方案 / 引导问答时不注入行文偏好，避免占用正文创作预算。 */
  includeStyleGuide?: boolean;
  /** 参考资料总字符预算，默认 12000；最终值还受模型上下文窗口与输出预留影响。 */
  maxChars?: number;
};

function outlineContextText(node: OutlineNode): string {
  const pieces: string[] = [];
  if (node.summary.trim()) pieces.push(node.summary.trim());
  if (node.beats.length) pieces.push(node.beats.map((b, i) => `${i + 1}. ${b}`).join("\n"));
  if (node.notes.trim()) pieces.push(node.notes.trim());
  if (!pieces.length) pieces.push("（暂无补充）");
  return clip(pieces.join("\n"), 760);
}

export function buildCreationContext(
  source: CreationSource,
  refs: CreationReferenceOptions,
  focusText = "",
  options: CreationContextOptions = {},
): BuiltContext {
  const maxChars = Math.max(2000, Math.floor(options.maxChars ?? 12000));
  const includeStyleGuide = options.includeStyleGuide !== false;
  const parts: string[] = [];
  const omitted: string[] = [];
  let used = 0;

  const addBlock = (
    label: string,
    block: string,
    trimMode: "head" | "tail" = "head",
  ): boolean => {
    const clean = block.trim();
    if (!clean) return false;
    const gap = parts.length ? 2 : 0;
    if (used + gap + clean.length <= maxChars) {
      parts.push(clean);
      used += gap + clean.length;
      return true;
    }
    const avail = maxChars - used - gap;
    if (avail < 80) {
      omitted.push(label);
      return false;
    }
    const trimmed = trimMode === "tail" ? clipTail(clean, avail) : clip(clean, avail);
    if (!trimmed.trim()) {
      omitted.push(label);
      return false;
    }
    parts.push(trimmed);
    used += gap + trimmed.length;
    omitted.push(`${label}（已按上下文预算截短）`);
    return true;
  };

  const currentIndex = source.chapters.findIndex((c) => c.isCurrent);
  const current = currentIndex >= 0 ? source.chapters[currentIndex] : null;
  const prev = currentIndex > 0 ? source.chapters[currentIndex - 1] : null;
  const currentChapterId = current?.id ?? "";

  let hasCurrent = false;
  let hasPrev = false;
  let characters = 0;
  let lore = 0;
  let outline = 0;
  let inspiration = 0;
  let foreshadowing = 0;
  let style = 0;
  let hasStyleGuide = false;

  const meta: string[] = [];
  if (source.workTitle.trim()) meta.push(`作品：《${source.workTitle.trim()}》`);
  if (source.genres.length) meta.push(`题材：${source.genres.join("、")}`);
  if (source.workIntro.trim()) meta.push(`作品简介：${clip(source.workIntro, 500)}`);
  if (meta.length) addBlock("作品信息", `【作品信息】\n${meta.join("\n")}`);

  if (current) {
    addBlock("当前章节", `【当前章节】\n${current.title || "未命名章节"}`);
  }

  const outlineNodes = source.outlineNodes ?? [];
  const chapterOutline = currentChapterId
    ? outlineNodes.find((n) => n.type === "chapter" && n.chapterId === currentChapterId) ?? null
    : null;
  if (refs.assets && outlineNodes.length) {
    const premise = outlineNodes.find((n) => n.type === "premise") ?? null;
    const volumeNode = chapterOutline?.parentId
      ? outlineNodes.find((n) => n.type === "volume" && n.id === chapterOutline.parentId) ?? null
      : null;
    const extra = outlineNodes
      .filter((n) => n.type === "chapter" && n.id !== chapterOutline?.id && !n.chapterId)
      .sort((a, b) => {
        const aScore = focusText && a.title && focusText.includes(a.title) ? 1 : 0;
        const bScore = focusText && b.title && focusText.includes(b.title) ? 1 : 0;
        return bScore - aScore || b.sortOrder - a.sortOrder;
      })
      .slice(0, 2);
    const picked = [chapterOutline, volumeNode, premise, ...extra].filter(
      (n, i, arr): n is OutlineNode => Boolean(n) && arr.findIndex((x) => x?.id === n?.id) === i,
    );
    if (picked.length) {
      const lines = picked.map((node) => {
        const label = node.type === "premise" ? "总纲" : node.type === "volume" ? "卷大纲" : "章节大纲";
        return `${label}·${node.title}：${outlineContextText(node)}`;
      });
      if (addBlock("作品大纲", `【作品大纲】\n${lines.join("\n")}`, "tail")) {
        outline = picked.length;
      }
    }
  }

  const linkedInspirations = (source.inspirations ?? [])
    .filter((item) => item.status !== "archived")
    .filter(
      (item) =>
        (currentChapterId && item.linkedChapterId === currentChapterId) ||
        (chapterOutline && item.linkedOutlineId === chapterOutline.id),
    )
    .slice(0, 3);

  if (refs.assets && source.assets.length) {
    const linkedCharIds = new Set(chapterOutline?.characterIds ?? []);
    const linkedLoreIds = new Set(chapterOutline?.loreIds ?? []);
    const chars = source.assets
      .filter((a) => a.kind === "character")
      .sort((a, b) => {
        const linked = Number(linkedCharIds.has(b.id)) - Number(linkedCharIds.has(a.id));
        if (linked !== 0) return linked;
        return assetScore(b, focusText) - assetScore(a, focusText);
      })
      .slice(0, 6);
    const lores = source.assets
      .filter((a) => a.kind === "lore")
      .sort((a, b) => Number(linkedLoreIds.has(b.id)) - Number(linkedLoreIds.has(a.id)))
      .slice(0, 5);
    const lines: string[] = [];
    for (const a of chars) {
      const role = a.category && a.category !== "其他" ? `（${a.category}）` : "";
      lines.push(`人物·${a.title}${role}：${clip(assetAiText(a), 360)}`);
    }
    for (const a of lores) {
      const cat = a.category ? `（${a.category}）` : "";
      lines.push(`设定·${a.title}${cat}：${clip(assetAiText(a), 320)}`);
    }
    for (const item of linkedInspirations) {
      lines.push(`灵感·${item.title.trim() || "随手记"}：${clip(item.content.trim(), 300)}`);
    }
    if (lines.length) {
      const accepted = addBlock("人物与设定", `【人物与世界观设定】\n${lines.join("\n")}`, "tail");
      if (accepted) {
        characters = chars.length;
        lore = lores.length;
        inspiration = linkedInspirations.length;
      }
    }
  }

  if (refs.foreshadowing !== false && currentChapterId && (source.foreshadowings?.length ?? 0) > 0) {
    const catalog = (source.chapterCatalog?.length
      ? source.chapterCatalog
      : source.chapters.map((c) => ({ id: c.id, title: c.title }))
    ).map((c) => ({ id: c.id, title: c.title || "未命名章节" }));
    if (!catalog.some((c) => c.id === currentChapterId)) {
      catalog.push({ id: currentChapterId, title: current?.title || "未命名章节" });
    }
    const chapterOrder = new Map(catalog.map((c, i) => [c.id, i]));
    const currentOrder = chapterOrder.get(currentChapterId) ?? 0;
    const chapterLabel = (id: string | null | undefined): string => {
      if (!id) return "未指定章节";
      const idx = chapterOrder.get(id);
      if (idx === undefined) return "未知章节";
      return `第${idx + 1}章《${catalog[idx].title}》`;
    };
    const active = source.foreshadowings ?? [];
    const fmt = (item: Foreshadowing): string => {
      const meta: string[] = [];
      if (item.plantChapterId) meta.push(`埋于${chapterLabel(item.plantChapterId)}`);
      else if (item.status === "planted") meta.push("埋设章未指定");
      if (item.plannedResolveChapterId) meta.push(`计划回收于${chapterLabel(item.plannedResolveChapterId)}`);
      if (item.status === "resolved" && item.resolveChapterId) {
        meta.push(`已于${chapterLabel(item.resolveChapterId)}回收`);
      }
      const extra = meta.length ? `（${meta.join("，")}）` : "";
      const note = item.detail.trim() || item.resolveNote.trim() || "（暂无说明）";
      return `- ${item.title.trim() || "未命名伏笔"}：${clip(note, 90)}${extra}`;
    };

    const used = new Set<string>();
    const needResolve = active
      .filter(
        (f) =>
          (f.status === "planted" && f.plannedResolveChapterId === currentChapterId) ||
          (f.status === "resolved" && f.resolveChapterId === currentChapterId),
      )
      .sort((a, b) => Number(b.status === "planted") - Number(a.status === "planted"));
    const planPlant = active.filter(
      (f) => f.status === "planned" && f.plantChapterId === currentChapterId,
    );
    const plantedHere = active.filter(
      (f) => f.status === "planted" && f.plantChapterId === currentChapterId,
    );
    const priorUnresolved = active.filter((f) => {
      if (f.status !== "planted" || f.plantChapterId === currentChapterId) return false;
      if (!f.plantChapterId) return true;
      const idx = chapterOrder.get(f.plantChapterId);
      return idx !== undefined && idx < currentOrder;
    });

    let included = 0;
    const sectionLines: string[] = [];
    const pushSection = (heading: string, items: Foreshadowing[], cap: number) => {
      if (included >= 8) return;
      const picked: Foreshadowing[] = [];
      for (const item of items) {
        if (picked.length >= cap || included >= 8) break;
        if (used.has(item.id)) continue;
        used.add(item.id);
        picked.push(item);
        included += 1;
      }
      if (picked.length) sectionLines.push(`${heading}\n${picked.map(fmt).join("\n")}`);
    };
    pushSection("需在本章回收：", needResolve, 4);
    pushSection("本章计划埋设：", planPlant, 2);
    pushSection("本章已记录埋设（正文需自然体现线索）：", plantedHere, 2);
    pushSection("前文待回收（可自然呼应，未计划在本章回收的不要提前揭晓）：", priorUnresolved, 3);

    if (sectionLines.length) {
      const block = [
        "【本章伏笔】",
        sectionLines.join("\n"),
        "创作约束：",
        "1. “需在本章回收”的伏笔要在本章安排自然的回收落点，正文中不能只用旁白草草交代。",
        "2. “前文待回收”的只做必要呼应，未计划在本章回收的不要提前揭晓答案。",
        "3. “本章计划埋设”的伏笔要自然融入情节、场景或对话，不要直接点破“这是伏笔”。",
        "4. 不新增与上述伏笔安排冲突的设定或线索。",
      ].join("\n");
      if (addBlock("本章伏笔", block, "head")) foreshadowing = included;
    }
  }

  if (refs.prevChapter && prev) {
    const prevText = htmlToPlainText(prev.content);
    if (prevText) {
      hasPrev = addBlock("上一章结尾", `【上一章结尾】\n${clipTail(prevText, 1200)}`, "tail");
    }
  }

  if (refs.currentChapter && current) {
    const curText = htmlToPlainText(current.content);
    if (curText) {
      hasCurrent = addBlock(
        "当前章已有内容",
        `【当前章已有内容（供参考，避免重复）】\n${clipTail(curText, 1000)}`,
        "tail",
      );
    }
  }

  if (refs.assets) {
    const styles = source.assets.filter((a) => a.kind === "style").slice(0, 2);
    if (styles.length) {
      const lines = styles.map((a) => `文风范例·${a.title}：${clip(a.content || "（暂无补充）", 460)}`);
      if (addBlock("文风范例", `【文风范例】\n${lines.join("\n")}`, "tail")) {
        style = styles.length;
      }
    }
  }

  if (refs.styleGuide && includeStyleGuide && source.styleGuide.trim()) {
    hasStyleGuide = addBlock(
      "行文偏好",
      `【作者行文偏好（写作时必须遵守）】\n${source.styleGuide.trim()}`,
      "tail",
    );
  }

  const text = parts.join("\n\n");
  return {
    text,
    characters,
    lore,
    outline,
    inspiration,
    foreshadowing,
    style,
    hasPrev,
    hasCurrent,
    hasStyleGuide,
    estimatedTokens: estimateTokens(text),
    maxChars,
    omitted,
  };
}

const CREATION_SYSTEM =
  "你是一位成熟的中文小说作者与策划编辑，擅长网络小说与出版物叙事。你会严格使用作者提供的作品资料与要求，不编造无关设定，不输出解释、免责声明或 Markdown 代码块。";

const PLAN_FORMAT = `严格按以下格式输出本章方案，不要输出其他解释：
【章节标题】建议标题
【本章梗概】80–160 字概括本章发生了什么
【出场人物】人物名及其本章作用，用顿号分隔
【情节节点】
1. 第一个节点
2. 第二个节点
3. 第三个节点
4. 第四个节点
【结尾钩子】本章结尾留下的悬念或情绪余韵`;

export type PlanParsed = {
  title: string;
  summary: string;
  characters: string;
  beats: string[];
  hook: string;
  planText: string;
};

const PLAN_SECTION_LABELS = [
  "章节标题",
  "标题",
  "本章梗概",
  "梗概",
  "简介",
  "本章简介",
  "出场人物",
  "人物",
  "情节节点",
  "剧情节点",
  "大纲",
  "节点",
  "结尾钩子",
  "结尾悬念",
  "钩子",
];

function escapeRegExp(raw: string): string {
  return raw.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function matchLabeledLine(line: string, labels: string[]): string | null {
  for (const label of labels) {
    const esc = escapeRegExp(label);
    const bracket = new RegExp(`^[【\\[]\\s*${esc}\\s*[】\\]]\\s*[:：]?\\s*(.*)$`);
    const bm = line.match(bracket);
    if (bm) return bm[1] ?? "";
    const colon = new RegExp(`^${esc}\\s*[:：]\\s*(.*)$`);
    const cm = line.match(colon);
    if (cm) return cm[1] ?? "";
  }
  return null;
}

function isPlanSectionStart(line: string): boolean {
  return matchLabeledLine(line, PLAN_SECTION_LABELS) !== null;
}

function extractLabeledSection(raw: string, labels: string[]): string {
  const lines = raw.split(/\r?\n/);
  const cleaned = lines.map((line) =>
    line
      .replace(/^\s*#{1,4}\s*/, "")
      .replace(/\*\*/g, "")
      .trim(),
  );
  let start = -1;
  let first = "";
  for (let i = 0; i < cleaned.length; i += 1) {
    const matched = matchLabeledLine(cleaned[i], labels);
    if (matched !== null) {
      start = i;
      first = matched;
      break;
    }
  }
  if (start < 0) return "";
  const out = [first].filter(Boolean);
  for (let i = start + 1; i < cleaned.length; i += 1) {
    const line = cleaned[i];
    if (isPlanSectionStart(line)) break;
    out.push(line);
  }
  return out.join("\n").trim();
}

export function parsePlan(raw: string): PlanParsed {
  const text = cleanFences(raw);
  const norm = text.replace(/\*\*/g, "");
  const title = extractLabeledSection(norm, ["章节标题", "标题"]).split("\n")[0]?.trim() ?? "";
  const summary = extractLabeledSection(norm, ["本章梗概", "梗概", "简介", "本章简介"]);
  const characters = extractLabeledSection(norm, ["出场人物", "人物"]).replace(/\n+/g, " ").trim();
  const beatsRaw = extractLabeledSection(norm, ["情节节点", "剧情节点", "大纲", "节点"]);
  const beats = beatsRaw
    .split(/\r?\n/)
    .map((line) => line.replace(/^\s*(?:[-*•]|\d+[.、)])\s*/, "").trim())
    .filter(Boolean);
  const hook = extractLabeledSection(norm, ["结尾钩子", "结尾悬念", "钩子"]);
  const planText = [
    title ? `章节标题：${title}` : "",
    summary ? `本章梗概：${summary}` : "",
    characters ? `出场人物：${characters}` : "",
    beats.length ? `情节节点：\n${beats.map((b, i) => `${i + 1}. ${b}`).join("\n")}` : "",
    hook ? `结尾钩子：${hook}` : "",
  ]
    .filter(Boolean)
    .join("\n");
  return {
    title: clip(title, 40),
    summary,
    characters,
    beats,
    hook,
    planText: planText || norm,
  };
}

export function buildPlanMessages(args: {
  contextText: string;
  sourceLabel: "灵感" | "粗纲" | "引导问答";
  input: string;
  targetWords: number;
  guideTurns?: GuideTurn[];
}): ChatMessage[] {
  const system = `${CREATION_SYSTEM} 现在你要先整理一张可直接用于写正文的章节方案。${PLAN_FORMAT}`;
  let task = "";
  if (args.sourceLabel === "引导问答") {
    const transcript = (args.guideTurns ?? [])
      .map((t) => `${t.role === "assistant" ? "AI" : "作者"}：${t.text}`)
      .join("\n");
    task = `【作者与策划的引导问答记录】\n${transcript}\n\n请把以上问答整理成章节方案，保留作者已经确认的方向与细节。`;
  } else if (args.sourceLabel === "粗纲") {
    task = `【本章剧情粗纲】\n${args.input.trim()}\n\n请把粗纲整理成清晰的章节方案，不要改变剧情走向。`;
  } else {
    task = `【作者的一句话灵感】\n${args.input.trim()}\n\n请把灵感扩展成章节方案；信息不足处只做最小合理补充，不要引入与作品脱节的新设定。`;
  }
  const user = [
    args.contextText.trim(),
    task,
    `【目标篇幅】约 ${args.targetWords} 字`,
  ]
    .filter(Boolean)
    .join("\n\n");
  return [
    { role: "system", content: system },
    { role: "user", content: user },
  ];
}

export function parseGuideReply(raw: string): { question: string; options: string[] } {
  const text = cleanFences(raw).replace(/\*\*/g, "");
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  let question = "";
  const options: string[] = [];
  for (const line of lines) {
    const qMatch = line.match(/^(?:问题|提问|下一个问题)\s*[:：]\s*(.+)$/);
    if (qMatch) {
      question = qMatch[1].trim();
      continue;
    }
    const oMatch = line.match(/^(?:[-*•]|\d+[.、)])\s*(.+)$/);
    if (oMatch) {
      const opt = oMatch[1].replace(/^[「“"']|[」”"']$/g, "").trim();
      if (opt && opt.length <= 32) options.push(opt);
    }
  }
  if (!question) {
    const first = lines.find((l) => !/^选项\s*[:：]?$/.test(l) && !/^(?:[-*•]|\d+[.、)])/.test(l));
    question = (first ?? "").replace(/^问题\s*[:：]\s*/, "").trim();
  }
  return { question, options: options.slice(0, 4) };
}

export function buildGuideQuestionMessages(args: {
  contextText: string;
  turns: GuideTurn[];
}): ChatMessage[] {
  const system = `${CREATION_SYSTEM} 现在你是小说策划编辑，正在一步步引导一位还没想好剧情的作者构思本章。规则：
1. 每次只问一个最关键、最容易回答的问题，问题不超过 50 字。
2. 必须给出 3 个简短选项，每个选项不超过 16 字，不要给选项编号说明。
3. 不要长篇解释，不要一次问多个问题，不要替作者写正文。
4. 严格按以下格式输出：
问题：……
选项：
- ……
- ……
- ……`;
  const transcript = args.turns
    .map((t) => `${t.role === "assistant" ? "AI" : "作者"}：${t.text}`)
    .join("\n");
  const user = [
    args.contextText.trim(),
    `【目前的问答记录】\n${transcript || "（尚未开始）"}`,
    "请根据已有信息，问下一个最关键的问题。",
  ]
    .filter(Boolean)
    .join("\n\n");
  return [
    { role: "system", content: system },
    { role: "user", content: user },
  ];
}

export function makeInitialGuideTurn(source: CreationSource): GuideTurn {
  const hasAssets =
    source.assets.some((a) => a.kind === "character") ||
    Boolean(source.outlineNodes?.some((n) => n.type === "chapter" || n.type === "premise"));
  if (hasAssets) {
    return {
      role: "assistant",
      text: "先定这一章的主线：你最想让这一章围绕哪件事展开？",
      options: ["推进主线冲突", "写人物关系转折", "安排反转或揭秘", "你帮我定"],
    };
  }
  return {
    role: "assistant",
    text: "先定主角和局面：这一章更想写哪种开局？",
    options: ["主角陷入麻烦", "新人物登场", "日常里埋钩子", "你帮我定"],
  };
}

export type ChapterParsed = { title: string; body: string };

export function parseChapterResult(raw: string): ChapterParsed {
  const text = cleanFences(raw).replace(/\r\n/g, "\n");
  let title = "";
  const titleMatch = text.match(
    /(?:^|\n)\s*(?:[【\[]\s*(?:章节标题|标题)\s*[】\]]\s*[:：]?|(?:章节标题|标题)\s*[:：])\s*([^\n]*)/,
  );
  if (titleMatch) title = titleMatch[1].replace(/^[「《“"']|[》」”"']$/g, "").trim();
  let body = text;
  const bodyMarker = text.match(
    /(?:^|\n)\s*(?:[【\[]\s*正文\s*[】\]]\s*[:：]?|正文\s*[:：])\s*\n?/,
  );
  if (bodyMarker && bodyMarker.index !== undefined) {
    body = text.slice(bodyMarker.index + bodyMarker[0].length);
  } else if (titleMatch && titleMatch.index !== undefined) {
    body = text.slice(titleMatch.index + titleMatch[0].length).replace(/^\n+/, "");
  }
  body = body
    .replace(/^\s*(?:[【\[]\s*正文\s*[】\]]\s*[:：]?|正文\s*[:：])\s*\n?/, "")
    .replace(/\n+\s*(?:[【\[]\s*(?:字数|全文完)\s*[】\]]\s*[:：]?|(?:字数|全文完)\s*[:：]).*$/s, "")
    .replace(/\n+\s*[【\[]\s*(?:字数|全文完)\s*[】\]]\s*$/s, "")
    .trim();
  if (!title) {
    const firstLine = body.split("\n")[0]?.trim() ?? "";
    if (/^第[0-9一二三四五六七八九十百千零〇两]+章/.test(firstLine) && firstLine.length <= 42) {
      title = firstLine;
      body = body.split("\n").slice(1).join("\n").trim();
    }
  }
  return { title: clip(title, 40), body: body.trim() };
}

export function buildChapterMessages(args: {
  contextText: string;
  briefText: string;
  title: string;
  targetWords: number;
  pov: "auto" | "first" | "third";
  extraInstruction?: string;
}): ChatMessage[] {
  const system = `${CREATION_SYSTEM} 现在你要根据章节方案写出完整正文。只输出本章内容，不要解释，不要写“好的”等开场白。严格按以下格式输出：
【章节标题】建议标题
【正文】
正文第一段……
正文第二段……`;
  const povText =
    args.pov === "first"
      ? "第一人称（我）"
      : args.pov === "third"
        ? "第三人称（他/她）"
        : "跟随作品既有正文的人称与视角；若没有既有正文，默认第三人称限知视角";
  const user = [
    args.contextText.trim(),
    `【本章方案】\n${args.title ? `章节标题：${args.title}\n` : ""}${args.briefText.trim()}`,
    `【写作要求】
- 目标字数：约 ${args.targetWords} 字，允许上下浮动 15%。
- 人称视角：${povText}。
- 使用自然段落分段，对话独立成段；不要写章节编号、大纲、括号说明或 Markdown 标记。
- 只扩写本章方案，不擅自跳到后续章节，不替作者总结主题。${args.contextText.includes("【本章伏笔】") ? "\n- 严格执行参考中的【本章伏笔】：需在本章回收的自然回收；前文待回收且未计划在本章回收的不要提前揭晓。" : ""}${args.extraInstruction ? `\n- 补充要求：${args.extraInstruction.trim()}` : ""}`,
  ]
    .filter(Boolean)
    .join("\n\n");
  return [
    { role: "system", content: system },
    { role: "user", content: user },
  ];
}

export function buildRevisionMessages(args: {
  contextText: string;
  briefText: string;
  title: string;
  previousBody: string;
  instruction: string;
  targetWords: number;
  pov: "auto" | "first" | "third";
}): ChatMessage[] {
  const system = `${CREATION_SYSTEM} 现在你要根据作者的修改意见重写本章正文。只输出修改后的完整本章，格式仍为：
【章节标题】标题
【正文】
正文……
修改时只改与修改意见相关的段落与句子，其余未被要求改动的段落尽量逐字保留，不要借机整体重写。`;
  const povText =
    args.pov === "first" ? "第一人称" : args.pov === "third" ? "第三人称" : "沿用上一版人称视角";
  const user = [
    args.contextText.trim(),
    `【本章方案】\n${args.title ? `章节标题：${args.title}\n` : ""}${clip(args.briefText, 2600)}`,
    `【上一版正文（完整）】\n${args.previousBody.trim()}`,
    `【作者修改意见】\n${args.instruction.trim()}`,
    `【要求】\n请输出修改后的完整本章，保持目标字数约 ${args.targetWords} 字、${povText}和原有格式，只输出完整结果，不要解释。`,
  ]
    .filter(Boolean)
    .join("\n\n");
  return [
    { role: "system", content: system },
    { role: "user", content: user },
  ];
}

/** 把长正文按段落拆成修订片段，避免长章按意见修改时被硬截断丢结尾。 */
export function splitRevisionChunks(text: string, maxChars = 6000): string[] {
  const limit = Math.max(1200, Math.floor(maxChars));
  const normalized = text.replace(/\r\n/g, "\n").trim();
  if (!normalized) return [];
  const paragraphs = normalized
    .split(/\n+/)
    .map((p) => p.trim())
    .filter(Boolean);
  const pieces: string[] = [];
  for (const para of paragraphs) {
    if (para.length <= limit) {
      pieces.push(para);
      continue;
    }
    const sentences = para.match(/[^。！？!?…]+[。！？!?…]*[”」』"']?/g) ?? [para];
    let buf = "";
    for (const sentence of sentences) {
      if (sentence.length > limit) {
        if (buf) {
          pieces.push(buf);
          buf = "";
        }
        for (let i = 0; i < sentence.length; i += limit) {
          pieces.push(sentence.slice(i, i + limit));
        }
        continue;
      }
      if (buf && buf.length + sentence.length > limit) {
        pieces.push(buf);
        buf = sentence;
      } else {
        buf += sentence;
      }
    }
    if (buf) pieces.push(buf);
  }
  const chunks: string[] = [];
  let current = "";
  for (const piece of pieces) {
    if (current && current.length + piece.length + 1 > limit) {
      chunks.push(current);
      current = piece;
    } else {
      current = current ? `${current}\n${piece}` : piece;
    }
  }
  if (current) chunks.push(current);
  return chunks;
}

export function joinRevisionChunks(chunks: string[]): string {
  return chunks
    .map((c) => cleanFences(c).replace(/\r\n/g, "\n").trim())
    .filter(Boolean)
    .join("\n");
}

export function buildRevisionChunkMessages(args: {
  contextText?: string;
  title: string;
  instruction: string;
  segmentText: string;
  segmentIndex: number;
  segmentTotal: number;
  targetWords: number;
  pov: "auto" | "first" | "third";
}): ChatMessage[] {
  const system = `${CREATION_SYSTEM} 现在你要根据作者修改意见修订这一版章节正文的第 ${args.segmentIndex}/${args.segmentTotal} 段。这是一次分段修订：只输出该段修订后的正文，不要输出章节标题、【正文】标记、说明或前后段内容。只改与修改意见相关的句子，未涉及的句子和段落尽量逐字保留，不要借机整体重写。`;
  const povText =
    args.pov === "first" ? "第一人称" : args.pov === "third" ? "第三人称" : "沿用上一版人称视角";
  const user = [
    args.contextText?.trim() ? clip(args.contextText.trim(), 2200) : "",
    `【章节】${args.title || "未命名章节"}（目标总字数约 ${args.targetWords} 字，${povText}）`,
    `【作者修改意见】\n${args.instruction.trim()}`,
    `【待修订片段（第 ${args.segmentIndex}/${args.segmentTotal} 段）】\n${args.segmentText.trim()}`,
    `【要求】\n只输出这一段修订后的完整正文，保持原有分段、${povText}和情节衔接；涉及前后文呼应的改动要克制，不要新增未要求的情节，不要解释。`,
  ]
    .filter(Boolean)
    .join("\n\n");
  return [
    { role: "system", content: system },
    { role: "user", content: user },
  ];
}

export function buildDraftRepairMessages(args: {
  draftText: string;
  lintSummary: string;
  styleGuide?: string;
}): ChatMessage[] {
  const system = `${CREATION_SYSTEM} 现在你要按作者的行文偏好，对刚写好的章节草稿做一轮定点修正。规则：
1. 只修改“本地复查命中”列出的句子和必要衔接，未命中的段落尽量逐字保留，不要整体重写。
2. 命中项要逐条处理：删改套话、重复句式、均匀段长、重复段首或 AI 腔表达；不要用另一种套话替换。
3. 不改变剧情、人物、视角、段落顺序和目标篇幅。
4. 只输出修正后的完整章节，格式为：
【章节标题】标题
【正文】
正文……`;
  const user = [
    args.styleGuide?.trim() ? `【作者行文偏好】\n${args.styleGuide.trim()}` : "",
    `【本地复查命中】\n${args.lintSummary.trim()}`,
    `【待修正草稿】\n${args.draftText.trim()}`,
    "【要求】\n按命中项逐条修正，其余文字尽量逐字保留；只输出完整章节，不要解释。",
  ]
    .filter(Boolean)
    .join("\n\n");
  return [
    { role: "system", content: system },
    { role: "user", content: user },
  ];
}

export function namingCategoryMeta(id: NamingCategory) {
  return NAMING_CATEGORIES.find((c) => c.id === id) ?? NAMING_CATEGORIES[0];
}

export function buildNamingMessages(args: {
  category: NamingCategory;
  customCategory: string;
  workTitle: string;
  genres: string[];
  styleHint: string;
  avoidChars: string;
  extra: string;
  existingNames: string[];
  previousNames: string[];
  count?: number;
}): ChatMessage[] {
  const meta = namingCategoryMeta(args.category);
  const label = args.category === "custom" ? args.customCategory.trim() || "自定义名称" : meta.label;
  const count = args.count ?? 12;
  const system = `${CREATION_SYSTEM} 现在你是中文小说起名助手，要为作者构思一批有辨识度、朗朗上口、符合题材的名称。不要输出解释或开场白。严格每行一个，格式为：
名称｜一句气质或寓义（30 字内）
不要加序号，不要使用 Markdown 列表，不要使用竖线以外的分隔符。`;
  const user = [
    `【要起的类别】${label}`,
    args.workTitle ? `【作品】《${args.workTitle}》${args.genres.length ? ` 题材：${args.genres.join("、")}` : ""}` : "",
    args.styleHint.trim() ? `【风格 / 气质】${args.styleHint.trim()}` : "",
    args.extra.trim() ? `【补充要求】${args.extra.trim()}` : "",
    args.avoidChars.trim() ? `【尽量避用的字】${args.avoidChars.trim()}` : "",
    args.existingNames.length ? `【作品里已有的名称，不要重复】${args.existingNames.slice(0, 80).join("、")}` : "",
    args.previousNames.length ? `【之前已经生成过的名称，换一批不要重复】${args.previousNames.slice(-40).join("、")}` : "",
    `【数量】${count} 个`,
    "【要求】名称以 2–5 个汉字为主，避免过度生僻字；每个名称的气质感要有区分，不要只换一个字重复堆叠。",
  ]
    .filter(Boolean)
    .join("\n\n");
  return [
    { role: "system", content: system },
    { role: "user", content: user },
  ];
}

export function parseNamingResult(
  raw: string,
  existingNames: string[],
  previousNames: string[],
): NamingItem[] {
  const blocked = new Set(
    [...existingNames, ...previousNames].map((n) => n.replace(/\s+/g, "").toLowerCase()),
  );
  const text = cleanFences(raw).replace(/\*\*/g, "");
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.replace(/^\s*(?:[-*•]|\d+[.、)])\s*/, "").trim())
    .filter(Boolean);
  const out: NamingItem[] = [];
  const seen = new Set<string>();
  for (const line of lines) {
    const parts = line.split(/[｜|]/).map((p) => p.trim());
    if (!parts.length) continue;
    let name = parts[0].replace(/^[「《“"']+|[》」”"']+$/g, "").trim();
    name = name.replace(/^(?:名称|名字)\s*[:：]\s*/, "");
    const meaning = (parts[1] ?? "").replace(/^[「“"']+|[」”"']+$/g, "").trim();
    if (!name || name.length > 24) continue;
    const key = name.replace(/\s+/g, "").toLowerCase();
    if (blocked.has(key) || seen.has(key)) continue;
    seen.add(key);
    out.push({ name, meaning });
    if (out.length >= 20) break;
  }
  return out;
}

export function hasMeaningfulSession(data: CreationSessionData): boolean {
  if (data.mode === "naming") {
    return Boolean(data.naming?.items.length || data.naming?.styleHint.trim() || data.naming?.extra.trim());
  }
  if (data.mode === "guide") {
    return Boolean((data.guideMessages?.length ?? 0) > 1 || data.planText || data.resultBody);
  }
  return Boolean(data.input?.trim() || data.planText || data.resultBody);
}

export function creationModeLabel(mode: CreationMode | string): string {
  switch (mode) {
    case "idea":
      return "灵感成文";
    case "guide":
      return "跟着 AI 想";
    case "brief":
      return "按剧情写章";
    case "naming":
      return "AI 起名";
    default:
      return "AI 创作";
  }
}
