/**
 * 正文排版与专注模式设置。
 * 字号 / 行距 / 页宽为 null 时跟随样式表里的响应式默认值（移动端 17px、宽屏 18px；
 * 宽屏版心约 800–1000px 随主区域自适应），只有用户显式选择后才写成 :root 上的内联
 * CSS 变量，因此不会盖掉断点里的默认值。
 */

export type EditorFontFamily = "serif" | "sans";

export type TypographySettings = {
  fontSize: number | null;
  lineHeight: number | null;
  maxWidth: number | null;
  fontFamily: EditorFontFamily;
  /** 打字机滚动：光标所在行保持在可视区域中部。 */
  typewriter: boolean;
  /** 专注模式：隐藏侧栏与格式工具栏。 */
  focusMode: boolean;
};

export const FONT_SIZE_OPTIONS = [15, 16, 17, 18, 20, 22];
export const LINE_HEIGHT_OPTIONS = [1.6, 1.8, 2, 2.2];
export const MAX_WIDTH_OPTIONS: { value: number; label: string }[] = [
  { value: 600, label: "窄" },
  { value: 760, label: "标准" },
  { value: 900, label: "宽" },
  { value: 1100, label: "超宽" },
];

const SERIF_STACK = "var(--font-serif)";
const SANS_STACK = "var(--font-sans)";

const TYPOGRAPHY_KEY = "novel-workbench.typography.v1";
const GOAL_KEY = "novel-workbench.chapter-goals.v1";

export function defaultTypography(): TypographySettings {
  return {
    fontSize: null,
    lineHeight: null,
    maxWidth: null,
    fontFamily: "serif",
    typewriter: false,
    focusMode: false,
  };
}

function clampNumber(raw: unknown, min: number, max: number): number | null {
  if (raw === null || raw === undefined) return null;
  const n = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isFinite(n)) return null;
  return Math.min(max, Math.max(min, n));
}

export function normalizeTypography(raw: unknown): TypographySettings {
  const base = defaultTypography();
  if (typeof raw !== "object" || raw === null) return base;
  const r = raw as Record<string, unknown>;
  return {
    fontSize: clampNumber(r.fontSize, 12, 32),
    lineHeight: clampNumber(r.lineHeight, 1.2, 3),
    maxWidth: clampNumber(r.maxWidth, 320, 2400),
    fontFamily: r.fontFamily === "sans" ? "sans" : "serif",
    typewriter: r.typewriter === true,
    focusMode: r.focusMode === true,
  };
}

export function loadTypography(): TypographySettings {
  try {
    const raw = localStorage.getItem(TYPOGRAPHY_KEY);
    if (!raw) return defaultTypography();
    return normalizeTypography(JSON.parse(raw));
  } catch (err) {
    console.warn("load typography failed", err);
    return defaultTypography();
  }
}

const typographyListeners = new Set<() => void>();

export function subscribeTypography(listener: () => void): () => void {
  typographyListeners.add(listener);
  return () => {
    typographyListeners.delete(listener);
  };
}

export function saveTypography(patch: Partial<TypographySettings>): TypographySettings {
  const next = normalizeTypography({ ...loadTypography(), ...patch });
  try {
    localStorage.setItem(TYPOGRAPHY_KEY, JSON.stringify(next));
  } catch (err) {
    console.warn("save typography failed", err);
  }
  applyTypography(next);
  typographyListeners.forEach((listener) => {
    try {
      listener();
    } catch (err) {
      console.error("typography listener failed", err);
    }
  });
  return next;
}

/** 把当前设置写成 :root 上的内联 CSS 变量；null 表示恢复样式表默认值。 */
export function applyTypography(next: TypographySettings): void {
  const root = document.documentElement;
  const set = (name: string, value: string | null) => {
    if (value === null) root.style.removeProperty(name);
    else root.style.setProperty(name, value);
  };
  set("--editor-font-size", next.fontSize === null ? null : `${next.fontSize}px`);
  set("--editor-line-height", next.lineHeight === null ? null : String(next.lineHeight));
  set("--editor-max-width", next.maxWidth === null ? null : `${next.maxWidth}px`);
  set(
    "--editor-font-family",
    next.fontFamily === "sans" ? SANS_STACK : SERIF_STACK,
  );
  root.dataset.editorFont = next.fontFamily;
}

/* ---------- 章节字数目标 ---------- */

type GoalMap = Record<string, number>;

function loadGoalMap(): GoalMap {
  try {
    const raw = localStorage.getItem(GOAL_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) return {};
    const map: GoalMap = {};
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      const n = clampNumber(value, 0, 1_000_000);
      if (n !== null && n > 0) map[key] = Math.round(n);
    }
    return map;
  } catch (err) {
    console.warn("load chapter goals failed", err);
    return {};
  }
}

export function loadChapterGoal(chapterId: string): number | null {
  if (!chapterId) return null;
  const value = loadGoalMap()[chapterId];
  return typeof value === "number" && value > 0 ? value : null;
}

/** 传 null 清除目标；目标必须是正整数。 */
export function saveChapterGoal(chapterId: string, target: number | null): void {
  if (!chapterId) return;
  const map = loadGoalMap();
  if (target === null || !Number.isFinite(target) || target <= 0) delete map[chapterId];
  else map[chapterId] = Math.round(target);
  try {
    localStorage.setItem(GOAL_KEY, JSON.stringify(map));
  } catch (err) {
    console.warn("save chapter goal failed", err);
  }
}
