import { useEffect, useMemo, useState } from "react";
import {
  searchChapters,
  type ChapterMatch,
  type ChapterSearchResult,
  type SearchableChapter,
} from "./editorTools";

export type EditorToolsTab = "format" | "search" | "replace";

export type SearchJumpRequest = {
  chapterId: string;
  matchIndex: number;
  query: string;
  caseSensitive: boolean;
};

export type ReplaceRequest = {
  query: string;
  replacement: string;
  caseSensitive: boolean;
  scope: "chapter" | "book";
  /** 仅本章逐处替换时传入：要替换的匹配序号（从 0 开始）。 */
  matchIndex?: number;
};

type EditToolsPanelProps = {
  initialTab: EditorToolsTab;
  /** 宽屏有侧栏时由侧栏承担排版 / 搜索 / 替换切换，隐藏页内重复标签。 */
  showTabs?: boolean;
  chapterCount: number;
  busy?: boolean;
  getChapters: () => SearchableChapter[];
  onJump: (request: SearchJumpRequest) => void;
  onTypesetCurrent: () => void | Promise<void>;
  onRequestTypesetAll: () => void;
  onRequestReplace: (request: ReplaceRequest) => void;
};

function ScopeSwitch({
  value,
  onChange,
}: {
  value: "chapter" | "book";
  onChange: (value: "chapter" | "book") => void;
}) {
  return (
    <div className="tool-scope" role="group" aria-label="作用范围">
      <button
        type="button"
        className={value === "chapter" ? "on" : ""}
        onClick={() => onChange("chapter")}
      >
        仅本章
      </button>
      <button
        type="button"
        className={value === "book" ? "on" : ""}
        onClick={() => onChange("book")}
      >
        全书
      </button>
    </div>
  );
}

function MatchSnippet({ match }: { match: ChapterMatch }) {
  return (
    <>
      <span className="tool-match-before">
        {match.beforeTruncated ? "…" : ""}
        {match.before}
      </span>
      <mark>{match.match}</mark>
      <span className="tool-match-after">
        {match.after}
        {match.afterTruncated ? "…" : ""}
      </span>
    </>
  );
}

