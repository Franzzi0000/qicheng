import type { ChatMessage } from "./modelClient";
import type { AiWritingContext } from "./aiWriting";
import type { AssetKind, WorkAsset } from "./db";
import { DEFAULT_SYSTEM_PROMPT } from "./promptLibrary";
import { formatLintHits, type LintHit } from "./textLint";
import { assetAiText } from "./workCenter";

export type SkillId = "deai2" | "consistency";
export type SkillMode = "rewrite" | "review";

export type SkillDef = {
  id: SkillId;
  name: string;
  tagline: string;
  description: string;
  mode: SkillMode;
};

export const SKILLS: SkillDef[] = [
  {
    id: "deai2",
    name: "去AI味 2.0",
    tagline: "本地检测 + 模型改写 + 复查修正",
    description:
      "先按「行文偏好」在本地标出套话、套路句式、雷人桥段等命中项，再结合人物资料与文风范例改写；改写后自动复查，残留较多时再修一轮。",
    mode: "rewrite",
  },
  {
    id: "consistency",
    name: "设定一致性检查",
    tagline: "对照作品资料检查冲突",
    description:
      "读取作品资料中的人物、设定、大纲，对照选中的正文检查人物状态、称呼、能力、时间线与世界观规则是否冲突，输出问题清单与修改建议，不会直接改正文。",
    mode: "review",
  },
];

export function getSkill(id: SkillId): SkillDef {
  return SKILLS.find((s) => s.id === id) ?? SKILLS[0];
}

export const ASSET_KIND_LABEL: Record<AssetKind, string> = {
  character: "人物",
  lore: "设定",
  outline: "大纲",
  style: "风格",
};

export const ASSET_KIND_ORDER: AssetKind[] = ["character", "lore", "outline", "style"];

export function parseAliasInput(raw: string): string[] {
  return Array.from(
    new Set(
      raw
        .split(/[，,、\n]/)
        .map((s) => s.trim())
        .filter(Boolean),
    ),
  );
}

export type AssetSelection = {
  selected: WorkAsset[];
  matched: boolean;
  fallbackAll: boolean;
  totalChars: number;
};

function assetNames(asset: WorkAsset): string[] {
  return [asset.title, ...asset.aliases]
    .map((n) => n.trim())
    .filter((n) => n.length >= 2 || /[A-Za-z]/.test(n));
}

export function selectAssetsForText(
  assets: WorkAsset[],
  haystack: string,
  options: { includeStyles?: boolean; includeAllIfNone?: boolean; budget?: number } = {},
): AssetSelection {
  const budget = options.budget ?? 5500;
  const text = haystack.trim();
  const matchedItems = assets.filter((asset) =>
    assetNames(asset).some((name) => text.includes(name)),
  );
  const styles = options.includeStyles
    ? assets.filter((a) => a.kind === "style" && !matchedItems.some((m) => m.id === a.id))
    : [];
  let candidates = [...matchedItems, ...styles];
  let fallbackAll = false;
  if (candidates.length === 0 && options.includeAllIfNone && assets.length > 0) {
    fallbackAll = true;
    candidates = [...assets].sort((a, b) => a.kind.localeCompare(b.kind) || b.updatedAt - a.updatedAt);
  }

  const selected: WorkAsset[] = [];
  let totalChars = 0;
  for (const asset of candidates) {
    const content = assetAiText(asset).trim();
    // 空资料也带入标题与别名，便于模型知道设定名称但不过多占预算。
    const clipLen = Math.min(content.length, 1800);
    const pieceLen = clipLen + asset.title.length + 40;
    if (selected.length > 0 && totalChars + pieceLen > budget) continue;
    selected.push(asset);
    totalChars += pieceLen;
  }
  return { selected, matched: matchedItems.length > 0, fallbackAll, totalChars };
}

export function formatAssetsForPrompt(selected: WorkAsset[]): string {
  if (!selected.length) return "";
  const blocks = selected.map((asset) => {
    const alias = asset.aliases.length ? `（别名：${asset.aliases.join("、")}）` : "";
    const content = assetAiText(asset).trim();
    const clipped = content.length > 1800 ? `${content.slice(0, 1800)}…` : content;
    return `【${ASSET_KIND_LABEL[asset.kind]} · ${asset.title}${alias}】\n${clipped || "（暂无详细内容）"}`;
  });
  return blocks.join("\n\n");
}

function baseContext(ctx: AiWritingContext): string[] {
  const parts: string[] = [];
  if (ctx.workTitle.trim()) parts.push(`作品：《${ctx.workTitle.trim()}》`);
  if (ctx.chapterTitle.trim()) parts.push(`章节：${ctx.chapterTitle.trim()}`);
  if (ctx.contextBefore.trim()) parts.push(`【上文参考】\n${ctx.contextBefore.trim()}`);
  return parts;
}

function afterContext(ctx: AiWritingContext): string {
  return ctx.contextAfter.trim() ? `【下文参考】\n${ctx.contextAfter.trim()}` : "";
}

