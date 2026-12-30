export const PROMPT_LIBRARY_KEY = "novel-workbench.prompt-library.v1";

export const DEFAULT_SYSTEM_PROMPT =
  "你是一位资深中文小说编辑，熟悉网络小说与出版物文风。你只做用户要求的写作处理，严格遵循约束，不编造无关设定。只输出处理后的正文内容，不要输出任何解释、标题、列表、Markdown 代码块或额外引号。";

export type PromptItem = {
  id: string;
  name: string;
  description: string;
  systemPrompt: string;
  instruction: string;
  temperature: number;
  builtin: boolean;
  preferInsert: boolean;
};

export const PROMPT_NAME_MAX = 8;
export const PROMPT_DESC_MAX = 60;
export const PROMPT_INSTRUCTION_MAX = 4000;
export const PROMPT_SYSTEM_MAX = 2000;

export const DEFAULT_PROMPTS: PromptItem[] = [
  {
    id: "polish",
    name: "润色",
    description: "保持原意，改善流畅度、画面感与节奏",
    systemPrompt: DEFAULT_SYSTEM_PROMPT,
    instruction:
      "润色上面的文本：保持原意、情节信息、人称、时态和人物口吻不变；修正生硬表达，增强流畅度、画面感与节奏。不要新增原文没有的剧情或设定，篇幅与原文接近。只输出润色后的文本，不要解释。",
    temperature: 0.65,
    builtin: true,
    preferInsert: false,
  },
  {
    id: "proofread",
    name: "纠错",
    description: "修正错别字、标点、语病与重复用词",
    systemPrompt: DEFAULT_SYSTEM_PROMPT,
    instruction:
      "检查并修正上面文本中的错别字、标点错误、语病、重复用词和明显不通顺的搭配；尽量保留原句、原意和作者语气，不做大幅改写，不新增信息。只输出修改后的完整文本，不要解释。",
    temperature: 0.15,
    builtin: true,
    preferInsert: false,
  },
  {
    id: "continue",
    name: "续写",
    description: "从选区末尾自然接续约 150–300 字",
    systemPrompt: DEFAULT_SYSTEM_PROMPT,
    instruction:
      "从上面的文本末尾自然续写接下来的正文：延续原有人称、时态、文风和叙事节奏，推进情节或氛围，续写约 150–300 个汉字。只输出新增的续写内容，不要重复已有文本，不要解释。",
    temperature: 0.8,
    builtin: true,
    preferInsert: true,
  },
  {
    id: "deai",
    name: "去AI味",
    description: "去掉套话、排比腔与过度工整的 AI 痕迹",
    systemPrompt: DEFAULT_SYSTEM_PROMPT,
    instruction:
      "把上面的文本改写得更自然、更像人类作者的手写稿：去掉明显的 AI 腔和套话（例如堆砌“仿佛 / 宛如”、排比句、破折号解释、“这一刻”“某种”“不仅仅是……更是……”、总结式抒情、过度工整的四字词与对称句），打破过于均匀的句式和段落节奏。保留原意、人物口吻、情节信息、叙事视角与事件顺序，不新增设定，篇幅与原文接近。只输出改写后的正文，不要解释。",
    temperature: 0.6,
    builtin: true,
    preferInsert: false,
  },
];

const BUILTIN_IDS = new Set(DEFAULT_PROMPTS.map((p) => p.id));

function clampText(value: unknown, max: number): string {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

function normalizePrompt(raw: unknown, fallback?: PromptItem): PromptItem | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const id = typeof r.id === "string" ? r.id.trim() : "";
  if (!id) return null;
  const builtin = fallback ? true : !BUILTIN_IDS.has(id) && r.builtin === true ? true : BUILTIN_IDS.has(id);
  const template = fallback ?? (builtin ? DEFAULT_PROMPTS.find((p) => p.id === id) : undefined);
  const name = clampText(r.name, PROMPT_NAME_MAX) || template?.name || "未命名";
  const instruction =
    clampText(r.instruction, PROMPT_INSTRUCTION_MAX) || template?.instruction || "";
  if (!instruction) return null;
  const systemPrompt =
    clampText(r.systemPrompt, PROMPT_SYSTEM_MAX) ||
    template?.systemPrompt ||
    DEFAULT_SYSTEM_PROMPT;
  const description =
    clampText(r.description, PROMPT_DESC_MAX) || template?.description || "";
  const rawTemp = typeof r.temperature === "number" && Number.isFinite(r.temperature) ? r.temperature : template?.temperature ?? 0.7;
  const temperature = Math.min(1.5, Math.max(0, rawTemp));
  const preferInsert = template ? template.preferInsert : Boolean(r.preferInsert && !builtin);
  return {
    id,
    name,
    description,
    systemPrompt,
    instruction,
    temperature,
    builtin,
    preferInsert,
  };
}

function clonePrompt(item: PromptItem): PromptItem {
  return { ...item };
}

export function defaultPrompts(): PromptItem[] {
  return DEFAULT_PROMPTS.map(clonePrompt);
}

