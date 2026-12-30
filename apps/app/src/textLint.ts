export type LintSeverity = "ban" | "careful";

/** 检测引擎只关心最小字段，规则表由 stylePreferences.ts 提供。 */
export type LintRuleInput = {
  id: string;
  title: string;
  categoryLabel: string;
  severity: LintSeverity;
  terms: string[];
  /** 同一词在该条内累计出现达到此次数才提示，默认 1。 */
  threshold?: number;
  /** 可选的结构化正则（只用于内置规则或后续扩展），例如「不是[^。！？]{0,16}而是」。 */
  patterns?: string[];
  /** 规则的建议写法，会随复查结果一起交给模型。 */
  advice?: string;
};

export type LintMatchTerm = {
  term: string;
  count: number;
};

export type LintOccurrence = {
  term: string;
  index: number;
  length: number;
  /** 命中位置前后的原文摘录，便于界面定位和给模型精确修改范围。 */
  context: string;
  kind?: "literal" | "pattern" | "structure";
};

export type LintHit = {
  id: string;
  label: string;
  category: string;
  severity: LintSeverity;
  count: number;
  matchedTerms: LintMatchTerm[];
  occurrences: LintOccurrence[];
  advice?: string;
};

const MAX_OCCURRENCES_PER_HIT = 8;
const CONTEXT_RADIUS = 14;

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function makeContext(text: string, index: number, length: number): string {
  const start = Math.max(0, index - CONTEXT_RADIUS);
  const end = Math.min(text.length, index + length + CONTEXT_RADIUS);
  const body = text.slice(start, end).replace(/\s+/g, " ").trim();
  return `${start > 0 ? "…" : ""}${body}${end < text.length ? "…" : ""}`;
}

function addOccurrence(
  list: LintOccurrence[],
  occurrence: LintOccurrence,
): void {
  if (list.length >= MAX_OCCURRENCES_PER_HIT) return;
  const duplicate = list.some(
    (item) =>
      item.index === occurrence.index &&
      item.length === occurrence.length &&
      item.term === occurrence.term,
  );
  if (!duplicate) list.push(occurrence);
}

function normalizeTextForStructure(text: string): string {
  return text.replace(/\r\n/g, "\n").replace(/[ \t\u3000\u00a0]+/g, " ");
}

/**
 * 结构类检查：只做确定性较高的段落节奏、段首/句首重复检测。
 * 这些习惯没有固定词表，单靠字面量永远检测不到。
 */
