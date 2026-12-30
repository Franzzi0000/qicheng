import {
  lintTextWithStructure,
  type LintHit,
  type LintRuleInput,
  type LintSeverity,
} from "./textLint";

export const STYLE_PREFS_KEY = "novel-workbench.style-preferences.v1";

export const STYLE_TITLE_MAX = 24;
export const STYLE_ADVICE_MAX = 160;
export const STYLE_TERM_MAX = 24;
export const STYLE_TERMS_PER_RULE = 16;
export const STYLE_RULES_MAX = 200;
export const STYLE_GUIDE_MAX_CHARS = 2400;

export type StyleCategory = "word" | "pattern" | "habit" | "cringe" | "positive";
export type StyleSeverity = "ban" | "careful" | "prefer";

export type StyleRule = {
  id: string;
  category: StyleCategory;
  title: string;
  /** 本地检测用的字面词表；留空表示只作为提示词规则。 */
  terms: string[];
  /** 可选的结构化正则（主要供内置句式/习惯规则做精确匹配）。 */
  patterns?: string[];
  advice: string;
  severity: StyleSeverity;
  enabled: boolean;
  builtin: boolean;
  /** 同一词累计达到此次数才在本地提示。 */
  threshold?: number;
};

export const STYLE_CATEGORY_ORDER: StyleCategory[] = [
  "word",
  "pattern",
  "habit",
  "cringe",
  "positive",
];

export const STYLE_CATEGORY_LABEL: Record<StyleCategory, string> = {
  word: "慎用词汇",
  pattern: "套路句式",
  habit: "段落习惯",
  cringe: "雷人桥段",
  positive: "优先表达",
};

export const STYLE_CATEGORY_SHORT: Record<StyleCategory, string> = {
  word: "词汇",
  pattern: "句式",
  habit: "段落",
  cringe: "雷点",
  positive: "优先",
};

export const STYLE_SEVERITY_LABEL: Record<StyleSeverity, string> = {
  ban: "禁用",
  careful: "慎用",
  prefer: "优先",
};

function builtin(
  id: string,
  category: StyleCategory,
  title: string,
  severity: StyleSeverity,
  terms: string[],
  advice: string,
  threshold?: number,
  patterns?: string[],
): StyleRule {
  return {
    id,
    category,
    title,
    terms,
    ...(patterns?.length ? { patterns } : {}),
    advice,
    severity,
    enabled: true,
    builtin: true,
    ...(threshold ? { threshold } : {}),
  };
}