export default function EditToolsPanel({
  initialTab,
  showTabs = true,
  chapterCount,
  busy = false,
  getChapters,
  onJump,
  onTypesetCurrent,
  onRequestTypesetAll,
  onRequestReplace,
}: EditToolsPanelProps) {
  const [tab, setTab] = useState<EditorToolsTab>(initialTab);
  const [searchQuery, setSearchQuery] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [searchComposing, setSearchComposing] = useState(false);
  const [searchScope, setSearchScope] = useState<"chapter" | "book">("chapter");
  const [searchCase, setSearchCase] = useState(false);
  const [replaceQuery, setReplaceQuery] = useState("");
  const [debouncedReplace, setDebouncedReplace] = useState("");
  const [replaceComposing, setReplaceComposing] = useState(false);
  const [replaceWith, setReplaceWith] = useState("");
  const [replaceScope, setReplaceScope] = useState<"chapter" | "book">("chapter");
  const [replaceCase, setReplaceCase] = useState(false);
  const [expandedGroups, setExpandedGroups] = useState<Record<string, boolean>>({});
  const [localBusy, setLocalBusy] = useState(false);

  useEffect(() => {
    if (searchComposing) return;
    const timer = window.setTimeout(() => setDebouncedSearch(searchQuery), 160);
    return () => window.clearTimeout(timer);
  }, [searchQuery, searchComposing]);

  useEffect(() => {
    if (replaceComposing) return;
    const timer = window.setTimeout(() => setDebouncedReplace(replaceQuery), 160);
    return () => window.clearTimeout(timer);
  }, [replaceQuery, replaceComposing]);

  useEffect(() => {
    setExpandedGroups({});
  }, [debouncedSearch, searchScope]);

  const searchResults: ChapterSearchResult[] = useMemo(() => {
    if (tab !== "search" || !debouncedSearch) return [];
    const chapters = getChapters();
    const scoped =
      searchScope === "book" ? chapters : chapters.filter((chapter) => chapter.isCurrent);
    return searchChapters(scoped, debouncedSearch, searchCase);
  }, [tab, debouncedSearch, searchScope, searchCase, getChapters]);

  const searchTotal = useMemo(
    () => searchResults.reduce((sum, group) => sum + group.matches.length, 0),
    [searchResults],
  );

  const replaceResults: ChapterSearchResult[] = useMemo(() => {
    if (tab !== "replace" || !debouncedReplace) return [];
    const chapters = getChapters();
    const scoped =
      replaceScope === "book" ? chapters : chapters.filter((chapter) => chapter.isCurrent);
    return searchChapters(scoped, debouncedReplace, replaceCase);
  }, [tab, debouncedReplace, replaceScope, replaceCase, getChapters]);

  const replaceTotal = useMemo(
    () => replaceResults.reduce((sum, group) => sum + group.matches.length, 0),
    [replaceResults],
  );
  const replaceExamples = useMemo(
    () => replaceResults.flatMap((group) => group.matches).slice(0, 5),
    [replaceResults],
  );
  // 逐处替换：仅当前章的匹配有稳定的 matchIndex，可直接定位或单独替换。
  const chapterReplaceMatches = useMemo(() => {
    if (replaceScope !== "chapter") return [];
    const current = replaceResults.find((group) => group.isCurrent) ?? replaceResults[0];
    return current?.matches ?? [];
  }, [replaceResults, replaceScope]);

  const working = busy || localBusy;

  function switchTab(next: EditorToolsTab) {
    if (next === "replace" && !replaceQuery && searchQuery) {
      setReplaceQuery(searchQuery);
    }
    setTab(next);
  }

  function submitSearchJump(request: SearchJumpRequest) {
    onJump(request);
  }

  async function handleTypesetCurrent() {
    if (working) return;
    setLocalBusy(true);
    try {
      await onTypesetCurrent();
    } finally {
      setLocalBusy(false);
    }
  }

  function handleReplace() {
    if (working) return;
    if (!replaceQuery || replaceTotal === 0 || replaceQuery === replaceWith) return;
    onRequestReplace({
      query: replaceQuery,
      replacement: replaceWith,
      caseSensitive: replaceCase,
      scope: replaceScope,
    });
  }

  function handleReplaceOne(matchIndex: number) {
    if (working) return;
    if (!replaceQuery || replaceQuery === replaceWith) return;
    onRequestReplace({
      query: replaceQuery,
      replacement: replaceWith,
      caseSensitive: replaceCase,
      scope: "chapter",
      matchIndex,
    });
  }

  const replaceDisabled =
    working ||
    !replaceQuery ||
    replaceTotal === 0 ||
    replaceQuery === replaceWith;

  return (
    <div className="edit-tools-panel">
      {showTabs ? (
        <div className="tool-tabs" role="tablist" aria-label="编辑工具分类">
          <button
            type="button"
            role="tab"
            aria-selected={tab === "format"}
            className={tab === "format" ? "on" : ""}
            onClick={() => switchTab("format")}
          >
            排版
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "search"}
            className={tab === "search" ? "on" : ""}
            onClick={() => switchTab("search")}
          >
            搜索
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "replace"}
            className={tab === "replace" ? "on" : ""}
            onClick={() => switchTab("replace")}
          >
            替换
          </button>
        </div>
      ) : null}

        <div className="tool-sheet-body">
          {tab === "format" ? (
            <div className="tool-pane">
              <p className="tool-hint">
                统一正文格式：每段首行缩进 2 字符，两段之间隔一行；同时清理空段落和段首手打空格。标题、引用和列表保持原样。
              </p>
              <div className="typeset-preview" aria-hidden="true">
                <p>他推开门，风从院子里灌进来。</p>
                <p>“这么晚才回来？”屋里有人问。</p>
              </div>
              <button
                type="button"
                className="primary tool-main-btn"
                disabled={working}
                onClick={() => void handleTypesetCurrent()}
              >
                {working ? "处理中…" : "一键排版当前章"}
              </button>
              <button
                type="button"
                className="ghost tool-secondary-btn"
                disabled={working}
                onClick={onRequestTypesetAll}
              >
                应用到全书（{chapterCount} 章）
              </button>
              <p className="tool-note">
                缩进与段间距用排版样式实现，不会往正文插入空格或空段落；当前章排版可以撤销，全书排版前会再次确认。
              </p>
            </div>
          ) : null}

          {tab === "search" ? (
            <div className="tool-pane">
              <div className="tool-field-row">
                <span className="tool-field-label">搜索范围</span>
                <ScopeSwitch value={searchScope} onChange={setSearchScope} />
              </div>
              <div className="tool-input-wrap">
                <input
                  type="text"
                  className="tool-input"
                  value={searchQuery}
                  placeholder="搜索本章或全书正文…"
                  aria-label="搜索内容"
                  onCompositionStart={() => setSearchComposing(true)}
                  onCompositionEnd={(e) => {
                    setSearchComposing(false);
                    setSearchQuery(e.currentTarget.value);
                  }}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key !== "Enter") return;
                    e.preventDefault();
                    const first = searchResults[0]?.matches[0];
                    if (first && debouncedSearch) {
                      submitSearchJump({
                        chapterId: first.chapterId,
                        matchIndex: first.matchIndex,
                        query: debouncedSearch,
                        caseSensitive: searchCase,
                      });
                    }
                  }}
                />
                {searchQuery ? (
                  <button
                    type="button"
                    className="tool-input-clear"
                    aria-label="清空搜索"
                    onClick={() => {
                      setSearchQuery("");
                      setDebouncedSearch("");
                    }}
                  >
                    ×
                  </button>
                ) : null}
              </div>
              <label className="tool-check">
                <input
                  type="checkbox"
                  checked={searchCase}
                  onChange={(e) => setSearchCase(e.target.checked)}
                />
                <span>区分大小写</span>
              </label>

              {!debouncedSearch ? (
                <p className="tool-empty">输入要查找的字或词，本章搜索会显示上下文片段，点结果即可定位。</p>
              ) : searchTotal === 0 ? (
                <p className="tool-empty">没有找到「{debouncedSearch}」。</p>
              ) : (
                <>
                  <p className="tool-summary">
                    {searchScope === "book"
                      ? `全书共找到 ${searchTotal} 处，涉及 ${searchResults.length} 章`
                      : `本章共找到 ${searchTotal} 处`}
                  </p>
                  <div className="tool-result-list">
                    {searchResults.map((group) => {
                      const expanded = Boolean(expandedGroups[group.chapterId]);
                      const visible = expanded ? group.matches : group.matches.slice(0, 5);
                      return (
                        <section className="tool-result-group" key={group.chapterId}>
                          <div className="tool-result-head">
                            <span className="tool-result-chapter">{group.chapterTitle}</span>
                            {group.isCurrent ? <span className="tool-result-tag">当前章</span> : null}
                            <span className="tool-result-count">{group.matches.length} 处</span>
                          </div>
                          {visible.map((match) => (
                            <button
                              type="button"
                              key={match.matchIndex}
                              className="tool-result-item"
                              onClick={() =>
                                submitSearchJump({
                                  chapterId: match.chapterId,
                                  matchIndex: match.matchIndex,
                                  query: debouncedSearch,
                                  caseSensitive: searchCase,
                                })
                              }
                            >
                              <span className="tool-result-snippet">
                                <MatchSnippet match={match} />
                              </span>
                            </button>
                          ))}
                          {group.matches.length > 5 ? (
                            <button
                              type="button"
                              className="tool-result-more"
                              onClick={() =>
                                setExpandedGroups((prev) => ({
                                  ...prev,
                                  [group.chapterId]: !expanded,
                                }))
                              }
                            >
                              {expanded
                                ? "收起"
                                : `展开本章其余 ${group.matches.length - 5} 处`}
                            </button>
                          ) : null}
                        </section>
                      );
                    })}
                  </div>
                </>
              )}
            </div>
          ) : null}

          {tab === "replace" ? (
            <div className="tool-pane">
              <div className="tool-field-row">
                <span className="tool-field-label">替换范围</span>
                <ScopeSwitch value={replaceScope} onChange={setReplaceScope} />
              </div>
              <label className="tool-field">
                <span>查找内容</span>
                <div className="tool-input-wrap">
                  <input
                    type="text"
                    className="tool-input"
                    value={replaceQuery}
                    placeholder="要查找的字或词"
                    onCompositionStart={() => setReplaceComposing(true)}
                    onCompositionEnd={(e) => {
                      setReplaceComposing(false);
                      setReplaceQuery(e.currentTarget.value);
                    }}
                    onChange={(e) => setReplaceQuery(e.target.value)}
                  />
                  {replaceQuery ? (
                    <button
                      type="button"
                      className="tool-input-clear"
                      aria-label="清空查找内容"
                      onClick={() => {
                        setReplaceQuery("");
                        setDebouncedReplace("");
                      }}
                    >
                      ×
                    </button>
                  ) : null}
                </div>
              </label>
              <label className="tool-field">
                <span>替换为</span>
                <input
                  type="text"
                  className="tool-input"
                  value={replaceWith}
                  placeholder="留空表示删除"
                  onChange={(e) => setReplaceWith(e.target.value)}
                />
              </label>
              <label className="tool-check">
                <input
                  type="checkbox"
                  checked={replaceCase}
                  onChange={(e) => setReplaceCase(e.target.checked)}
                />
                <span>区分大小写</span>
              </label>

              {replaceQuery ? (
                replaceTotal === 0 ? (
                  <p className="tool-empty">没有找到「{replaceQuery}」。</p>
                ) : (
                  <>
                    <p className="tool-summary">
                      {replaceScope === "book"
                        ? `将在 ${replaceResults.length} 章中替换 ${replaceTotal} 处`
                        : `将在本章替换 ${replaceTotal} 处`}
                    </p>
                    {replaceScope === "book" && replaceExamples.length ? (
                      <div className="tool-replace-examples">
                        {replaceExamples.map((match) => (
                          <div className="tool-replace-example" key={`${match.chapterId}-${match.matchIndex}`}>
                            <span className="tool-result-chapter">{match.chapterTitle}</span>
                            <span className="tool-result-snippet">
                              <MatchSnippet match={match} />
                            </span>
                          </div>
                        ))}
                      </div>
                    ) : null}
                    {replaceQuery === replaceWith ? (
                      <p className="tool-note">查找内容和替换内容相同，无需替换。</p>
                    ) : null}
                  </>
                )
              ) : (
                <p className="tool-empty">输入要查找的字或词，再填写替换内容；替换为留空表示删除。</p>
              )}

              {replaceScope === "chapter" && replaceQuery && replaceTotal > 0 && replaceQuery !== replaceWith ? (
                <section className="replace-one-section" aria-label="逐处替换">
                  <div className="replace-one-head">
                    <span>逐处处理</span>
                    <span className="tool-hint">先定位确认上下文，再决定是否替换这一处；也可跳过看下一处。</span>
                  </div>
                  <div className="replace-one-list">
                    {chapterReplaceMatches.slice(0, 12).map((match) => (
                      <div className="replace-one-item" key={match.matchIndex}>
                        <button
                          type="button"
                          className="replace-one-locate"
                          title="定位到这一处"
                          onClick={() =>
                            submitSearchJump({
                              chapterId: match.chapterId,
                              matchIndex: match.matchIndex,
                              query: debouncedReplace,
                              caseSensitive: replaceCase,
                            })
                          }
                        >
                          <span className="replace-one-index">#{match.matchIndex + 1}</span>
                          <span className="tool-result-snippet">
                            <MatchSnippet match={match} />
                          </span>
                        </button>
                        <button
                          type="button"
                          className="ghost replace-one-btn"
                          disabled={working}
                          onClick={() => handleReplaceOne(match.matchIndex)}
                        >
                          替换此处
                        </button>
                      </div>
                    ))}
                    {chapterReplaceMatches.length > 12 ? (
                      <p className="tool-hint">
                        仅列出前 12 处，共 {chapterReplaceMatches.length} 处；也可直接用下方“替换本章全部”。
                      </p>
                    ) : null}
                  </div>
                </section>
              ) : null}

              {replaceScope === "book" && replaceQuery && replaceTotal > 0 ? (
                <p className="tool-hint replace-book-hint">
                  逐处替换仅支持当前章；跨章请用下方全书替换（执行前会再次确认）。
                </p>
              ) : null}

              <button
                type="button"
                className="primary tool-main-btn"
                disabled={replaceDisabled}
                onClick={handleReplace}
              >
                {working
                  ? "处理中…"
                  : replaceScope === "book"
                    ? `替换全书 ${replaceTotal} 处`
                    : `替换本章 ${replaceTotal} 处`}
              </button>
              <p className="tool-note">
                只替换正文，不动章节标题；保留段落结构和加粗、斜体等格式。全书替换前会再次确认。
              </p>
            </div>
          ) : null}
        </div>
    </div>
  );
}
