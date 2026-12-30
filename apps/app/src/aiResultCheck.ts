/**
 * 润色 / 纠错 / 去AI味结果的本地校验：字数偏差与新增内容。
 * 提示词里的「不要新增原文没有的内容、篇幅与原文接近」是软约束，
 * 这里把它变成可度量的硬校验，命中时提示并给出「按约束重试」。
 */

export type AiResultCheck = {
  /** 原文可见字数（不含标点空白） */
  sourceChars: number;
  /** 结果可见字数 */
  resultChars: number;
  /** 结果字数 / 原文字数 */
  ratio: number;
  /** 字数偏差超过 30% */
  lengthOff: boolean;
  /** 结果里原文与上下文都没有的连续片段（按长度降序，最多 3 条） */
  newRuns: string[];
  newChars: number;
  /** 新增片段字数 / 结果字数 */
  newRatio: number;
  /** 是否需要提示用户 */
  warn: boolean;
  message: string;
};

const KEEP_RE = /[^一-鿿A-Za-z0-9]/g;

function normalize(text: string): string {
  return text.replace(KEEP_RE, "");
}

function bigrams(text: string): Set<string> {
  const set = new Set<string>();
  for (let i = 0; i + 1 < text.length; i += 1) set.add(text.slice(i, i + 2));
  return set;
}

/** 长度偏差阈值：结果字数偏离原文超过 30% 视为越界。 */
const LENGTH_TOLERANCE = 0.3;
/** 新增片段至少这么长才计入（避免把正常换词算成新增）。 */
const MIN_RUN_CHARS = 3;

export function checkAiResult(source: string, result: string, context = ""): AiResultCheck {
  const src = normalize(source);
  const res = normalize(result);
  const sourceChars = src.length;
  const resultChars = res.length;
  const ratio = sourceChars > 0 ? resultChars / sourceChars : 1;
  const lengthOff =
    sourceChars > 0 && Math.abs(resultChars - sourceChars) / sourceChars > LENGTH_TOLERANCE;

  const known = bigrams(`${src}${normalize(context)}`);
  // 一个字符算「新」：它与后一个字符、以及它与前一个字符组成的二元组都不在已知集合里。
  const isNew = new Array<boolean>(resultChars).fill(false);
  for (let i = 0; i < resultChars; i += 1) {
    const forward = res.slice(i, i + 2);
    const backward = i > 0 ? res.slice(i - 1, i + 1) : "";
    const forwardUnknown = forward.length === 2 ? !known.has(forward) : false;
    const backwardUnknown = backward ? !known.has(backward) : forwardUnknown;
    if (forwardUnknown && backwardUnknown) isNew[i] = true;
  }

  const runs: string[] = [];
  let start = -1;
  for (let i = 0; i <= resultChars; i += 1) {
    const flag = i < resultChars && isNew[i];
    if (flag && start < 0) start = i;
    if (!flag && start >= 0) {
      const run = res.slice(start, i);
      if (run.length >= MIN_RUN_CHARS) runs.push(run);
      start = -1;
    }
  }
  runs.sort((a, b) => b.length - a.length);
  const newRuns = runs.slice(0, 3);
  const newChars = runs.reduce((sum, run) => sum + run.length, 0);
  const newRatio = resultChars > 0 ? newChars / resultChars : 0;
  const warnNew = newChars >= 6 || newRatio >= 0.25;

  const parts: string[] = [];
  if (lengthOff) {
    parts.push(
      resultChars > sourceChars
        ? `字数比原文多 ${Math.round((ratio - 1) * 100)}%（原文 ${sourceChars} 字，结果 ${resultChars} 字）`
        : `字数比原文少 ${Math.round((1 - ratio) * 100)}%（原文 ${sourceChars} 字，结果 ${resultChars} 字）`,
    );
  }
  if (warnNew) {
    parts.push(`新增了原文没有的内容${newRuns.length ? `：${newRuns.join("、")}` : ""}`);
  }

  return {
    sourceChars,
    resultChars,
    ratio,
    lengthOff,
    newRuns,
    newChars,
    newRatio,
    warn: lengthOff || warnNew,
    message: parts.join("；"),
  };
}

/** 生成「按约束重试」用的补充指令。 */
export function buildConstraintInstruction(check: AiResultCheck): string {
  const lines = ["【本次补充约束，必须严格遵守】"];
  if (check.lengthOff) {
    const low = Math.max(1, Math.round(check.sourceChars * (1 - LENGTH_TOLERANCE)));
    const high = Math.max(low + 1, Math.round(check.sourceChars * (1 + LENGTH_TOLERANCE)));
    lines.push(
      `原文 ${check.sourceChars} 字，上次输出 ${check.resultChars} 字；本次必须控制在 ${low}–${high} 字之间。`,
    );
  }
  if (check.newRuns.length) {
    lines.push(`不得出现原文与上下文里没有的内容，尤其不要出现：${check.newRuns.join("、")}。`);
  }
  lines.push("只输出改写后的文本，不要解释。");
  return lines.join("\n");
}