const DEFAULT_RULES: StyleRule[] = [
  // ---------- 慎用词汇 ----------
  builtin(
    "sp-word-simile",
    "word",
    "仿佛 / 宛如 / 犹如 / 好似",
    "careful",
    ["仿佛", "宛如", "犹如", "好似"],
    "比喻交给具体画面，别连用或叠‘一般/似的’",
    2,
  ),
  builtin(
    "sp-word-vague",
    "word",
    "某种 / 莫名的",
    "careful",
    ["某种", "莫名的", "莫名"],
    "写清具体是什么东西、什么感觉，或直接写身体反应",
  ),
  builtin(
    "sp-word-involuntary",
    "word",
    "不由自主 / 情不自禁",
    "careful",
    ["不由自主", "情不自禁", "下意识"],
    "改成读者看得见的动作或生理反应",
  ),
  builtin(
    "sp-word-unbearable",
    "word",
    "忍不住",
    "careful",
    ["忍不住"],
    "能删就删，直接写他做了什么",
  ),
  builtin(
    "sp-word-slowmo",
    "word",
    "缓缓 / 轻轻 / 微微",
    "careful",
    ["缓缓", "轻轻", "微微"],
    "换成更准的动词（挪、搁、蹭），或直接删掉",
    2,
  ),
  builtin(
    "sp-word-moment",
    "word",
    "这一刻 / 那一刻",
    "careful",
    ["这一刻", "那一刻", "那一瞬间", "这一瞬间"],
    "删掉时间定格，直接写当下发生的动作",
  ),
  builtin(
    "sp-word-gaze",
    "word",
    "眼底闪过 / 眼中划过",
    "careful",
    ["眼底闪过", "眼中闪过", "眼底划过", "眼中划过", "闪过一丝"],
    "用视线落点、眨眼、移开目光等具体动作代替",
  ),
  builtin(
    "sp-word-smirk",
    "word",
    "嘴角勾起 / 一抹",
    "careful",
    ["嘴角勾起", "嘴角微微上扬", "嘴角上扬", "唇角勾起", "勾起一抹"],
    "只保留必要表情，别每句对话都配微笑",
    2,
  ),
  builtin(
    "sp-word-air",
    "word",
    "空气凝固 / 时间静止",
    "careful",
    ["空气凝固", "空气仿佛凝固", "时间静止", "时间仿佛静止", "时间仿佛凝固"],
    "写在场的人怎么停手、怎么沉默，比写空气有效",
  ),
  builtin(
    "sp-word-fate",
    "word",
    "命运的齿轮 / 轮盘",
    "ban",
    ["命运的齿轮", "命运的轮盘", "命运的轨迹", "命运的转轮"],
    "删掉宏大旁白，让事件本身推动情节",
  ),
  builtin(
    "sp-word-whisper",
    "word",
    "仿佛在诉说 / 宣告",
    "careful",
    ["仿佛在诉说", "仿佛在宣告", "仿佛在低语", "好像在诉说", "似乎在宣告", "似乎在诉说"],
    "环境就是环境，不要替它加抒情拟人",
  ),
  builtin(
    "sp-word-transition",
    "word",
    "与此同时 / 值得一提的是",
    "careful",
    ["与此同时", "值得一提的是", "不得不说的是", "毫无疑问", "显而易见", "由此可见"],
    "直接切场景或删掉，少用说明文连接词",
  ),
  builtin(
    "sp-word-summary",
    "word",
    "总而言之 / 所有的一切",
    "careful",
    ["总而言之", "综上所述", "所有的一切"],
    "把结论交给情节，不要替读者总结",
  ),
  builtin(
    "sp-word-allthis",
    "word",
    "这一切",
    "careful",
    ["这一切"],
    "指代太虚，换成具体的人或事",
  ),
  builtin(
    "sp-word-sigh",
    "word",
    "深吸一口气 / 叹了口气",
    "careful",
    ["深吸一口气", "深吸了一口气", "叹了口气", "长舒一口气"],
    "写手上的动作或呼吸细节，少用现成叹气",
  ),
  builtin(
    "sp-word-pupil",
    "word",
    "瞳孔骤缩 / 瞳孔地震",
    "careful",
    ["瞳孔地震", "瞳孔骤缩", "瞳孔微缩", "瞳孔猛地一缩"],
    "太夸张，换成躲闪、僵住、手里的东西掉了",
  ),
  builtin(
    "sp-word-misty",
    "word",
    "空气中弥漫着",
    "careful",
    ["空气中弥漫着", "空气里弥漫着", "弥漫着一股"],
    "直接写气味从哪来、是什么东西",
  ),
  builtin(
    "sp-word-deeply",
    "word",
    "深深地",
    "careful",
    ["深深地"],
    "少用程度副词，换成具体动作",
  ),
  builtin(
    "sp-word-dash",
    "word",
    "破折号（——）",
    "careful",
    ["——"],
    "别反复用破折号补解释或拖长音，1–2 处通常就够",
    3,
  ),

  // ---------- 套路句式 ----------
  builtin(
    "sp-pattern-not-but",
    "pattern",
    "不是……而是……",
    "careful",
    [],
    "少用对照式金句，直接说是什么、做了什么",
    undefined,
    ["不是[^。！？\\n]{0,18}而是", "并非[^。！？\\n]{0,18}而是"],
  ),
  builtin(
    "sp-pattern-notonly",
    "pattern",
    "不仅仅是……更是……",
    "careful",
    ["不仅仅是", "不只是", "不仅如此"],
    "改成平实陈述，别层层递进拔高",
    2,
    ["(?:不仅仅|不只是|不仅)[^。！？\\n]{0,18}(?:更是|而且)"],
  ),
  builtin(
    "sp-pattern-sayless",
    "pattern",
    "与其说……不如说……",
    "careful",
    [],
    "直接下判断，不要绕一层解释",
    undefined,
    ["与其说[^。！？\\n]{0,18}不如说"],
  ),
  builtin(
    "sp-pattern-unsayable",
    "pattern",
    "说不出的…… / 难以言喻",
    "careful",
    ["说不出的", "难以言喻", "难以名状", "说不清道不明"],
    "具体写哪里不对、像什么",
  ),
  builtin(
    "sp-pattern-omen",
    "pattern",
    "预示着什么 / 暗示着什么",
    "careful",
    ["预示着什么", "仿佛在暗示", "似乎在暗示", "仿佛预示着"],
    "删掉预告式旁白，保留现场细节",
  ),
  builtin(
    "sp-pattern-someway",
    "pattern",
    "从某种意义上说 / 在某种程度上",
    "careful",
    ["从某种意义上", "在某种程度上"],
    "议论腔太重，换成角色自己的判断",
  ),
  builtin(
    "sp-pattern-momentthat",
    "pattern",
    "……的那一刻",
    "careful",
    ["的那一刻"],
    "少用定格句式，按动作顺序写",
  ),
  builtin(
    "sp-pattern-realize",
    "pattern",
    "若有所悟 / 若有所思",
    "careful",
    ["若有所悟", "若有所思"],
    "写他具体想明白了什么，或停下哪个动作",
  ),

  // ---------- 段落习惯（仅提示词） ----------
  builtin(
    "sp-habit-ending",
    "habit",
    "段尾升华",
    "careful",
    [],
    "每段结尾别突然拔高意义或抒情总结，停在具体动作、对话或细节上",
  ),
  builtin(
    "sp-habit-microexpr",
    "habit",
    "对话后必写微表情",
    "careful",
    [],
    "不必每句对话都配‘他笑了笑/她眼神一暗’，只在必要处写动作",
    2,
    ["[”\"][^。！？\\n]{1,30}[。！？!?][”\"]?[^。！？\\n]{0,4}(?:笑了笑|微微一笑|轻轻一笑|挑了挑眉|眯了眯眼|垂下眼)"],
  ),
  builtin(
    "sp-habit-adjectives",
    "habit",
    "形容词堆叠",
    "careful",
    [],
    "少用两三个近义形容词连排，选一个最准的或改用动作",
  ),
  builtin(
    "sp-habit-rhythm",
    "habit",
    "段落节奏过于均匀",
    "careful",
    [],
    "长短句、长短段交错，不要每段都差不多长、每句都完整工整",
  ),
  builtin(
    "sp-habit-parallel",
    "habit",
    "排比与对称句",
    "careful",
    [],
    "避免连续三句以上结构相同的排比；口语和碎句可以入文",
  ),
  builtin(
    "sp-habit-explain",
    "habit",
    "解释性旁白",
    "careful",
    [],
    "不替读者总结人物心情和道理，用动作、物件、环境侧面表现",
  ),
  builtin(
    "sp-habit-opening",
    "habit",
    "开头先写天气光线",
    "careful",
    [],
    "每章开头别先铺天气/光线/风，直接进入人物动作或冲突",
    undefined,
    ["^[\\s\\u3000]*(?:清晨|傍晚|黄昏|夜色|夜幕|月光|阳光|夕阳|晨光|天色|雨丝|寒风|晚风)[^。！？\\n]{0,24}[，。]"],
  ),
  builtin(
    "sp-habit-senses",
    "habit",
    "五感清单式罗列",
    "careful",
    [],
    "一个场景挑一两个关键感官细节，不要视觉听觉触觉一口气列全",
  ),
  builtin(
    "sp-habit-preview",
    "habit",
    "章末预告危险",
    "careful",
    [],
    "别用‘他不知道，更大的危险还在后面’这类预告，落在场景上",
    undefined,
    ["(?:他不知道|她不知道|他们不知道|没有人知道)[^。！？\\n]{0,18}(?:危险|命运|风暴|一切)[^。！？\\n]{0,12}(?:还在后面|才刚刚开始|已经)"],
  ),
  builtin(
    "sp-habit-bigwords",
    "habit",
    "抽象大词抒情",
    "careful",
    [],
    "少写孤独、宿命、救赎这类大词，写角色此刻在做什么",
  ),

  // ---------- 雷人桥段 ----------
  builtin(
    "sp-cringe-smirk",
    "cringe",
    "邪魅一笑 / 邪魅狂狷",
    "ban",
    ["邪魅一笑", "邪魅地笑", "邪魅狂狷"],
    "太油腻，换成移开目光、把杯子推远等小动作",
  ),
  builtin(
    "sp-cringe-attention",
    "cringe",
    "你成功引起了我的注意",
    "ban",
    ["你成功引起了我的注意", "你成功引起我的注意"],
    "霸总雷句，直接删",
  ),
  builtin(
    "sp-cringe-playfire",
    "cringe",
    "你这是在玩火",
    "ban",
    ["你这是在玩火", "你是在玩火"],
    "别让角色说口号式威胁，用行动施压",
  ),
  builtin(
    "sp-cringe-ratio",
    "cringe",
    "三分凉薄七分讥笑",
    "ban",
    ["三分凉薄", "七分讥笑", "三分讥笑", "七分凉薄", "三分漫不经心"],
    "去掉数字配方，写他具体怎么笑，或根本不笑",
  ),
  builtin(
    "sp-cringe-blush",
    "cringe",
    "小脸一红 / 飞上红晕",
    "careful",
    ["小脸一红", "脸上飞起红晕", "脸颊飞上两朵红云", "耳尖红得滴血"],
    "写别开脸、低头、手指绞紧，别用夸张通红",
  ),
  builtin(
    "sp-cringe-chin",
    "cringe",
    "捏下巴 / 壁咚",
    "careful",
    ["捏住她的下巴", "捏起她的下巴", "捏住下巴", "壁咚"],
    "动作太模板化，换成有信息量的肢体动作",
  ),
  builtin(
    "sp-cringe-gasp",
    "cringe",
    "倒吸凉气 / 虎躯一震",
    "careful",
    ["倒吸一口凉气", "倒吸了一口凉气", "虎躯一震"],
    "换成具体的惊愕反应，如手一抖、话卡在喉咙",
  ),
  builtin(
    "sp-cringe-silent",
    "cringe",
    "死一般寂静 / 落针可闻",
    "careful",
    ["死一般的寂静", "全场鸦雀无声", "落针可闻"],
    "写最该出声的人为什么闭嘴，比套话有力",
  ),
  builtin(
    "sp-cringe-god",
    "cringe",
    "天神下凡 / 宛如神祇",
    "careful",
    ["天神下凡", "宛如神祇", "如同神明降临", "宛如战神"],
    "别用廉价神性比喻，写实力带来的具体压迫",
  ),
  builtin(
    "sp-cringe-kill",
    "cringe",
    "眼中闪过杀意",
    "careful",
    ["闪过一丝杀意", "眼中闪过杀意", "眼底泛起杀意", "杀意一闪而过"],
    "用行为表现敌意，别直接报情绪",
  ),
  builtin(
    "sp-cringe-honest",
    "cringe",
    "身体很诚实 / 口嫌体正直",
    "careful",
    ["身体很诚实", "口嫌体正直"],
    "网梗别进正文，用在对话里也要看角色",
  ),
  builtin(
    "sp-cringe-worldquiet",
    "cringe",
    "整个世界都安静了",
    "careful",
    ["整个世界都安静了", "世界仿佛都安静了", "周围的一切都安静了"],
    "太常见，换成环境里一个具体声音消失",
  ),

  // ---------- 优先表达（仅正面指引） ----------
  builtin(
    "sp-positive-action",
    "positive",
    "用动作代替情绪词",
    "prefer",
    [],
    "写‘指节攥得发白’而不是‘他非常愤怒’；写‘把碗一推’而不是‘他很不耐烦’",
  ),
  builtin(
    "sp-positive-concrete",
    "positive",
    "具体名词和细节",
    "prefer",
    [],
    "少写‘某种东西’‘一种氛围’，直接写是什么物件、谁在做什么",
  ),
  builtin(
    "sp-positive-verb",
    "positive",
    "动词代替形容词和副词",
    "prefer",
    [],
    "少用‘缓缓地走’‘轻轻地放下’，换成‘挪过去’‘搁下’‘塞回兜里’",
  ),
  builtin(
    "sp-positive-voice",
    "positive",
    "口语错落与不完整句",
    "prefer",
    [],
    "对话允许短句、停顿、答非所问，不必每句都完整、对称",
  ),
  builtin(
    "sp-positive-blank",
    "positive",
    "留白不解释",
    "prefer",
    [],
    "情绪高潮后收住，不补总结和道理，让动作和场景自己说话",
  ),
  builtin(
    "sp-positive-sense",
    "positive",
    "感官聚焦",
    "prefer",
    [],
    "一个场景挑一两个最关键的感官细节，不要五感全写一遍",
  ),
  builtin(
    "sp-positive-voice-diff",
    "positive",
    "人物说话有差别",
    "prefer",
    [],
    "不同角色的用词、句长、口头禅要能区分，不要都像同一个人在说话",
  ),
  builtin(
    "sp-positive-object",
    "positive",
    "用日常物件撑画面",
    "prefer",
    [],
    "用碗筷、门缝、袖口、灯光、手机屏幕等具体物件带出场景和情绪",
  ),
];