export function detectStructuralHits(source: string): LintHit[] {
  const text = normalizeTextForStructure(source).trim();
  if (!text) return [];
  const hits: LintHit[] = [];

  const paragraphs = text
    .split(/\n+/)
    .map((p) => p.trim())
    .filter(Boolean);
  if (paragraphs.length >= 4) {
    const lengths = paragraphs.map((p) => p.replace(/\s+/g, "").length);
    const mean = lengths.reduce((sum, n) => sum + n, 0) / lengths.length;
    if (mean >= 20) {
      const variance =
        lengths.reduce((sum, n) => sum + (n - mean) ** 2, 0) / lengths.length;
      const cv = Math.sqrt(variance) / mean;
      if (cv < 0.28) {
        hits.push({
          id: "ai-structure-rhythm",
          label: "段落节奏过于均匀",
          category: "结构检查",
          severity: "careful",
          count: 1,
          matchedTerms: [{ term: "段落长度差异过小", count: 1 }],
          occurrences: [
            {
              term: "段落节奏",
              index: 0,
              length: 0,
              context: `共 ${paragraphs.length} 段，平均每段约 ${Math.round(mean)} 字，长短段差异较小`,
              kind: "structure",
            },
          ],
          advice: "长短段、长短句交错，不要每段都差不多长；关键处可用一两个短段加速。",
        });
      }
    }
  }

  if (paragraphs.length >= 4) {
    const openingMap = new Map<string, { count: number; indices: number[] }>();
    paragraphs.forEach((p, index) => {
      const clean = p.replace(/^[“”"'‘’「」《》\s]+/, "");
      if (clean.length < 4) return;
      const opening = clean.slice(0, 4);
      const entry = openingMap.get(opening) ?? { count: 0, indices: [] };
      entry.count += 1;
      entry.indices.push(index);
      openingMap.set(opening, entry);
    });
    for (const [opening, entry] of openingMap) {
      if (entry.count >= 3) {
        hits.push({
          id: "ai-structure-opening",
          label: "段落开头重复",
          category: "结构检查",
          severity: "careful",
          count: entry.count,
          matchedTerms: [{ term: opening, count: entry.count }],
          occurrences: entry.indices.slice(0, MAX_OCCURRENCES_PER_HIT).map((index) => ({
            term: opening,
            index,
            length: opening.length,
            context: `第 ${index + 1} 段开头：「${paragraphs[index].slice(0, 24)}…」`,
            kind: "structure" as const,
          })),
          advice: "换一种进入画面的方式：直接从动作、对话或细节切入，不要反复用同一个起手式。",
        });
      }
    }
  }

  const sentences = text
    .split(/[。！？!?…]+/)
    .map((s) => s.replace(/^[\s“”"'‘’「」《》（）()]+/, "").trim())
    .filter((s) => s.length >= 6);
  if (sentences.length >= 6) {
    const openingMap = new Map<string, { count: number; indices: number[] }>();
    sentences.forEach((s, index) => {
      const opening = s.slice(0, 2);
      if (opening.length < 2) return;
      const entry = openingMap.get(opening) ?? { count: 0, indices: [] };
      entry.count += 1;
      entry.indices.push(index);
      openingMap.set(opening, entry);
    });
    for (const [opening, entry] of openingMap) {
      if (entry.count >= 4) {
        hits.push({
          id: `ai-structure-sentence-opening-${opening}`,
          label: "句首重复",
          category: "结构检查",
          severity: "careful",
          count: entry.count,
          matchedTerms: [{ term: `${opening}…`, count: entry.count }],
          occurrences: entry.indices.slice(0, MAX_OCCURRENCES_PER_HIT).map((index) => ({
            term: opening,
            index,
            length: opening.length,
            context: `第 ${index + 1} 句：「${sentences[index].slice(0, 28)}…」`,
            kind: "structure" as const,
          })),
          advice: "连续多句用同一开头会显得机械，改写其中几句，把动作或信息提前。",
        });
      }
    }
  }

  return hits;
}

/** 按规则表做字面量 + 可选正则 + 段落结构统计（只做提示，不替代语境判断）。 */
export function lintText(text: string, rules: LintRuleInput[]): LintHit[] {
  const clean = text.trim();
  if (!clean) return [];
  const hits: LintHit[] = [];
  for (const rule of rules) {
    const terms = Array.from(
      new Set(
        rule.terms
          .map((t) => t.trim())
          .filter(Boolean),
      ),
    );
    const patterns = Array.from(
      new Set((rule.patterns ?? []).map((p) => p.trim()).filter(Boolean)),
    );
    if (terms.length === 0 && patterns.length === 0) continue;

    const counts = new Map<string, number>();
    const occurrences: LintOccurrence[] = [];
    const seenSpans = new Set<string>();
    let count = 0;

    if (terms.length > 0) {
      // 同一规则内按“长词优先”合并匹配，避免「莫名」与「莫名的」重复计数。
      const sorted = [...terms].sort((a, b) => b.length - a.length);
      const canonical = new Map<string, string>();
      for (const term of terms) {
        const key = term.toLowerCase();
        if (!canonical.has(key)) canonical.set(key, term);
      }
      const pattern = new RegExp(sorted.map(escapeRegExp).join("|"), "gi");
      let match: RegExpExecArray | null;
      while ((match = pattern.exec(clean)) !== null) {
        const term = canonical.get(match[0].toLowerCase()) ?? match[0];
        counts.set(term, (counts.get(term) ?? 0) + 1);
        const spanKey = `${match.index}:${match[0].length}:literal`;
        if (!seenSpans.has(spanKey)) {
          seenSpans.add(spanKey);
          count += 1;
          addOccurrence(occurrences, {
            term,
            index: match.index,
            length: match[0].length,
            context: makeContext(clean, match.index, match[0].length),
            kind: "literal",
          });
        }
        if (match.index === pattern.lastIndex) pattern.lastIndex += 1;
      }
    }

    for (const source of patterns) {
      let regex: RegExp;
      try {
        regex = new RegExp(source, "g");
      } catch {
        continue;
      }
      let match: RegExpExecArray | null;
      let guard = 0;
      while ((match = regex.exec(clean)) !== null && guard < 2000) {
        guard += 1;
        if (!match[0]) {
          regex.lastIndex += 1;
          continue;
        }
        const canonicalTerm = match[0];
        counts.set(canonicalTerm, (counts.get(canonicalTerm) ?? 0) + 1);
        const spanKey = `${match.index}:${match[0].length}:pattern`;
        if (!seenSpans.has(spanKey)) {
          seenSpans.add(spanKey);
          count += 1;
          addOccurrence(occurrences, {
            term: canonicalTerm,
            index: match.index,
            length: match[0].length,
            context: makeContext(clean, match.index, match[0].length),
            kind: "pattern",
          });
        }
        if (match.index === regex.lastIndex) regex.lastIndex += 1;
      }
    }

    const threshold = Math.max(1, Math.floor(rule.threshold ?? 1));
    if (count >= threshold) {
      const matchedTerms: LintMatchTerm[] = [...counts.entries()].map(([term, c]) => ({
        term,
        count: c,
      }));
      matchedTerms.sort((a, b) => b.count - a.count);
      hits.push({
        id: rule.id,
        label: rule.title,
        category: rule.categoryLabel,
        severity: rule.severity,
        count,
        matchedTerms,
        occurrences,
        ...(rule.advice ? { advice: rule.advice } : {}),
      });
    }
  }
  return hits;
}

/** 合并规则命中和结构检查，按严重度与次数排序。 */
export function lintTextWithStructure(text: string, rules: LintRuleInput[]): LintHit[] {
  const combined = [...lintText(text, rules), ...detectStructuralHits(text)];
  return combined.sort((a, b) => {
    if (a.severity !== b.severity) return a.severity === "ban" ? -1 : 1;
    return b.count - a.count;
  });
}

export function lintTotal(hits: LintHit[]): number {
  return hits.reduce((sum, hit) => sum + hit.count, 0);
}

export function lintBanTotal(hits: LintHit[]): number {
  return hits
    .filter((hit) => hit.severity === "ban")
    .reduce((sum, hit) => sum + hit.count, 0);
}

/** 残留时需要自动再修一轮：禁用项 ≥1 处，或总命中 ≥3 处。 */
export function shouldRepairAfterLint(hits: LintHit[]): boolean {
  return lintBanTotal(hits) >= 1 || lintTotal(hits) >= 3;
}

function severityLabel(severity: LintSeverity): string {
  return severity === "ban" ? "禁用" : "慎用";
}

/** 给模型看的检测结果明细：规则 + 具体命中词 + 原句摘录 + 修改建议。 */
export function formatLintHits(hits: LintHit[]): string {
  if (!hits.length) return "未检测到明显命中";
  return hits
    .map((hit) => {
      const head = `- ${hit.label}（${hit.category} · ${severityLabel(hit.severity)}，${hit.count} 处）`;
      const terms = hit.matchedTerms
        .slice(0, 4)
        .map((item) => `${item.term}×${item.count}`)
        .join("、");
      const quotes = hit.occurrences
        .slice(0, 3)
        .map((item) => `“${item.context}”`)
        .join("；");
      const advice = hit.advice ? `；建议：${hit.advice}` : "";
      const parts = [head];
      if (terms) parts.push(`命中：${terms}`);
      if (quotes) parts.push(`原句：${quotes}`);
      return `${parts.join("｜")}${advice}`;
    })
    .join("\n");
}

/** 给界面提示看的紧凑摘要，例如「缓缓 ×2、仿佛 ×1」。 */
export function formatLintHitsShort(hits: LintHit[], maxItems = 3): string {
  if (!hits.length) return "";
  const parts: string[] = [];
  for (const hit of hits) {
    const top = hit.matchedTerms[0];
    const label = hit.matchedTerms.length === 1 && top ? top.term : hit.label;
    parts.push(`${label} ×${hit.count}`);
  }
  if (parts.length <= maxItems) return parts.join("、");
  return `${parts.slice(0, maxItems).join("、")} 等 ${hits.length} 类`;
}