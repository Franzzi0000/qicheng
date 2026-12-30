import { useEffect, useRef, useState } from "react";
import { useAndroidBack } from "./backNav";
import { useSwipeDismiss } from "./useSwipeDismiss";
import { searchEverything, type GlobalSearchKind, type GlobalSearchResult } from "./db";

type GlobalSearchSheetProps = {
  onClose: () => void;
  onOpenResult: (result: GlobalSearchResult) => void;
};

const KIND_LABEL: Record<GlobalSearchKind, string> = {
  work: "作品",
  chapter: "章节",
  foreshadowing: "伏笔",
  character: "人物",
  lore: "世界观",
  resource: "资料",
  outline: "大纲",
  inspiration: "灵感",
};

export default function GlobalSearchSheet({ onClose, onOpenResult }: GlobalSearchSheetProps) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<GlobalSearchResult[]>([]);
  const [searching, setSearching] = useState(false);
  const [searchedQuery, setSearchedQuery] = useState("");
  const sheetRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const seqRef = useRef(0);
  const { dragY, dragging } = useSwipeDismiss(sheetRef, true, onClose, ".search-body");

  useAndroidBack(() => {
    onClose();
    return true;
  });

  useEffect(() => {
    const timer = window.setTimeout(() => inputRef.current?.focus(), 80);
    return () => window.clearTimeout(timer);
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (event.isComposing || event.keyCode === 229) return;
      event.preventDefault();
      onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  useEffect(() => {
    const q = query.trim();
    const seq = ++seqRef.current;
    if (!q) {
      setResults([]);
      setSearchedQuery("");
      setSearching(false);
      return;
    }
    setSearching(true);
    const timer = window.setTimeout(() => {
      searchEverything(q)
        .then((list) => {
          if (seqRef.current !== seq) return;
          setResults(list);
          setSearchedQuery(q);
        })
        .catch((err) => {
          console.error("global search failed", err);
          if (seqRef.current !== seq) return;
          setResults([]);
          setSearchedQuery(q);
        })
        .finally(() => {
          if (seqRef.current === seq) setSearching(false);
        });
    }, 180);
    return () => window.clearTimeout(timer);
  }, [query]);

  const trimmed = query.trim();

  return (
    <div className="overlay search-overlay" onClick={onClose}>
      <div
        ref={sheetRef}
        className={`sheet search-sheet${dragging ? " dragging" : ""}`}
        style={{ transform: `translateY(${dragY}px)` }}
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-label="全局搜索"
      >
        <div className="sheet-handle" />
        <div className="search-head">
          <div className="search-input-wrap">
            <span className="search-input-icon" aria-hidden="true">⌕</span>
            <input
              ref={inputRef}
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索作品、章节、伏笔、人物、设定、灵感和资料"
              aria-label="搜索关键词"
              enterKeyHint="search"
            />
            {query ? (
              <button
                type="button"
                className="search-clear-btn"
                aria-label="清空搜索"
                onClick={() => {
                  setQuery("");
                  inputRef.current?.focus();
                }}
              >
                ×
              </button>
            ) : null}
          </div>
          <button type="button" className="ghost search-cancel-btn" onClick={onClose}>
            取消
          </button>
        </div>

        <div className="search-body">
          {!trimmed ? (
            <div className="search-hint">
              <p>全书搜索</p>
              <span>输入关键词，查找作品书名与简介、章节标题与正文、人物、世界观、资料、大纲和灵感（含全局灵感库）。</span>
            </div>
          ) : searching && results.length === 0 ? (
            <p className="search-status">正在搜索…</p>
          ) : trimmed && searchedQuery === trimmed && results.length === 0 ? (
            <div className="search-empty">
              <p>没有找到“{trimmed}”</p>
              <span>换一个更短的关键词试试，例如人物名、地名或章节里的一个词。</span>
            </div>
          ) : (
            <>
              <p className="search-count">
                {searching ? "搜索中…" : `共 ${results.length} 条结果`}
              </p>
              <div className="search-results">
                {results.map((r) => (
                  <button
                    type="button"
                    key={r.key}
                    className="search-result"
                    onClick={() => onOpenResult(r)}
                  >
                    <span className="search-result-top">
                      <span className={`search-kind ${r.kind}`}>{KIND_LABEL[r.kind]}</span>
                      <span className="search-result-title">{r.title}</span>
                      <span className="search-result-arrow" aria-hidden="true">›</span>
                    </span>
                    <span className="search-result-sub">{r.subtitle}</span>
                    {r.snippet ? <span className="search-result-snippet">{r.snippet}</span> : null}
                  </button>
                ))}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}