const BUILTIN_MAP = new Map(DEFAULT_RULES.map((rule) => [rule.id, rule]));

export const STYLE_CATEGORIES = STYLE_CATEGORY_ORDER;

export function defaultStyleRules(): StyleRule[] {
  return DEFAULT_RULES.map((rule) => ({
    ...rule,
    terms: [...rule.terms],
    ...(rule.patterns?.length ? { patterns: [...rule.patterns] } : {}),
  }));
}

function isStyleCategory(value: unknown): value is StyleCategory {
  return typeof value === "string" && (STYLE_CATEGORY_ORDER as string[]).includes(value);
}

function clampText(value: unknown, max: number): string {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

function normalizeTerms(value: unknown): string[] {
  const rawList = Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : typeof value === "string"
      ? value.split(/[\n,，、;；]+/)
      : [];
  const seen = new Set<string>();
  const terms: string[] = [];
  for (const raw of rawList) {
    const term = raw.trim().slice(0, STYLE_TERM_MAX);
    if (!term) continue;
    const key = term.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    terms.push(term);
    if (terms.length >= STYLE_TERMS_PER_RULE) break;
  }
  return terms;
}

/** 对话框里的检测词输入：换行或顿号/逗号分隔。 */
export function parseStyleTerms(raw: string): string[] {
  return normalizeTerms(raw);
}

export function formatStyleTermsForInput(terms: string[]): string {
  return terms.join("\n");
}

function normalizeRule(raw: unknown, fallback?: StyleRule): StyleRule | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const id = typeof r.id === "string" ? r.id.trim() : "";
  if (!id) return null;
  const category = isStyleCategory(r.category)
    ? r.category
    : fallback?.category ?? "word";
  const title = clampText(r.title, STYLE_TITLE_MAX) || fallback?.title || "";
  if (!title) return null;
  const terms = normalizeTerms(r.terms ?? fallback?.terms ?? []);
  const advice = clampText(r.advice, STYLE_ADVICE_MAX);
  let severity: StyleSeverity;
  if (category === "positive") {
    severity = "prefer";
  } else if (r.severity === "ban" || r.severity === "careful") {
    severity = r.severity;
  } else if (fallback && fallback.severity !== "prefer") {
    severity = fallback.severity;
  } else {
    severity = terms.length > 0 ? "ban" : "careful";
  }
  const rawThreshold = typeof r.threshold === "number" ? r.threshold : fallback?.threshold;
  const threshold =
    typeof rawThreshold === "number" && Number.isFinite(rawThreshold) && rawThreshold >= 2
      ? Math.min(20, Math.floor(rawThreshold))
      : undefined;
  // 结构化正则只跟随内置规则，避免用户备份文件带入任意正则。
  const patterns = fallback?.patterns?.length ? [...fallback.patterns] : undefined;
  return {
    id,
    category,
    title,
    terms: category === "positive" ? [] : terms,
    ...(category !== "positive" && patterns?.length ? { patterns } : {}),
    advice,
    severity,
    enabled: typeof r.enabled === "boolean" ? r.enabled : true,
    builtin: Boolean(BUILTIN_MAP.has(id)),
    ...(threshold ? { threshold } : {}),
  };
}

