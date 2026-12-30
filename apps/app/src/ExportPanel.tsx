import { useEffect, useMemo, useState } from "react";
import { exportManuscriptToFile, extractBlocks, type ManuscriptFormat } from "./manuscript";
import type { SearchableChapter } from "./editorTools";

type ExportPanelProps = {
  workId: string;
  workTitle: string;
  chapterCount: number;
  activeChapterId: string | null;
  getChapters: () => SearchableChapter[];
  onToast: (msg: string) => void;
};

type ExportRange = "all" | "volume" | "range" | "chapters";

const PREF_KEY = "novel-workbench.export-prefs.v1";

type ExportPrefs = {
  format: ManuscriptFormat;
  includeTitles: boolean;
  range: ExportRange;
  volumeId: string;
  startId: string;
  endId: string;
  selectedIds: string[];
  indent: "fullwidth" | "none";
  paragraphGap: boolean;
  keepManualIndent: boolean;
};

function dateStamp(d = new Date()): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}`;
}

function safeName(name: string): string {
  return name.replace(/[\\/:*?"<>|]/g, "_").replace(/\s+/g, " ").trim() || "未命名";
}

function loadPrefs(): Partial<ExportPrefs> {
  try {
    const raw = window.localStorage.getItem(PREF_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Partial<ExportPrefs>;
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

export default function ExportPanel({
  workId,
  workTitle,
  chapterCount,
  activeChapterId,
  getChapters,
  onToast,
}: ExportPanelProps) {
  const chapters = getChapters();
  const totalChapters = chapters.length || chapterCount;
  const initialPrefs = useMemo(() => loadPrefs(), []);

  const [format, setFormat] = useState<ManuscriptFormat>(() =>
    initialPrefs.format === "md" ? "md" : "txt",
  );
  const [includeTitles, setIncludeTitles] = useState(() => initialPrefs.includeTitles !== false);
  const [range, setRange] = useState<ExportRange>(() => {
    const r = initialPrefs.range;
    return r === "volume" || r === "range" || r === "chapters" ? r : "all";
  });
  const [volumeId, setVolumeId] = useState<string>(() => initialPrefs.volumeId ?? "");
  const [startId, setStartId] = useState<string>(() => initialPrefs.startId ?? "");
  const [endId, setEndId] = useState<string>(() => initialPrefs.endId ?? "");
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => {
    const ids = Array.isArray(initialPrefs.selectedIds)
      ? initialPrefs.selectedIds.filter((id): id is string => typeof id === "string")
      : [];
    return new Set(ids);
  });
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  const [indent, setIndent] = useState<"fullwidth" | "none">(() =>
    initialPrefs.indent === "none" ? "none" : "fullwidth",
  );
  const [paragraphGap, setParagraphGap] = useState(() => initialPrefs.paragraphGap !== false);
  const [keepManualIndent, setKeepManualIndent] = useState(
    () => initialPrefs.keepManualIndent !== false,
  );

  // 记住上次导出设置，同时清理已不存在的章节 / 分卷选择。
  useEffect(() => {
    const prefs: ExportPrefs = {
      format,
      includeTitles,
      range,
      volumeId,
      startId,
      endId,
      selectedIds: Array.from(selectedIds),
      indent,
      paragraphGap,
      keepManualIndent,
    };
    try {
      window.localStorage.setItem(PREF_KEY, JSON.stringify(prefs));
    } catch {
      // 隐私模式或存储满时忽略，不影响导出
    }
  }, [
    format,
    includeTitles,
    range,
    volumeId,
    startId,
    endId,
    selectedIds,
    indent,
    paragraphGap,
    keepManualIndent,
  ]);

  useEffect(() => {
    if (!chapters.length) return;
    const ids = new Set(chapters.map((ch) => ch.id));
    if (startId && !ids.has(startId)) setStartId(chapters[0].id);
    if (endId && !ids.has(endId)) setEndId(chapters[chapters.length - 1].id);
    setSelectedIds((prev) => {
      const next = new Set(Array.from(prev).filter((id) => ids.has(id)));
      return next.size === prev.size ? prev : next;
    });
    // 仅在章节集合变化时校验，避免输入过程中重置选择
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chapters.length, activeChapterId]);

  const volumeGroups = useMemo(() => {
    const groups: { id: string; title: string; chapters: SearchableChapter[] }[] = [];
    for (const ch of chapters) {
      const id = ch.volumeId ?? "__none__";
      let group = groups.find((g) => g.id === id);
      if (!group) {
        group = { id, title: ch.volumeTitle || "未分卷", chapters: [] };
        groups.push(group);
      }
      group.chapters.push(ch);
    }
    return groups;
  }, [chapters]);

  const effectiveVolumeId = volumeGroups.some((g) => g.id === volumeId)
    ? volumeId
    : (volumeGroups[0]?.id ?? "");

  const startIndex = Math.max(
    0,
    chapters.findIndex((ch) => ch.id === startId),
  );
  const endIndexRaw = chapters.findIndex((ch) => ch.id === endId);
  const endIndex = Math.max(startIndex, endIndexRaw >= 0 ? endIndexRaw : chapters.length - 1);
  const effectiveStartId = chapters[startIndex]?.id ?? "";
  const effectiveEndId = chapters[endIndex]?.id ?? "";

  // 结算本次导出的章节、文件名范围标签与预览信息
  const plan = useMemo(() => {
    let ids: string[] = [];
    let label = "正文";
    let previewTitle = `《${workTitle || "未命名作品"}》整部作品`;
    let singleMode = false;

    if (chapters.length === 0) {
      ids = [];
    } else if (range === "all") {
      ids = chapters.map((ch) => ch.id);
      previewTitle = `《${workTitle || "未命名作品"}》整部作品`;
    } else if (range === "volume") {
      const group = volumeGroups.find((g) => g.id === effectiveVolumeId) ?? volumeGroups[0];
      ids = group?.chapters.map((ch) => ch.id) ?? [];
      label = group?.title || "分卷";
      previewTitle = `《${workTitle || "未命名作品"}》「${group?.title || "未分卷"}」`;
    } else if (range === "range") {
      ids = chapters.slice(startIndex, endIndex + 1).map((ch) => ch.id);
      label = startIndex === endIndex ? `第${startIndex + 1}章` : `第${startIndex + 1}-${endIndex + 1}章`;
      previewTitle =
        startIndex === endIndex
          ? `《${workTitle || "未命名作品"}》「${chapters[startIndex]?.title || "未命名章节"}」`
          : `《${workTitle || "未命名作品"}》第 ${startIndex + 1}–${endIndex + 1} 章`;
    } else {
      ids = chapters.filter((ch) => selectedIds.has(ch.id)).map((ch) => ch.id);
      if (ids.length === 1) {
        const only = chapters.find((ch) => ch.id === ids[0]);
        label = only?.title || "未命名章节";
        singleMode = true;
        previewTitle = `《${workTitle || "未命名作品"}》「${label}」`;
      } else {
        label = `${ids.length}章选编`;
        previewTitle = `《${workTitle || "未命名作品"}》已选 ${ids.length} 章`;
      }
    }

    const filename = singleMode
      ? `${safeName(workTitle || "未命名作品")}-${safeName(label)}-${dateStamp()}.${format}`
      : `${safeName(workTitle || "未命名作品")}-${safeName(label)}-${dateStamp()}.${format}`;
    const date = new Date();
    const p = (n: number) => String(n).padStart(2, "0");
    const filenamePreview = `${safeName(workTitle || "未命名作品")}-${safeName(label)}-${date.getFullYear()}${p(date.getMonth() + 1)}${p(date.getDate())}.${format}`;
    return { ids, label, singleMode, previewTitle, filename, filenamePreview };
  }, [chapters, range, volumeGroups, effectiveVolumeId, startIndex, endIndex, selectedIds, workTitle, format]);

  const missingSelection =
    range === "chapters" && plan.ids.length === 0;

  // 正文排版预览：取本次导出的第一章，按当前缩进 / 段间设置渲染前 200 字。
  const contentPreview = useMemo(() => {
    const firstId = plan.ids[0];
    if (!firstId) return null;
    const chapter = chapters.find((ch) => ch.id === firstId);
    if (!chapter) return null;
    const blocks = extractBlocks(chapter.content, {
      indent,
      keepManualIndent,
      hardBreaks: format === "md",
    });
    if (!blocks.length) return null;
    const text = blocks.join(paragraphGap ? "\n\n" : "\n");
    return {
      title: chapter.title || "未命名章节",
      text: text.length > 200 ? `${text.slice(0, 200)}…` : text,
    };
  }, [plan.ids, chapters, indent, keepManualIndent, paragraphGap, format]);

  function toggleSelected(id: string) {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function chooseCurrentChapter() {
    if (!activeChapterId) return;
    setSelectedIds((prev) => {
      const next = new Set(prev);
      next.add(activeChapterId);
      return next;
    });
    setRange("chapters");
  }

  async function handleExport() {
    if (busy) return;
    if (chapters.length === 0 || plan.ids.length === 0) {
      setResult({ ok: false, text: "当前作品还没有可导出的章节。" });
      onToast("没有可导出的章节");
      return;
    }
    setBusy(true);
    setResult(null);
    try {
      const liveChapters = Object.fromEntries(
        getChapters().map((ch) => [ch.id, { title: ch.title, content: ch.content }]),
      );
      const res = await exportManuscriptToFile(workId, format, {
        includeTitles,
        chapterIds: plan.ids,
        filenameLabel: plan.label,
        liveChapters,
        indent,
        paragraphGap,
        keepManualIndent,
      });
      const formatLabel = format === "md" ? " Markdown" : " TXT";
      const summary =
        plan.ids.length === 1
          ? `${res.words} 字`
          : `${res.chapters} 章、${res.words} 字`;
      const text = `已导出${plan.previewTitle}${formatLabel}：${summary}，已保存为 ${res.filename}（${res.location}）`;
      setResult({ ok: true, text });
      onToast("正文已导出");
    } catch (err) {
      console.error("export manuscript failed", err);
      const message = err instanceof Error ? err.message : "导出失败，请重试。";
      setResult({ ok: false, text: message });
      onToast("导出失败，请重试");
    } finally {
      setBusy(false);
    }
  }

  const activeChapterTitle = chapters.find((ch) => ch.id === activeChapterId)?.title;

  return (
    <div className="tool-sheet-body export-body">
      <div className="export-card">
        <span className="export-card-label">当前作品</span>
        <strong className="export-card-title">{workTitle || "未命名作品"}</strong>
        <span className="export-card-sub">
          {totalChapters} 章 · 可选整本、按卷、起止章节或多选章节导出
        </span>
      </div>

      <div className="export-field">
        <span className="export-field-label">导出范围</span>
        <div className="export-range-grid" role="radiogroup" aria-label="导出范围">
          <button
            type="button"
            role="radio"
            aria-checked={range === "all"}
            className={`export-range-btn${range === "all" ? " active" : ""}`}
            onClick={() => setRange("all")}
          >
            <strong>整部作品</strong>
            <span>全部 {totalChapters} 章</span>
          </button>
          <button
            type="button"
            role="radio"
            aria-checked={range === "volume"}
            className={`export-range-btn${range === "volume" ? " active" : ""}`}
            disabled={!chapters.length}
            onClick={() => setRange("volume")}
          >
            <strong>按卷导出</strong>
            <span>{volumeGroups.length} 个分卷</span>
          </button>
          <button
            type="button"
            role="radio"
            aria-checked={range === "range"}
            className={`export-range-btn${range === "range" ? " active" : ""}`}
            disabled={!chapters.length}
            onClick={() => {
              if (!startId && chapters[0]) setStartId(chapters[0].id);
              if (!endId && chapters.length) setEndId(chapters[chapters.length - 1].id);
              setRange("range");
            }}
          >
            <strong>起止章节</strong>
            <span>从第几章到第几章</span>
          </button>
          <button
            type="button"
            role="radio"
            aria-checked={range === "chapters"}
            className={`export-range-btn${range === "chapters" ? " active" : ""}`}
            disabled={!chapters.length}
            onClick={() => setRange("chapters")}
          >
            <strong>多选章节</strong>
            <span>任意勾选要导出的章</span>
          </button>
        </div>

        {activeChapterId && activeChapterTitle ? (
          <button
            type="button"
            className="ghost export-current-btn"
            onClick={chooseCurrentChapter}
          >
            只导出当前章：{activeChapterTitle}
          </button>
        ) : null}

        {range === "volume" ? (
          <div className="export-chapter-field">
            <span className="export-chapter-label">选择分卷</span>
            <select
              className="export-chapter-select"
              aria-label="选择要导出的分卷"
              value={effectiveVolumeId}
              onChange={(e) => setVolumeId(e.target.value)}
            >
              {volumeGroups.map((group) => (
                <option key={group.id} value={group.id}>
                  {group.title}（{group.chapters.length} 章）
                </option>
              ))}
            </select>
          </div>
        ) : null}

        {range === "range" ? (
          <div className="export-range-pickers">
            <div className="export-chapter-field">
              <span className="export-chapter-label">起始章节</span>
              <select
                className="export-chapter-select"
                aria-label="起始章节"
                value={effectiveStartId}
                onChange={(e) => setStartId(e.target.value)}
              >
                {chapters.map((ch, index) => (
                  <option key={ch.id} value={ch.id}>
                    第{index + 1}章 · {ch.title || "未命名章节"}
                  </option>
                ))}
              </select>
            </div>
            <div className="export-chapter-field">
              <span className="export-chapter-label">结束章节</span>
              <select
                className="export-chapter-select"
                aria-label="结束章节"
                value={effectiveEndId}
                onChange={(e) => setEndId(e.target.value)}
              >
                {chapters.map((ch, index) => (
                  <option key={ch.id} value={ch.id}>
                    第{index + 1}章 · {ch.title || "未命名章节"}
                  </option>
                ))}
              </select>
            </div>
          </div>
        ) : null}

        {range === "chapters" ? (
          <div className="export-chapter-picker">
            <div className="export-picker-toolbar">
              <span className="export-chapter-label">
                已选 {plan.ids.length} / {chapters.length} 章
              </span>
              <span className="export-picker-actions">
                <button
                  type="button"
                  className="ghost export-picker-mini"
                  onClick={() => setSelectedIds(new Set(chapters.map((ch) => ch.id)))}
                >
                  全选
                </button>
                <button
                  type="button"
                  className="ghost export-picker-mini"
                  onClick={() => setSelectedIds(new Set())}
                >
                  清空
                </button>
              </span>
            </div>
            <div className="export-chapter-list" role="group" aria-label="选择要导出的章节">
              {chapters.map((ch, index) => {
                const checked = selectedIds.has(ch.id);
                return (
                  <button
                    type="button"
                    key={ch.id}
                    role="checkbox"
                    aria-checked={checked}
                    className={`export-chapter-option${checked ? " on" : ""}`}
                    onClick={() => toggleSelected(ch.id)}
                  >
                    <span className="export-chapter-check" aria-hidden="true">
                      {checked ? "✓" : ""}
                    </span>
                    <span className="export-chapter-opt-index">第{index + 1}章</span>
                    <span className="export-chapter-opt-title">{ch.title || "未命名章节"}</span>
                  </button>
                );
              })}
            </div>
            {missingSelection ? (
              <p className="tool-hint export-missing-hint">至少勾选一章，或在章节目录里用「导出本章」。</p>
            ) : null}
          </div>
        ) : null}
      </div>

      <div className="export-field">
        <span className="export-field-label">导出格式</span>
        <div className="export-format-row" role="radiogroup" aria-label="导出格式">
          <button
            type="button"
            role="radio"
            aria-checked={format === "txt"}
            className={`export-format-btn${format === "txt" ? " active" : ""}`}
            onClick={() => setFormat("txt")}
          >
            <strong>TXT 纯文本</strong>
            <span>适合发给朋友、投稿或导入其他软件</span>
          </button>
          <button
            type="button"
            role="radio"
            aria-checked={format === "md"}
            className={`export-format-btn${format === "md" ? " active" : ""}`}
            onClick={() => setFormat("md")}
          >
            <strong>Markdown</strong>
            <span>保留标题层级，适合笔记和排版工具</span>
          </button>
        </div>
      </div>

      <label className="export-check">
        <input
          type="checkbox"
          checked={includeTitles}
          onChange={(e) => setIncludeTitles(e.target.checked)}
        />
        <span>
          <strong>{plan.singleMode ? "包含章节标题" : "包含章节标题与分卷名"}</strong>
          <em>{plan.singleMode ? "关闭后只导出该章正文" : "关闭后只导出各章正文，用空行分隔"}</em>
        </span>
      </label>

      <div className="export-field">
        <span className="export-field-label">正文格式</span>
        <div className="export-format-row" role="radiogroup" aria-label="段首缩进">
          <button
            type="button"
            role="radio"
            aria-checked={indent === "fullwidth"}
            className={`export-format-btn${indent === "fullwidth" ? " active" : ""}`}
            onClick={() => setIndent("fullwidth")}
          >
            <strong>段首缩进两格</strong>
            <span>补两个全角空格，与编辑器所见一致</span>
          </button>
          <button
            type="button"
            role="radio"
            aria-checked={indent === "none"}
            className={`export-format-btn${indent === "none" ? " active" : ""}`}
            onClick={() => setIndent("none")}
          >
            <strong>不缩进</strong>
            <span>段首不加空格，适合自带排版的平台</span>
          </button>
        </div>
        <div className="export-format-row" role="radiogroup" aria-label="段间空行">
          <button
            type="button"
            role="radio"
            aria-checked={paragraphGap}
            className={`export-format-btn${paragraphGap ? " active" : ""}`}
            onClick={() => setParagraphGap(true)}
          >
            <strong>段间空一行</strong>
            <span>网文与多数平台通用</span>
          </button>
          <button
            type="button"
            role="radio"
            aria-checked={!paragraphGap}
            className={`export-format-btn${!paragraphGap ? " active" : ""}`}
            onClick={() => setParagraphGap(false)}
          >
            <strong>段间不空行</strong>
            <span>段落紧邻，适合自定义排版</span>
          </button>
        </div>
        <label className="export-check">
          <input
            type="checkbox"
            checked={keepManualIndent}
            onChange={(e) => setKeepManualIndent(e.target.checked)}
          />
          <span>
            <strong>保留作者手打的段首空白</strong>
            <em>关闭后统一按上面的缩进设置处理，段首手打空格会被清掉</em>
          </span>
        </label>
      </div>

      {contentPreview ? (
        <div className="export-content-preview">
          <span className="export-content-preview-label">
            正文预览 · {contentPreview.title}（前 200 字）
          </span>
          <pre className="export-content-preview-text">{contentPreview.text}</pre>
        </div>
      ) : null}

      <div className="export-preview" aria-live="polite">
        <div className="export-preview-row">
          <span className="export-preview-key">导出范围</span>
          <span className="export-preview-val">
            {plan.previewTitle}
            {plan.ids.length > 0 ? ` · ${plan.ids.length} 章` : ""}
          </span>
        </div>
        <div className="export-preview-row">
          <span className="export-preview-key">文件名</span>
          <span className="export-preview-val export-preview-filename">{plan.filenamePreview}</span>
        </div>
      </div>

      <button
        type="button"
        className="primary export-submit-btn"
        disabled={busy || missingSelection || chapters.length === 0}
        onClick={() => void handleExport()}
      >
        {busy
          ? "正在导出…"
          : `导出 ${plan.ids.length || 0} 章为 ${format === "md" ? "Markdown (.md)" : "TXT (.txt)"}`}
      </button>

      {result ? (
        <p className={`backup-notice ${result.ok ? "ok" : "error"}`} role="status">
          {result.text}
        </p>
      ) : null}

      <p className="export-note">
        导出范围只包含所选章节正文与相应标题，不包含 AI 记录、资料和灵感；单章或多选导出不输出书名简介。
        Android 会保存到「下载 / 起承」，其他设备走浏览器下载；整库迁移请用「设置 → 写作与数据」里的 JSON 备份。
      </p>
    </div>
  );
}