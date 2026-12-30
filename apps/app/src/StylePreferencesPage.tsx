import { useEffect, useMemo, useState } from "react";
import { useAndroidBack } from "./backNav";
import {
  buildStyleGuideReport,
  countDetectableStyleRules,
  countEnabledStyleRules,
  createCustomStyleRule,
  formatStyleTermsForInput,
  isDefaultStyleRule,
  loadStyleRules,
  parseStyleTerms,
  resetAllBuiltinStyleRules,
  resetBuiltinStyleRule,
  saveStyleRules,
  STYLE_ADVICE_MAX,
  STYLE_CATEGORIES,
  STYLE_CATEGORY_LABEL,
  STYLE_CATEGORY_SHORT,
  STYLE_RULES_MAX,
  STYLE_SEVERITY_LABEL,
  STYLE_TERM_MAX,
  STYLE_TERMS_PER_RULE,
  STYLE_TITLE_MAX,
  type StyleCategory,
  type StyleRule,
  type StyleSeverity,
} from "./stylePreferences";

type Filter = "all" | StyleCategory;

type RuleDraft = {
  mode: "new" | "edit";
  id: string;
  category: StyleCategory;
  title: string;
  severity: StyleSeverity;
  termsText: string;
  advice: string;
  enabled: boolean;
  builtin: boolean;
};

function draftFromRule(rule: StyleRule): RuleDraft {
  return {
    mode: "edit",
    id: rule.id,
    category: rule.category,
    title: rule.title,
    severity: rule.severity,
    termsText: formatStyleTermsForInput(rule.terms),
    advice: rule.advice,
    enabled: rule.enabled,
    builtin: rule.builtin,
  };
}