type StoredStylePrefs = {
  version: number;
  rules: StyleRule[];
  hiddenBuiltinIds: string[];
};

/** 读取行文偏好：内置条目可被修改或删除且不会因版本更新复活，新增的内置条目自动补齐。 */
export function loadStyleRules(): StyleRule[] {
  const defaults = defaultStyleRules();
  let parsed: unknown = null;
  try {
    const raw = localStorage.getItem(STYLE_PREFS_KEY);
    if (raw) parsed = JSON.parse(raw);
  } catch {
    parsed = null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return defaults;
  const stored = parsed as Partial<StoredStylePrefs>;
  if (!Array.isArray(stored.rules)) return defaults;
  const hidden = new Set(
    Array.isArray(stored.hiddenBuiltinIds)
      ? stored.hiddenBuiltinIds.filter((id): id is string => typeof id === "string")
      : [],
  );
  const byId = new Map<string, StyleRule>();
  for (const raw of stored.rules) {
    if (!raw || typeof raw !== "object") continue;
    const id = (raw as Record<string, unknown>).id;
    if (typeof id !== "string") continue;
    const normalized = normalizeRule(raw, BUILTIN_MAP.get(id));
    if (normalized && !byId.has(normalized.id)) byId.set(normalized.id, normalized);
  }
  const result: StyleRule[] = [];
  for (const def of defaults) {
    const saved = byId.get(def.id);
    if (saved) {
      result.push(saved);
      byId.delete(def.id);
    } else if (!hidden.has(def.id)) {
      result.push({ ...def, terms: [...def.terms] });
    }
  }
  for (const custom of byId.values()) {
    if (!BUILTIN_MAP.has(custom.id)) result.push(custom);
  }
  return result.slice(0, STYLE_RULES_MAX);
}

export function saveStyleRules(rules: StyleRule[]): StyleRule[] {
  const seen = new Set<string>();
  const normalized: StyleRule[] = [];
  for (const raw of rules) {
    const rule = normalizeRule(raw, BUILTIN_MAP.get(raw.id));
    if (!rule || seen.has(rule.id)) continue;
    seen.add(rule.id);
    normalized.push(rule);
    if (normalized.length >= STYLE_RULES_MAX) break;
  }
  const presentBuiltin = new Set(
    normalized.filter((rule) => rule.builtin).map((rule) => rule.id),
  );
  const hiddenBuiltinIds = DEFAULT_RULES.filter((def) => !presentBuiltin.has(def.id)).map(
    (def) => def.id,
  );
  try {
    const payload: StoredStylePrefs = { version: 1, rules: normalized, hiddenBuiltinIds };
    localStorage.setItem(STYLE_PREFS_KEY, JSON.stringify(payload));
  } catch {
    // 存储不可用时仍返回当前列表。
  }
  return normalized;
}

export function createCustomStyleRule(input: {
  category: StyleCategory;
  title: string;
  severity: StyleSeverity;
  terms: string[];
  advice: string;
}): StyleRule {
  const rand = Math.random().toString(36).slice(2, 6);
  const category = input.category;
  const terms = category === "positive" ? [] : normalizeTerms(input.terms);
  const severity: StyleSeverity =
    category === "positive" ? "prefer" : input.severity === "ban" ? "ban" : "careful";
  return {
    id: `sp-custom-${Date.now().toString(36)}-${rand}`,
    category,
    title: clampText(input.title, STYLE_TITLE_MAX) || "自定义偏好",
    terms,
    advice: clampText(input.advice, STYLE_ADVICE_MAX),
    severity,
    enabled: true,
    builtin: false,
  };
}

function sameRuleContent(a: StyleRule, b: StyleRule): boolean {
  const patternsA = (a.patterns ?? []).join("\u0000");
  const patternsB = (b.patterns ?? []).join("\u0000");
  if (
    a.category !== b.category ||
    a.title !== b.title ||
    a.advice !== b.advice ||
    a.severity !== b.severity ||
    (a.threshold ?? 1) !== (b.threshold ?? 1) ||
    patternsA !== patternsB ||
    a.terms.length !== b.terms.length
  ) {
    return false;
  }
  return a.terms.every((term, index) => term === b.terms[index]);
}

export function isDefaultStyleRule(rule: StyleRule): boolean {
  const def = BUILTIN_MAP.get(rule.id);
  return def ? sameRuleContent(rule, def) : false;
}

export function resetBuiltinStyleRule(id: string): StyleRule | null {
  const def = BUILTIN_MAP.get(id);
  return def
    ? {
        ...def,
        terms: [...def.terms],
        ...(def.patterns?.length ? { patterns: [...def.patterns] } : {}),
      }
    : null;
}

/** 恢复全部内置条目（重置改动并取消隐藏），保留用户新建的自定义条目。 */
export function resetAllBuiltinStyleRules(rules: StyleRule[]): StyleRule[] {
  const customs = rules.filter((rule) => !rule.builtin).map((rule) => ({ ...rule }));
  return [...defaultStyleRules(), ...customs].slice(0, STYLE_RULES_MAX);
}

export function countEnabledStyleRules(rules: StyleRule[]): number {
  return rules.filter((rule) => rule.enabled).length;
}

export function countDetectableStyleRules(rules: StyleRule[]): number {
  return rules.filter(
    (rule) =>
      rule.enabled &&
      rule.category !== "positive" &&
      (rule.terms.length > 0 || (rule.patterns?.length ?? 0) > 0),
  ).length;
}

export function toLintRules(rules: StyleRule[]): LintRuleInput[] {
  const list: LintRuleInput[] = [];
  for (const rule of rules) {
    if (!rule.enabled) continue;
    if (rule.category === "positive") continue;
    if (rule.terms.length === 0 && (rule.patterns?.length ?? 0) === 0) continue;
    const severity: LintSeverity = rule.severity === "ban" ? "ban" : "careful";
    list.push({
      id: rule.id,
      title: rule.title,
      categoryLabel: STYLE_CATEGORY_LABEL[rule.category],
      severity,
      terms: rule.terms,
      threshold: rule.threshold,
      patterns: rule.patterns,
      advice: rule.advice,
    });
  }
  return list;
}

/** 用当前启用的行文偏好做本地检测（含结构类检查）。 */
export function lintStylePreferences(text: string, rules: StyleRule[]): LintHit[] {
  return lintTextWithStructure(text, toLintRules(rules));
}

function guideLine(rule: StyleRule, adviceLimit = 80): { text: string; clipped: boolean } {
  const title = rule.title.trim();
  const rawAdvice = rule.advice.trim();
  const clipped = rawAdvice.length > adviceLimit;
  const advice = clipped ? `${rawAdvice.slice(0, adviceLimit)}…` : rawAdvice;
  if (rule.category === "positive") {
    return { text: advice ? `+ ${title}：${advice}` : `+ ${title}`, clipped };
  }
  const hasTermInTitle = rule.terms.some((term) => title.includes(term));
  const visibleTerms = rule.terms.slice(0, 6);
  const termPart =
    !hasTermInTitle && visibleTerms.length ? `［${visibleTerms.join("、")}］` : "";
  const mark = rule.severity === "ban" ? "×" : "·";
  return {
    text: `${mark} ${title}${termPart}${advice ? `：${advice}` : ""}`,
    clipped,
  };
}

export type StyleGuideReport = {
  text: string;
  maxChars: number;
  activeCount: number;
  injectedCount: number;
  remainingChars: number;
  omitted: { id: string; title: string; severity: StyleSeverity }[];
  clippedAdviceIds: string[];
};

/**
 * 生成行文偏好提示词并返回预算报告。
 * 硬性禁用规则优先保留；空间不足时先缩短建议，再省略低优先级条目，绝不静默丢失。
 */
export function buildStyleGuideReport(
  rules: StyleRule[],
  maxChars = STYLE_GUIDE_MAX_CHARS,
): StyleGuideReport {
  const active = rules.filter((rule) => rule.enabled);
  const empty: StyleGuideReport = {
    text: "",
    maxChars,
    activeCount: active.length,
    injectedCount: 0,
    remainingChars: maxChars,
    omitted: [],
    clippedAdviceIds: [],
  };
  if (active.length === 0) return empty;
  const ban = active.filter((rule) => rule.category !== "positive" && rule.severity === "ban");
  const positive = active.filter((rule) => rule.category === "positive");
  const careful = active.filter(
    (rule) => rule.category !== "positive" && rule.severity !== "ban",
  );
  const lines: string[] = ["【行文偏好（写作时请遵循，避开不自然的 AI 腔与雷人表达）】"];
  let length = lines[0].length;
  const omitted: StyleGuideReport["omitted"] = [];
  const injectedIds = new Set<string>();
  const clippedAdviceIds: string[] = [];

  const addSection = (heading: string, items: StyleRule[]) => {
    const body: string[] = [];
    let sectionLength = 0;
    const budgetLeft = () => maxChars - (length + heading.length + sectionLength + 2);
    for (const rule of items) {
      if (budgetLeft() <= 0) {
        omitted.push({ id: rule.id, title: rule.title, severity: rule.severity });
        continue;
      }
      let line = guideLine(rule, 80);
      if (line.text.length > budgetLeft()) line = guideLine(rule, 32);
      if (line.text.length > budgetLeft()) line = guideLine(rule, 0);
      if (line.text.length > budgetLeft()) {
        omitted.push({ id: rule.id, title: rule.title, severity: rule.severity });
        continue;
      }
      body.push(line.text);
      sectionLength += line.text.length + 1;
      injectedIds.add(rule.id);
      if (line.clipped) clippedAdviceIds.push(rule.id);
    }
    if (body.length === 0) return;
    lines.push(heading, ...body);
    length += heading.length + sectionLength + 1;
  };

  addSection("【必须避开】", ban);
  addSection("【优先这样写】", positive);
  addSection("【少用 / 慎用：非必要不出现，避免密集】", careful);
  const text = lines.join("\n");
  return {
    text,
    maxChars,
    activeCount: active.length,
    injectedCount: injectedIds.size,
    remainingChars: Math.max(0, maxChars - text.length),
    omitted,
    clippedAdviceIds,
  };
}

/**
 * 把启用条目压缩成可注入提示词的摘要；正面指引与禁用项优先，长度超出预算时缩短建议或省略，并通过报告暴露。
 */
export function buildStyleGuide(rules: StyleRule[], maxChars = STYLE_GUIDE_MAX_CHARS): string {
  return buildStyleGuideReport(rules, maxChars).text;
}
export type StylePrefsSnapshot = {
  version: number;
  rules: StyleRule[];
  hiddenBuiltinIds: string[];
};

export function hasSavedStylePreferences(): boolean {
  try {
    return localStorage.getItem(STYLE_PREFS_KEY) !== null;
  } catch {
    return false;
  }
}

/** 导出当前生效的完整行文偏好（含已隐藏的内置条目 ID）。 */
export function exportStylePreferences(): StylePrefsSnapshot {
  const rules = loadStyleRules().map((r) => ({ ...r, terms: [...r.terms] }));
  const presentBuiltin = new Set(rules.filter((r) => r.builtin).map((r) => r.id));
  const hiddenBuiltinIds = DEFAULT_RULES.filter((def) => !presentBuiltin.has(def.id)).map(
    (def) => def.id,
  );
  return { version: 1, rules, hiddenBuiltinIds };
}

export type RestoreStyleBackupResult = {
  /** fresh：本机没有保存过行文偏好，直接采用备份；merge：保留本机设置，只补充缺失的自定义条目 */
  mode: "fresh" | "merge";
  importedRules: number;
  skippedRules: number;
};

export function restoreStylePreferencesBackup(
  snapshot: StylePrefsSnapshot,
): RestoreStyleBackupResult {
  const incomingRules: StyleRule[] = [];
  const seen = new Set<string>();
  for (const raw of snapshot.rules) {
    if (!raw || typeof raw !== "object") continue;
    const id = (raw as Record<string, unknown>).id;
    if (typeof id !== "string" || seen.has(id)) continue;
    const normalized = normalizeRule(raw, BUILTIN_MAP.get(id));
    if (!normalized) continue;
    seen.add(id);
    incomingRules.push(normalized);
  }
  if (!hasSavedStylePreferences()) {
    const saved = saveStyleRules(incomingRules.slice(0, STYLE_RULES_MAX));
    return {
      mode: "fresh",
      importedRules: saved.length,
      skippedRules: Math.max(0, incomingRules.length - saved.length),
    };
  }
  const local = loadStyleRules();
  const existing = new Set(local.map((r) => r.id));
  const additions = incomingRules.filter((r) => !r.builtin && !existing.has(r.id));
  if (additions.length) {
    saveStyleRules([...local, ...additions].slice(0, STYLE_RULES_MAX));
  }
  const incomingCustomCount = incomingRules.filter((r) => !r.builtin).length;
  return {
    mode: "merge",
    importedRules: additions.length,
    skippedRules: Math.max(0, incomingCustomCount - additions.length),
  };
}