export function buildDeAiMessages(
  ctx: AiWritingContext,
  lintHits: LintHit[],
  assetsText: string,
  styleGuide = "",
): ChatMessage[] {
  const system = `${DEFAULT_SYSTEM_PROMPT} 你正在做“去 AI 味”改写，只输出改写后的完整正文。`;
  const parts = [
    ...baseContext(ctx),
    assetsText ? `【作品资料与文风参考（只用于保持设定与口吻一致）】\n${assetsText}` : "",
    styleGuide.trim(),
    `【需要改写的文本】\n${ctx.selectedText.trim()}`,
    afterContext(ctx),
    `【本地检测到的疑似行文偏好命中（仅作提醒，请结合语境判断，不必机械替换）】\n${formatLintHits(lintHits)}`,
    "【任务】\n把上面的文本改写得更自然、更像人类作者的手写稿：优先逐条处理下方“本地检测命中”的规则及其命中词、原句摘录，消除套话、排比腔、升华式总结、慢动作修饰与过度工整的对称句，打破均匀的句式和段落节奏；同时遵守上方【行文偏好】，优先采用其中的正面写法。严格保留原意、情节信息、人物口吻、叙事视角与事件顺序，不新增设定；篇幅与原文接近。只输出改写后的完整正文，不要解释，不要加标题。",
  ];
  return [
    { role: "system", content: system },
    { role: "user", content: parts.filter(Boolean).join("\n\n") },
  ];
}

export function buildDeAiRepairMessages(
  ctx: AiWritingContext,
  previousText: string,
  remainingHits: LintHit[],
  assetsText: string,
  styleGuide = "",
): ChatMessage[] {
  const system = `${DEFAULT_SYSTEM_PROMPT} 你正在做第二轮“去 AI 味”修正，只输出修改后的完整正文。`;
  const parts = [
    ...baseContext(ctx),
    assetsText ? `【作品资料与文风参考（只用于保持设定与口吻一致）】\n${assetsText}` : "",
    styleGuide.trim(),
    `【上一版改写】\n${previousText.trim()}`,
    `【上一版仍检测到的疑似行文偏好命中】\n${formatLintHits(remainingHits)}`,
    "【任务】\n在上一版的基础上做定点修正：只改上方仍命中的句子、词语和必要衔接，未命中的段落与句子尽量逐字保留，不要借机整体重写或用另一种套话替换。遵守上方【行文偏好】，保持原意、情节信息、人物口吻与篇幅，不新增设定或情节。只输出这一版完整的改写正文，不要解释。",
  ];
  return [
    { role: "system", content: system },
    { role: "user", content: parts.filter(Boolean).join("\n\n") },
  ];
}

export function buildConsistencyMessages(
  ctx: AiWritingContext,
  assetsText: string,
): ChatMessage[] {
  const system =
    "你是一位严谨的中文小说设定校对编辑。你只依据用户提供的作品资料检查冲突，不臆造资料中没有的设定。只输出一个合法 JSON 对象，不要 Markdown 代码块，不要解释。";
  const parts = [
    ...baseContext(ctx),
    `【作品资料】\n${assetsText}`,
    `【待检查文本】\n${ctx.selectedText.trim()}`,
    afterContext(ctx),
    "【任务】\n对照作品资料检查待检查文本是否存在：人物性格或能力前后矛盾、称呼与身份错误、已知设定被违背、时间线或地点冲突、明显 OOC。只报告有资料依据或文本内部自相矛盾的问题；没有问题就返回空 issues 数组，不要硬凑。",
    '【输出格式】\n{"summary":"一句话总体结论","issues":[{"severity":"高|中|低","type":"人物|设定|时间线|称呼|其他","quote":"原文片段（30 字以内）","problem":"冲突点说明","suggestion":"修改建议"}]}',
  ];
  return [
    { role: "system", content: system },
    { role: "user", content: parts.filter(Boolean).join("\n\n") },
  ];
}

export type ConsistencyIssue = {
  severity: "高" | "中" | "低";
  type: string;
  quote: string;
  problem: string;
  suggestion: string;
};

export type ConsistencyResult = {
  summary: string;
  issues: ConsistencyIssue[];
  rawText?: string;
};

function asText(value: unknown, max = 240): string {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

function normalizeSeverity(value: unknown): "高" | "中" | "低" {
  const s = typeof value === "string" ? value.toLowerCase() : "";
  if (s.includes("高") || s.includes("严重") || s.includes("high")) return "高";
  if (s.includes("低") || s.includes("轻微") || s.includes("low")) return "低";
  return "中";
}

export function parseConsistencyResult(raw: string): ConsistencyResult {
  const text = raw.replace(/\r\n/g, "\n").trim();
  const stripped = text.replace(/^```(?:json)?\s*\n?/i, "").replace(/\n?```$/, "").trim();
  let candidate = stripped;
  const start = stripped.indexOf("{");
  const end = stripped.lastIndexOf("}");
  if (start >= 0 && end > start) candidate = stripped.slice(start, end + 1);
  try {
    const parsed = JSON.parse(candidate) as Record<string, unknown>;
    const rawIssues = Array.isArray(parsed.issues) ? parsed.issues : [];
    const issues: ConsistencyIssue[] = [];
    for (const item of rawIssues) {
      if (!item || typeof item !== "object") continue;
      const r = item as Record<string, unknown>;
      const issue: ConsistencyIssue = {
        severity: normalizeSeverity(r.severity),
        type: asText(r.type, 12) || "其他",
        quote: asText(r.quote, 80),
        problem: asText(r.problem, 300),
        suggestion: asText(r.suggestion, 300),
      };
      if (issue.quote || issue.problem || issue.suggestion) issues.push(issue);
    }
    const summary = asText(parsed.summary, 300) || (issues.length ? `发现 ${issues.length} 处疑似问题` : "未发现明显设定冲突。");
    return { summary, issues };
  } catch {
    return {
      summary: "模型未返回可解析的结构化结果，以下为原始输出：",
      issues: [],
      rawText: text.slice(0, 3000),
    };
  }
}