function StyleRuleDialog({
  draft,
  onCancel,
  onSave,
}: {
  draft: RuleDraft;
  onCancel: () => void;
  onSave: (draft: RuleDraft) => void;
}) {
  const [category, setCategory] = useState<StyleCategory>(draft.category);
  const [title, setTitle] = useState(draft.title);
  const [severity, setSeverity] = useState<StyleSeverity>(
    draft.category === "positive" ? "prefer" : draft.severity === "ban" ? "ban" : "careful",
  );
  const [termsText, setTermsText] = useState(draft.termsText);
  const [advice, setAdvice] = useState(draft.advice);
  const [error, setError] = useState("");

  useAndroidBack(() => {
    onCancel();
    return true;
  });

  const isPositive = category === "positive";
  const terms = isPositive ? [] : parseStyleTerms(termsText);

  function changeCategory(next: StyleCategory) {
    setCategory(next);
    setError("");
    if (next === "positive") {
      setSeverity("prefer");
      setTermsText("");
    } else if (severity === "prefer") {
      setSeverity("careful");
    }
  }

  function submit() {
    const t = title.trim();
    if (!t) {
      setError("请填写条目名称。");
      return;
    }
    const adviceText = advice.trim();
    if (isPositive && !adviceText) {
      setError("请填写优先方向的具体写法指引。");
      return;
    }
    if (!isPositive && terms.length === 0 && !adviceText) {
      setError("请至少填写检测词或替代说明，否则这条偏好不会起作用。");
      return;
    }
    if (parseStyleTerms(termsText).some((term) => term.length > STYLE_TERM_MAX)) {
      setError(`单个检测词最多 ${STYLE_TERM_MAX} 个字。`);
      return;
    }
    onSave({
      ...draft,
      category,
      title: t.slice(0, STYLE_TITLE_MAX),
      severity: isPositive ? "prefer" : severity,
      termsText: isPositive ? "" : terms.join("\n"),
      advice: adviceText.slice(0, STYLE_ADVICE_MAX),
    });
  }

  return (
    <div className="dialog-overlay prompt-dialog-overlay" onClick={onCancel}>
      <div
        className="dialog prompt-dialog style-dialog"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-label={draft.mode === "new" ? "新建行文偏好" : "编辑行文偏好"}
      >
        <h3>{draft.mode === "new" ? "新建行文偏好" : `编辑「${draft.title}」`}</h3>
        <label>
          <span>分类</span>
          <select
            value={category}
            onChange={(e) => changeCategory(e.target.value as StyleCategory)}
          >
            {STYLE_CATEGORIES.map((cat) => (
              <option value={cat} key={cat}>
                {STYLE_CATEGORY_LABEL[cat]}
              </option>
            ))}
          </select>
        </label>
        <label>
          <span>条目名称（最多 {STYLE_TITLE_MAX} 字）</span>
          <input
            autoFocus={draft.mode === "new"}
            value={title}
            maxLength={STYLE_TITLE_MAX}
            placeholder={
              isPositive ? "例如：用动作代替情绪形容词" : "例如：嘴角勾起 / 一抹笑意"
            }
            onChange={(e) => {
              setTitle(e.target.value);
              setError("");
            }}
          />
        </label>
        {!isPositive ? (
          <label>
            <span>级别</span>
            <select value={severity} onChange={(e) => setSeverity(e.target.value as StyleSeverity)}>
              <option value="careful">慎用 — 少用，避免密集出现</option>
              <option value="ban">禁用 — 尽量不要出现</option>
            </select>
          </label>
        ) : null}
        {!isPositive ? (
          <label>
            <span>检测词（可选，每行或用顿号、逗号分隔，最多 {STYLE_TERMS_PER_RULE} 个）</span>
            <textarea
              rows={3}
              value={termsText}
              placeholder={"例如：\n仿佛\n宛如\n犹如"}
              onChange={(e) => {
                setTermsText(e.target.value);
                setError("");
              }}
            />
          </label>
        ) : null}
        <p className="prompt-hint">
          {isPositive
            ? "优先表达只写进提示词，告诉 AI 应该优先采用什么写法，不做本地检测。"
            : `检测词按字面出现次数统计，用于生成提示词注入和结果复查；留空则只作为提示词规则（适合段落习惯类）。单个词最多 ${STYLE_TERM_MAX} 字。`}
        </p>
        <label>
          <span>{isPositive ? "优先方向 / 写法指引" : "替代方向或说明（可选）"}</span>
          <textarea
            rows={3}
            value={advice}
            maxLength={STYLE_ADVICE_MAX}
            placeholder={
              isPositive
                ? "例如：写‘指节攥得发白’而不是‘他非常愤怒’。"
                : "例如：换成更准的动词（挪、搁、蹭），或直接删掉。"
            }
            onChange={(e) => {
              setAdvice(e.target.value);
              setError("");
            }}
          />
        </label>
        {error ? (
          <div className="prompt-error" role="alert">
            {error}
          </div>
        ) : null}
        <div className="dialog-actions">
          <button type="button" className="ghost" onClick={onCancel}>
            取消
          </button>
          <button type="button" className="primary setting-action-btn" onClick={submit}>
            保存
          </button>
        </div>
      </div>
    </div>
  );
}

/** 设置主页里的入口卡片，只显示摘要，点击进入二级页面。 */
export function StylePreferencesEntry({ onOpen }: { onOpen: () => void }) {
  const [summary] = useState(() => {
    const rules = loadStyleRules();
    return {
      total: rules.length,
      enabled: countEnabledStyleRules(rules),
      detectable: countDetectableStyleRules(rules),
    };
  });
  return (
    <section>
      <h2 className="settings-section-title">行文偏好</h2>
      <div className="settings-card">
        <button type="button" className="style-entry" onClick={onOpen}>
          <span className="style-entry-text">
            <span className="setting-name">表达偏好与规避项</span>
            <span className="setting-desc">
              约定 AI 少用什么词句、避开哪些套路与雷人桥段，并告诉它优先怎么写。点右侧进入管理。
            </span>
            <span className="style-entry-meta">
              共 {summary.total} 条 · 已启用 {summary.enabled} 条 · 本地可检测 {summary.detectable} 条
            </span>
          </span>
          <span className="style-entry-arrow" aria-hidden="true">
            管理 ›
          </span>
        </button>
      </div>
    </section>
  );
}