/** 读取提示词库；内置提示词始终存在，缺失或损坏时回退默认值。 */
export function loadPromptLibrary(): PromptItem[] {
  let parsed: unknown = null;
  try {
    const raw = localStorage.getItem(PROMPT_LIBRARY_KEY);
    if (raw) parsed = JSON.parse(raw);
  } catch {
    parsed = null;
  }
  const list = Array.isArray(parsed) ? parsed : [];
  const byId = new Map<string, PromptItem>();
  for (const raw of list) {
    const item = normalizePrompt(raw);
    if (item && !byId.has(item.id)) byId.set(item.id, item);
  }
  const builtins = DEFAULT_PROMPTS.map((def) => {
    const stored = byId.get(def.id);
    if (!stored) return clonePrompt(def);
    // 内置项的名称、描述与默认按钮行为保持稳定，只允许编辑提示词与温度。
    return {
      ...stored,
      id: def.id,
      name: def.name,
      description: def.description,
      builtin: true,
      preferInsert: def.preferInsert,
    };
  });
  const customs: PromptItem[] = [];
  for (const item of byId.values()) {
    if (BUILTIN_IDS.has(item.id)) continue;
    customs.push({ ...item, builtin: false });
  }
  return [...builtins, ...customs];
}

export function savePromptLibrary(items: PromptItem[]): PromptItem[] {
  const byId = new Map<string, PromptItem>();
  for (const raw of items) {
    const item = normalizePrompt(raw);
    if (item && !byId.has(item.id)) byId.set(item.id, item);
  }
  const builtins = DEFAULT_PROMPTS.map((def) => {
    const stored = byId.get(def.id);
    if (!stored) return clonePrompt(def);
    return {
      ...stored,
      id: def.id,
      name: def.name,
      description: def.description,
      builtin: true,
      preferInsert: def.preferInsert,
    };
  });
  const customs: PromptItem[] = [];
  for (const item of byId.values()) {
    if (!BUILTIN_IDS.has(item.id)) customs.push({ ...item, builtin: false });
  }
  const normalized = [...builtins, ...customs];
  try {
    localStorage.setItem(PROMPT_LIBRARY_KEY, JSON.stringify(normalized));
  } catch {
    // 存储不可用时仍返回当前列表。
  }
  return normalized;
}

export function createCustomPrompt(input: {
  name: string;
  description: string;
  systemPrompt: string;
  instruction: string;
}): PromptItem {
  const rand = Math.random().toString(36).slice(2, 6);
  return {
    id: `custom-${Date.now().toString(36)}-${rand}`,
    name: clampText(input.name, PROMPT_NAME_MAX) || "自定义",
    description: clampText(input.description, PROMPT_DESC_MAX),
    systemPrompt: clampText(input.systemPrompt, PROMPT_SYSTEM_MAX) || DEFAULT_SYSTEM_PROMPT,
    instruction: clampText(input.instruction, PROMPT_INSTRUCTION_MAX),
    temperature: 0.7,
    builtin: false,
    preferInsert: false,
  };
}

export function isDefaultPrompt(item: PromptItem): boolean {
  const def = DEFAULT_PROMPTS.find((p) => p.id === item.id);
  if (!def) return false;
  return def.instruction === item.instruction && def.systemPrompt === item.systemPrompt;
}

export function resetBuiltinPrompt(id: string): PromptItem | null {
  const def = DEFAULT_PROMPTS.find((p) => p.id === id);
  return def ? clonePrompt(def) : null;
}

export function hasPromptPlaceholders(instruction: string): boolean {
  return /\{\{\s*(text|before|after|work|chapter)\s*\}\}/.test(instruction);
}

export function renderPromptTemplate(instruction: string, ctx: {
  text: string;
  before: string;
  after: string;
  work: string;
  chapter: string;
}): string {
  return instruction
    .replace(/\{\{\s*text\s*\}\}/g, ctx.text)
    .replace(/\{\{\s*before\s*\}\}/g, ctx.before)
    .replace(/\{\{\s*after\s*\}\}/g, ctx.after)
    .replace(/\{\{\s*work\s*\}\}/g, ctx.work)
    .replace(/\{\{\s*chapter\s*\}\}/g, ctx.chapter);
}

export function hasSavedPromptLibrary(): boolean {
  try {
    return localStorage.getItem(PROMPT_LIBRARY_KEY) !== null;
  } catch {
    return false;
  }
}

export type RestorePromptBackupResult = {
  /** fresh：本机没有保存过提示词库，直接采用备份；merge：保留本机设置，只补充缺失的自定义动作 */
  mode: "fresh" | "merge";
  importedCustom: number;
  skippedCustom: number;
  importedBuiltinEdits: number;
};

export function restorePromptLibraryBackup(incoming: PromptItem[]): RestorePromptBackupResult {
  const normalized: PromptItem[] = [];
  const seen = new Set<string>();
  for (const raw of incoming) {
    const item = normalizePrompt(raw);
    if (item && !seen.has(item.id)) {
      seen.add(item.id);
      normalized.push(item);
    }
  }
  const incomingCustom = normalized.filter((p) => !BUILTIN_IDS.has(p.id));
  if (!hasSavedPromptLibrary()) {
    savePromptLibrary(normalized);
    const builtinEdits = normalized.filter((p) => {
      if (!BUILTIN_IDS.has(p.id)) return false;
      const def = DEFAULT_PROMPTS.find((d) => d.id === p.id);
      return Boolean(def && (def.instruction !== p.instruction || def.systemPrompt !== p.systemPrompt));
    }).length;
    return {
      mode: "fresh",
      importedCustom: incomingCustom.length,
      skippedCustom: 0,
      importedBuiltinEdits: builtinEdits,
    };
  }
  const local = loadPromptLibrary();
  const existing = new Set(local.map((p) => p.id));
  const additions: PromptItem[] = [];
  for (const item of incomingCustom) {
    if (!existing.has(item.id)) {
      additions.push({ ...item, builtin: false });
      existing.add(item.id);
    }
  }
  if (additions.length) savePromptLibrary([...local, ...additions]);
  return {
    mode: "merge",
    importedCustom: additions.length,
    skippedCustom: incomingCustom.length - additions.length,
    importedBuiltinEdits: 0,
  };
}