export default function StylePreferencesPage({ onBack, embedded = false }: { onBack: () => void; embedded?: boolean }) {
  const [rules, setRules] = useState<StyleRule[]>(() => loadStyleRules());
  const [filter, setFilter] = useState<Filter>("all");
  const [query, setQuery] = useState("");
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [draft, setDraft] = useState<RuleDraft | null>(null);
  const [deleting, setDeleting] = useState<StyleRule | null>(null);
  const [resetOpen, setResetOpen] = useState(false);
  const [notice, setNotice] = useState("");

  useAndroidBack(() => {
    if (deleting) {
      setDeleting(null);
      return true;
    }
    if (resetOpen) {
      setResetOpen(false);
      return true;
    }
    return false;
  });

  useEffect(() => {
    if (!notice) return;
    const t = window.setTimeout(() => setNotice(""), 2600);
    return () => window.clearTimeout(t);
  }, [notice]);

  function persist(next: StyleRule[]) {
    setRules(saveStyleRules(next));
  }

  const enabledCount = countEnabledStyleRules(rules);
  const detectableCount = countDetectableStyleRules(rules);
  const guideReport = useMemo(() => buildStyleGuideReport(rules), [rules]);
  const reportClipped = guideReport.clippedAdviceIds.length;
  const reportOmitted = guideReport.omitted.length;
  const trimmedQuery = query.trim().toLowerCase();
  const isSearching = trimmedQuery.length > 0;

  function matchesQuery(rule: StyleRule): boolean {
    if (!trimmedQuery) return true;
    const haystack = [rule.title, rule.advice, ...rule.terms].join("\n").toLowerCase();
    return haystack.includes(trimmedQuery);
  }

  function rulesOfCategory(cat: StyleCategory): StyleRule[] {
    return rules.filter((rule) => rule.category === cat && matchesQuery(rule));
  }

  const visibleGroups = STYLE_CATEGORIES.filter((cat) => filter === "all" || filter === cat)
    .map((cat) => ({ cat, list: rulesOfCategory(cat) }))
    .filter((group) => group.list.length > 0);
  const visibleCount = visibleGroups.reduce((sum, group) => sum + group.list.length, 0);

  function categoryCount(cat: StyleCategory): number {
    return rules.filter((rule) => rule.category === cat).length;
  }

  function scrollToRule(id: string) {
    window.setTimeout(() => {
      const el = document.querySelector(`[data-style-id="${id}"]`);
      el?.scrollIntoView({ block: "nearest", behavior: "smooth" });
    }, 80);
  }

  function toggleExpand(rule: StyleRule) {
    const next = expandedId === rule.id ? null : rule.id;
    setExpandedId(next);
    if (next) scrollToRule(next);
  }

  function startNew() {
    if (rules.length >= STYLE_RULES_MAX) {
      setNotice(`最多保存 ${STYLE_RULES_MAX} 条行文偏好，请先删除不用的条目。`);
      return;
    }
    setNotice("");
    setDraft({
      mode: "new",
      id: "",
      category: filter === "all" ? "word" : filter,
      title: "",
      severity: filter === "positive" ? "prefer" : "careful",
      termsText: "",
      advice: "",
      enabled: true,
      builtin: false,
    });
  }

  function toggleRule(rule: StyleRule) {
    persist(rules.map((r) => (r.id === rule.id ? { ...r, enabled: !r.enabled } : r)));
  }

  function saveDraft(d: RuleDraft) {
    if (d.mode === "new") {
      const item = createCustomStyleRule({
        category: d.category,
        title: d.title,
        severity: d.severity,
        terms: parseStyleTerms(d.termsText),
        advice: d.advice,
      });
      persist([...rules, item]);
      setFilter(d.category);
      setQuery("");
      setExpandedId(item.id);
      setNotice(`已新建「${item.title}」`);
      scrollToRule(item.id);
    } else {
      persist(
        rules.map((rule) =>
          rule.id === d.id
            ? {
                ...rule,
                category: d.category,
                title: d.title,
                severity: d.category === "positive" ? "prefer" : d.severity,
                terms: d.category === "positive" ? [] : parseStyleTerms(d.termsText),
                advice: d.advice,
                enabled: d.enabled,
              }
            : rule,
        ),
      );
      setExpandedId(d.id);
      setNotice(`已保存「${d.title}」`);
    }
    setDraft(null);
  }

  function resetBuiltin(rule: StyleRule) {
    const def = resetBuiltinStyleRule(rule.id);
    if (!def) return;
    persist(rules.map((r) => (r.id === rule.id ? def : r)));
    setNotice(`已恢复「${def.title}」的默认内容`);
  }

  function confirmDelete() {
    if (!deleting) return;
    persist(rules.filter((r) => r.id !== deleting.id));
    if (expandedId === deleting.id) setExpandedId(null);
    setNotice(`已删除「${deleting.title}」`);
    setDeleting(null);
  }

  function confirmReset() {
    persist(resetAllBuiltinStyleRules(rules));
    setResetOpen(false);
    setExpandedId(null);
    setNotice("已恢复全部内置条目，自定义条目已保留");
  }

  return (
    <div className={embedded ? "style-page settings-embedded" : "screen style-page"}>
      <div className="style-page-top">
        <header className="style-page-head">
          {embedded ? (
            <span className="guide-head-spacer" aria-hidden="true" />
          ) : (
            <button type="button" className="ws-back" onClick={onBack}>
              ← 设置
            </button>
          )}
          <h1>行文偏好</h1>
          <button type="button" className="primary style-new-btn" onClick={startNew}>
            ＋ 新建
          </button>
        </header>
        <div className="style-search-row">
          <input
            type="search"
            className="style-search"
            value={query}
            placeholder="搜索名称、检测词或说明…"
            aria-label="搜索行文偏好"
            onChange={(e) => setQuery(e.target.value)}
          />
          {query ? (
            <button type="button" className="style-search-clear" onClick={() => setQuery("")}>
              清空
            </button>
          ) : null}
        </div>
        <div className="style-filter-row" role="tablist" aria-label="按分类筛选">
          <button
            type="button"
            role="tab"
            aria-selected={filter === "all"}
            className={`style-chip${filter === "all" ? " on" : ""}`}
            onClick={() => setFilter("all")}
          >
            全部 {rules.length}
          </button>
          {STYLE_CATEGORIES.map((cat) => (
            <button
              type="button"
              role="tab"
              key={cat}
              aria-selected={filter === cat}
              className={`style-chip${filter === cat ? " on" : ""}`}
              onClick={() => setFilter(cat)}
            >
              {STYLE_CATEGORY_SHORT[cat]} {categoryCount(cat)}
            </button>
          ))}
        </div>
      </div>

      <div className="style-page-summary">
        <span>
          共 {rules.length} 条 · 已启用 {enabledCount} 条 · 参与本地检测 {detectableCount} 条
        </span>
        <button type="button" className="prompt-link-btn" onClick={() => setResetOpen(true)}>
          恢复内置默认
        </button>
      </div>
      <div className={`style-budget-card${reportOmitted > 0 ? " warn" : ""}`}>
        <div className="style-budget-head">
          <span>
            提示词预算：已注入 {guideReport.injectedCount} / 已启用 {guideReport.activeCount} 条
          </span>
          <span className="style-budget-num">
            {guideReport.text.length} / {guideReport.maxChars} 字（剩余 {guideReport.remainingChars} 字）
          </span>
        </div>
        <div className="style-budget-track" aria-hidden="true">
          <span
            style={{
              width: `${Math.min(100, Math.round((guideReport.text.length / guideReport.maxChars) * 100))}%`,
            }}
          />
        </div>
        <p className="style-budget-desc">
          {reportOmitted > 0
            ? `预算不足：有 ${reportOmitted} 条启用规则未写入提示词（${guideReport.omitted.slice(0, 3).join("、")}${reportOmitted > 3 ? " 等" : ""}）。建议精简说明或停用不常用条目。`
            : reportClipped > 0
              ? `有 ${reportClipped} 条规则的替代说明因单条长度限制被压缩后注入，完整说明仍保留在下方列表。`
              : "所有已启用规则均已完整注入。单条说明超过 80 字会按 80 字预算优先压缩，仍放不下时再缩短或省略，不会静默丢失。"}
        </p>
        <details className="style-guide-preview">
          <summary>预览实际发送给 AI 的行文偏好（{guideReport.text.length} 字）</summary>
          <pre>{guideReport.text || "当前没有启用的行文偏好。"}</pre>
          <button
            type="button"
            className="style-action-btn"
            disabled={!guideReport.text}
            onClick={() => {
              void navigator.clipboard
                ?.writeText(guideReport.text)
                .then(() => setNotice("已复制行文偏好提示词"))
                .catch(() => setNotice("复制失败，请长按选择文本复制"));
            }}
          >
            复制提示词
          </button>
        </details>
      </div>
      {notice ? (
        <p className="prompt-notice style-page-notice" role="status">
          {notice}
        </p>
      ) : null}
      {isSearching ? (
        <p className="style-result-count">
          搜索「{query.trim()}」：找到 {visibleCount} 条
        </p>
      ) : null}

      <main className="style-page-body">
        {visibleGroups.length === 0 ? (
          <div className="style-empty">
            {isSearching
              ? "没有找到匹配的条目，换个关键词或清空搜索试试。"
              : "这个分类还没有条目，可以点右上角「新建」添加。"}
          </div>
        ) : (
          visibleGroups.map(({ cat, list }) => (
            <section className="style-group" key={cat}>
              <div className="style-group-head">
                <span>{STYLE_CATEGORY_LABEL[cat]}</span>
                <span>{isSearching ? `匹配 ${list.length} 条` : `${list.length} 条`}</span>
              </div>
              <div className="prompt-list style-list">
                {list.map((rule) => {
                  const modified = rule.builtin && !isDefaultStyleRule(rule);
                  const open = expandedId === rule.id;
                  return (
                    <div
                      className={`prompt-item style-item style-row${rule.enabled ? "" : " off"}${open ? " open" : ""}`}
                      key={rule.id}
                      data-style-id={rule.id}
                    >
                      <div className="style-row-main">
                        <button
                          type="button"
                          role="switch"
                          aria-checked={rule.enabled}
                          aria-label={`${rule.enabled ? "停用" : "启用"}「${rule.title}」`}
                          className={`style-switch${rule.enabled ? " on" : ""}`}
                          onClick={() => toggleRule(rule)}
                        >
                          <span className="style-switch-knob" aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          className="style-row-toggle"
                          aria-expanded={open}
                          onClick={() => toggleExpand(rule)}
                        >
                          <span className="style-row-name">{rule.title}</span>
                          <span className="style-row-tags">
                            <span className={`prompt-item-tag sev-${rule.severity}`}>
                              {STYLE_SEVERITY_LABEL[rule.severity]}
                            </span>
                            {!rule.builtin ? (
                              <span className="prompt-item-tag custom">自定</span>
                            ) : modified ? (
                              <span className="prompt-item-tag">已改</span>
                            ) : null}
                          </span>
                          <span className="style-row-chevron" aria-hidden="true">
                            ▾
                          </span>
                        </button>
                      </div>
                      {open ? (
                        <div className="style-row-detail">
                          <div className="style-detail-meta">
                            {STYLE_CATEGORY_LABEL[rule.category]} · {rule.builtin ? "内置条目" : "自定义条目"}
                            {rule.threshold && rule.threshold > 1
                              ? ` · 单条满 ${rule.threshold} 次提示`
                              : ""}
                          </div>
                          {rule.terms.length > 0 || (rule.patterns?.length ?? 0) > 0 ? (
                            <>
                              <div className="style-term-chips">
                                {rule.terms.map((term) => (
                                  <span className="style-term-chip" key={term}>
                                    {term}
                                  </span>
                                ))}
                                {rule.patterns && rule.patterns.length > 0 ? (
                                  <span className="style-term-chip pattern">
                                    句式正则 ×{rule.patterns.length}
                                  </span>
                                ) : null}
                              </div>
                              {rule.patterns && rule.patterns.length > 0 ? (
                                <div className="style-item-terms">
                                  除检测词外，还会按句式正则识别变体表达（内置规则）。
                                </div>
                              ) : null}
                            </>
                          ) : (
                            <div className="style-item-terms">
                              {rule.category === "positive"
                                ? "正面写作方向，仅写入提示词，不做本地检测"
                                : "仅写入提示词，不做本地检测"}
                            </div>
                          )}
                          {rule.advice ? (
                            <div className="style-item-advice">{rule.advice}</div>
                          ) : null}
                          <div className="style-row-actions">
                            <button
                              type="button"
                              className="style-action-btn"
                              onClick={() => setDraft(draftFromRule(rule))}
                            >
                              编辑
                            </button>
                            {rule.builtin && modified ? (
                              <button
                                type="button"
                                className="style-action-btn"
                                onClick={() => resetBuiltin(rule)}
                              >
                                恢复默认
                              </button>
                            ) : null}
                            <button
                              type="button"
                              className="style-action-btn danger"
                              onClick={() => setDeleting(rule)}
                            >
                              删除
                            </button>
                          </div>
                        </div>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            </section>
          ))
        )}
        <p className="backup-hint">
          点条目可展开检测词、替代说明和编辑按钮；左侧开关立即生效。启用规则会按「必须避开 → 优先这样写 → 少用慎用」排成不超过 {guideReport.maxChars} 字的摘要交给 AI；生成后用检测词、内置句式正则与段落节奏规则复查并标出命中词和原句。修改后回到写作页重新进入作品生效。
        </p>
      </main>

      {draft ? (
        <StyleRuleDialog draft={draft} onCancel={() => setDraft(null)} onSave={saveDraft} />
      ) : null}

      {deleting ? (
        <div className="dialog-overlay" onClick={() => setDeleting(null)}>
          <div className="dialog" onClick={(e) => e.stopPropagation()}>
            <h3>删除行文偏好</h3>
            <p className="dialog-message">
              {deleting.builtin
                ? `确定删除内置条目「${deleting.title}」吗？删除后它不再参与提示和本地检测，也不会随版本更新自动恢复；之后可点「恢复内置默认」找回。`
                : `确定删除自定义条目「${deleting.title}」吗？删除后不会再参与提示和本地检测。`}
            </p>
            <div className="dialog-actions">
              <button type="button" className="ghost" onClick={() => setDeleting(null)}>
                取消
              </button>
              <button type="button" className="danger-solid setting-action-btn" onClick={confirmDelete}>
                删除
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {resetOpen ? (
        <div className="dialog-overlay" onClick={() => setResetOpen(false)}>
          <div className="dialog" onClick={(e) => e.stopPropagation()}>
            <h3>恢复内置默认</h3>
            <p className="dialog-message">
              会把全部内置条目恢复为默认内容并取消隐藏；你新建的自定义条目会保留。此操作不可撤销。
            </p>
            <div className="dialog-actions">
              <button type="button" className="ghost" onClick={() => setResetOpen(false)}>
                取消
              </button>
              <button type="button" className="primary setting-action-btn" onClick={confirmReset}>
                恢复默认
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
