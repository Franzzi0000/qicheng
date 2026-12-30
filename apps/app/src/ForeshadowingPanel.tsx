import { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { useAndroidBack } from "./backNav";
import ConfirmDialog from "./ConfirmDialog";
import EditorPageShell from "./EditorPageShell";
import {
  FORESHADOWING_STATUS_LABEL,
  type Chapter,
  type Foreshadowing,
  type ForeshadowingStatus,
  type SaveForeshadowingInput,
  type Volume,
} from "./db";

type ChapterGroup = {
  id: string;
  title: string;
  chapters: Chapter[];
};

type ForeshadowingPanelProps = {
  workId: string;
  workTitle: string;
  volumes: Volume[];
  chapters: Chapter[];
  activeChapterId: string | null;
  initialChapterId?: string | null;
  initialFocusId?: string | null;
  items: Foreshadowing[];
  onSave: (input: SaveForeshadowingInput) => Promise<Foreshadowing>;
  onDelete: (id: string) => Promise<void>;
  onToast: (msg: string) => void;
};

type EditorState = {
  item: Foreshadowing | null;
  initialStatus?: ForeshadowingStatus;
  defaultChapterId: string | null;
};

type Draft = {
  title: string;
  detail: string;
  status: ForeshadowingStatus;
  plantChapterId: string;
  plannedResolveChapterId: string;
  resolveChapterId: string;
  resolveNote: string;
};

const STATUS_ORDER: Record<ForeshadowingStatus, number> = {
  planted: 0,
  planned: 1,
  resolved: 2,
  abandoned: 3,
};

const STATUS_OPTIONS: ForeshadowingStatus[] = ["planned", "planted", "resolved", "abandoned"];

const STATUS_HINT: Record<ForeshadowingStatus, string> = {
  planned: "先记录计划埋设的伏笔；写到埋设章时，可以在列表里点「标记已埋设」转为待回收。",
  planted: "已经在正文里埋下、还没回收。如果指定了「计划回收章节」，超过该章后会提示计划章已过。",
  resolved: "已经回收的伏笔需要选择实际回收章节；撤销回收会清除回收章节和回收说明。",
  abandoned: "保留记录但不再提醒，也不会进入 AI 的伏笔上下文；之后可以随时改回待回收。",
};

function compareChapter(a: Chapter, b: Chapter): number {
  return a.sortOrder - b.sortOrder || a.createdAt - b.createdAt;
}

function buildChapterGroups(volumes: Volume[], chapters: Chapter[]): ChapterGroup[] {
  const sortedVolumes = [...volumes].sort(
    (a, b) => a.sortOrder - b.sortOrder || a.createdAt - b.createdAt,
  );
  const used = new Set<string>();
  const groups: ChapterGroup[] = [];
  for (const volume of sortedVolumes) {
    const list = chapters.filter((c) => c.volumeId === volume.id).sort(compareChapter);
    if (!list.length) continue;
    list.forEach((c) => used.add(c.id));
    groups.push({ id: volume.id, title: volume.title || "未命名分卷", chapters: list });
  }
  const loose = chapters.filter((c) => !used.has(c.id)).sort(compareChapter);
  if (loose.length) groups.push({ id: "__loose__", title: "未归卷", chapters: loose });
  return groups;
}

function ChapterOptions({
  volumes,
  chapters,
  includeEmpty = false,
  emptyLabel = "未指定",
  missingId = "",
}: {
  volumes: Volume[];
  chapters: Chapter[];
  includeEmpty?: boolean;
  emptyLabel?: string;
  missingId?: string;
}) {
  const groups = useMemo(() => buildChapterGroups(volumes, chapters), [volumes, chapters]);
  const missing = Boolean(missingId) && !chapters.some((c) => c.id === missingId);
  return (
    <>
      {includeEmpty ? <option value="">{emptyLabel}</option> : null}
      {missing ? <option value={missingId}>已删除或未知章节</option> : null}
      {groups.map((group) => (
        <optgroup key={group.id} label={group.title}>
          {group.chapters.map((chapter) => (
            <option key={chapter.id} value={chapter.id}>
              {chapter.title || "未命名章节"}
            </option>
          ))}
        </optgroup>
      ))}
    </>
  );
}

function toSaveInput(
  item: Foreshadowing,
  patch: Partial<SaveForeshadowingInput> = {},
): SaveForeshadowingInput {
  return {
    id: item.id,
    workId: item.workId,
    title: item.title,
    detail: item.detail,
    status: item.status,
    plantChapterId: item.plantChapterId,
    plannedResolveChapterId: item.plannedResolveChapterId,
    resolveChapterId: item.resolveChapterId,
    resolveNote: item.resolveNote,
    ...patch,
  };
}

function ForeshadowingEditorPage({
  workId,
  workTitle,
  volumes,
  chapters,
  item,
  initialStatus,
  defaultChapterId,
  onSave,
  onClose,
  onToast,
}: {
  workId: string;
  workTitle: string;
  volumes: Volume[];
  chapters: Chapter[];
  item: Foreshadowing | null;
  initialStatus?: ForeshadowingStatus;
  defaultChapterId: string | null;
  onSave: (input: SaveForeshadowingInput) => Promise<Foreshadowing>;
  onClose: () => void;
  onToast: (msg: string) => void;
}) {
  const [draft, setDraft] = useState<Draft>(() => {
    if (item) {
      return {
        title: item.title,
        detail: item.detail,
        status: initialStatus ?? item.status,
        plantChapterId: item.plantChapterId ?? "",
        plannedResolveChapterId: item.plannedResolveChapterId ?? "",
        resolveChapterId:
          item.resolveChapterId ??
          (initialStatus === "resolved" ? defaultChapterId ?? "" : ""),
        resolveNote: item.resolveNote,
      };
    }
    return {
      title: "",
      detail: "",
      status: initialStatus ?? "planted",
      plantChapterId: defaultChapterId ?? "",
      plannedResolveChapterId: "",
      resolveChapterId:
        (initialStatus ?? "planted") === "resolved" ? defaultChapterId ?? "" : "",
      resolveNote: "",
    };
  });
  const [initialSnapshot] = useState(() => JSON.stringify(draft));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const dirty = JSON.stringify(draft) !== initialSnapshot;

  function changeStatus(next: ForeshadowingStatus) {
    setDraft((prev) => ({
      ...prev,
      status: next,
      resolveChapterId:
        next === "resolved" && !prev.resolveChapterId && defaultChapterId
          ? defaultChapterId
          : prev.resolveChapterId,
    }));
  }

  async function handleSave() {
    if (saving) return;
    const title = draft.title.trim();
    if (!title) {
      setError("请填写伏笔名称。");
      return;
    }
    setSaving(true);
    setError("");
    try {
      const saved = await onSave({
        id: item?.id,
        workId,
        title,
        detail: draft.detail.trim(),
        status: draft.status,
        plantChapterId: draft.plantChapterId || null,
        plannedResolveChapterId: draft.plannedResolveChapterId || null,
        resolveChapterId: draft.status === "resolved" ? draft.resolveChapterId || null : null,
        resolveNote: draft.status === "resolved" ? draft.resolveNote.trim() : "",
      });
      onToast(item ? `已保存伏笔「${saved.title}」` : `已记录伏笔「${saved.title}」`);
      onClose();
    } catch (err) {
      console.error("save foreshadowing failed", err);
      setError(err instanceof Error && err.message ? err.message : "保存伏笔失败，请重试。");
    } finally {
      setSaving(false);
    }
  }

  const isResolved = draft.status === "resolved";

  return (
    <EditorPageShell
      title={item ? "编辑伏笔" : "记一条伏笔"}
      backLabel="伏笔"
      context={`《${workTitle || "未命名作品"}》· 伏笔管理`}
      dirty={dirty}
      blocked={saving}
      onClose={onClose}
      footerActions={
        <button
          type="button"
          className="primary editor-save-btn"
          disabled={saving || !draft.title.trim()}
          onClick={() => void handleSave()}
        >
          {saving ? "保存中…" : item ? "保存伏笔" : "记录伏笔"}
        </button>
      }
    >
      <section className="editor-section">
        <h2 className="editor-section-title">伏笔内容</h2>
        <label className="wc-field">
          <span>名称（必填）</span>
          <input
            autoFocus={!item}
            value={draft.title}
            onChange={(e) => setDraft({ ...draft, title: e.target.value })}
            placeholder="用一句话概括这条伏笔"
            maxLength={80}
          />
        </label>
        <label className="wc-field">
          <span>说明</span>
          <textarea
            rows={5}
            value={draft.detail}
            onChange={(e) => setDraft({ ...draft, detail: e.target.value })}
            placeholder="这条伏笔指向什么真相？埋设时出现过什么线索？计划怎样回收？"
          />
        </label>
        <label className="wc-field">
          <span>状态</span>
          <select
            value={draft.status}
            onChange={(e) => changeStatus(e.target.value as ForeshadowingStatus)}
          >
            {STATUS_OPTIONS.map((st) => (
              <option key={st} value={st}>
                {FORESHADOWING_STATUS_LABEL[st]}
              </option>
            ))}
          </select>
          <span className="wc-hint fs-editor-status-hint">{STATUS_HINT[draft.status]}</span>
        </label>
      </section>

      <section className="editor-section">
        <h2 className="editor-section-title">章节关联</h2>
        <div className="wc-field-grid">
          <label className="wc-field">
            <span>埋设章节（可空）</span>
            <select
              value={draft.plantChapterId}
              onChange={(e) => setDraft({ ...draft, plantChapterId: e.target.value })}
            >
              <ChapterOptions
                volumes={volumes}
                chapters={chapters}
                includeEmpty
                emptyLabel={draft.status === "planned" ? "暂不指定埋设章" : "未指定埋设章"}
                missingId={draft.plantChapterId}
              />
            </select>
            {draft.status === "planned" ? (
              <span className="wc-hint">计划中也可以先指定准备埋设的章节。</span>
            ) : null}
          </label>
          <label className="wc-field">
            <span>计划回收章节（可空）</span>
            <select
              value={draft.plannedResolveChapterId}
              onChange={(e) =>
                setDraft({ ...draft, plannedResolveChapterId: e.target.value })
              }
            >
              <ChapterOptions
                volumes={volumes}
                chapters={chapters}
                includeEmpty
                emptyLabel="暂不计划回收章"
                missingId={draft.plannedResolveChapterId}
              />
            </select>
            {!draft.plantChapterId && draft.status !== "planned" ? (
              <span className="wc-hint">未指定埋设章时，这条伏笔不会出现在章节的「本章埋设」里。</span>
            ) : null}
          </label>
        </div>

        {isResolved ? (
          <>
            <label className="wc-field">
              <span>实际回收章节（已回收）</span>
              <select
                value={draft.resolveChapterId}
                onChange={(e) => setDraft({ ...draft, resolveChapterId: e.target.value })}
              >
                <ChapterOptions
                  volumes={volumes}
                  chapters={chapters}
                  includeEmpty
                  emptyLabel="未指定回收章节"
                  missingId={draft.resolveChapterId}
                />
              </select>
              {!draft.resolveChapterId ? (
                <span className="wc-hint">不指定回收章也可保存，但不会出现在任何章节的「本章回收」中。</span>
              ) : null}
            </label>
            <label className="wc-field">
              <span>回收说明</span>
              <textarea
                rows={3}
                value={draft.resolveNote}
                onChange={(e) => setDraft({ ...draft, resolveNote: e.target.value })}
                placeholder="写明正文里如何回收，以及回收时揭示了什么"
              />
            </label>
          </>
        ) : null}
      </section>

      {error ? (
        <p className="asset-error" role="alert">
          {error}
        </p>
      ) : null}
    </EditorPageShell>
  );
}

function ResolveDialog({
  item,
  chapterName,
  busy,
  onCancel,
  onConfirm,
}: {
  item: Foreshadowing;
  chapterName: string;
  busy: boolean;
  onCancel: () => void;
  onConfirm: (note: string) => void;
}) {
  const [note, setNote] = useState("");
  useAndroidBack(() => {
    if (!busy) onCancel();
    return true;
  });

  return createPortal(
    <div
      className="dialog-overlay"
      onClick={(e) => {
        e.stopPropagation();
        if (!busy) onCancel();
      }}
    >
      <div className="dialog fs-resolve-dialog" onClick={(e) => e.stopPropagation()}>
        <h3>在本章回收</h3>
        <p className="dialog-message">
          把「{item.title}」标记为在{chapterName}回收。可以补一句回收说明，方便以后回看。
        </p>
        <label className="wc-field fs-resolve-field">
          <span>回收说明（选填）</span>
          <textarea
            rows={3}
            autoFocus
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="写明回收方式，例如与哪一章的细节呼应"
          />
        </label>
        <div className="dialog-actions">
          <button type="button" className="ghost" disabled={busy} onClick={onCancel}>
            取消
          </button>
          <button
            type="button"
            className="primary"
            disabled={busy}
            onClick={() => onConfirm(note.trim())}
          >
            {busy ? "保存中…" : "确认回收"}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}

export default function ForeshadowingPanel({
  workId,
  workTitle,
  volumes,
  chapters,
  activeChapterId,
  initialChapterId,
  initialFocusId,
  items,
  onSave,
  onDelete,
  onToast,
}: ForeshadowingPanelProps) {
  const groups = useMemo(() => buildChapterGroups(volumes, chapters), [volumes, chapters]);
  const orderedChapters = useMemo(() => groups.flatMap((g) => g.chapters), [groups]);
  const chapterPos = useMemo(
    () => new Map(orderedChapters.map((c, i) => [c.id, i])),
    [orderedChapters],
  );

  const [view, setView] = useState<"chapter" | "book">(initialFocusId ? "book" : "chapter");
  const [selectedChapterId, setSelectedChapterId] = useState<string | null>(() => {
    if (initialChapterId && chapters.some((c) => c.id === initialChapterId)) {
      return initialChapterId;
    }
    if (activeChapterId && chapters.some((c) => c.id === activeChapterId)) {
      return activeChapterId;
    }
    return orderedChapters[0]?.id ?? null;
  });
  const [filter, setFilter] = useState<"all" | ForeshadowingStatus>("all");
  const [query, setQuery] = useState("");
  const [editor, setEditor] = useState<EditorState | null>(null);
  const [resolveTarget, setResolveTarget] = useState<Foreshadowing | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<Foreshadowing | null>(null);
  const [undoTarget, setUndoTarget] = useState<Foreshadowing | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [focusId] = useState<string | null>(initialFocusId ?? null);

  useEffect(() => {
    if (selectedChapterId && chapters.some((c) => c.id === selectedChapterId)) return;
    if (activeChapterId && chapters.some((c) => c.id === activeChapterId)) {
      setSelectedChapterId(activeChapterId);
      return;
    }
    setSelectedChapterId(orderedChapters[0]?.id ?? null);
  }, [activeChapterId, chapters, orderedChapters, selectedChapterId]);

  const pendingCount = items.filter((f) => f.status === "planted").length;
  const plannedCount = items.filter((f) => f.status === "planned").length;
  const resolvedCount = items.filter((f) => f.status === "resolved").length;
  const abandonedCount = items.filter((f) => f.status === "abandoned").length;

  // 进度章：全书最后一个已有正文的章节；计划回收章严格早于它才算“计划章已过”，
  // 避免正在写当前章时就被提示过期。
  let frontierIndex = -1;
  orderedChapters.forEach((c, i) => {
    if (c.wordCount > 0) frontierIndex = i;
  });
  const frontierChapter = frontierIndex >= 0 ? orderedChapters[frontierIndex] : null;

  function chapterName(id: string | null | undefined): string {
    if (!id) return "";
    const idx = chapterPos.get(id);
    if (idx === undefined) return "已删除章节";
    const ch = orderedChapters[idx];
    return `第${idx + 1}章 ${ch.title || "未命名章节"}`;
  }

  function isOverdue(item: Foreshadowing): boolean {
    if (item.status !== "planted" || !item.plannedResolveChapterId) return false;
    const planned = chapterPos.get(item.plannedResolveChapterId);
    return planned !== undefined && frontierIndex >= 0 && planned < frontierIndex;
  }

  const overdueCount = items.filter(isOverdue).length;

  const selectedChapter =
    selectedChapterId ? orderedChapters.find((c) => c.id === selectedChapterId) ?? null : null;

  const plantItems = items
    .filter((f) => f.status !== "abandoned" && f.plantChapterId === selectedChapterId)
    .sort((a, b) => STATUS_ORDER[a.status] - STATUS_ORDER[b.status] || b.updatedAt - a.updatedAt);
  const plannedResolveItems = items
    .filter(
      (f) =>
        (f.status === "planned" || f.status === "planted") &&
        f.plannedResolveChapterId === selectedChapterId,
    )
    .sort(
      (a, b) =>
        Number(isOverdue(b)) - Number(isOverdue(a)) ||
        STATUS_ORDER[a.status] - STATUS_ORDER[b.status] ||
        (chapterPos.get(a.plantChapterId ?? "") ?? 999) -
          (chapterPos.get(b.plantChapterId ?? "") ?? 999),
    );
  const resolvedItems = items
    .filter((f) => f.status === "resolved" && f.resolveChapterId === selectedChapterId)
    .sort((a, b) => b.updatedAt - a.updatedAt);
  const externalPending = items
    .filter(
      (f) =>
        f.status === "planted" &&
        f.plantChapterId !== selectedChapterId &&
        f.plannedResolveChapterId !== selectedChapterId,
    )
    .sort(
      (a, b) =>
        Number(isOverdue(b)) - Number(isOverdue(a)) ||
        (chapterPos.get(a.plantChapterId ?? "") ?? 999) -
          (chapterPos.get(b.plantChapterId ?? "") ?? 999) ||
        b.updatedAt - a.updatedAt,
    );

  const q = query.trim().toLowerCase();
  const bookItems = items
    .filter((f) => filter === "all" || f.status === filter)
    .filter((f) => {
      if (!q) return true;
      return [f.title, f.detail, f.resolveNote].some((text) =>
        text.toLowerCase().includes(q),
      );
    })
    .sort((a, b) => {
      if (focusId) {
        if (a.id === focusId && b.id !== focusId) return -1;
        if (b.id === focusId && a.id !== focusId) return 1;
      }
      return (
        Number(isOverdue(b)) - Number(isOverdue(a)) ||
        STATUS_ORDER[a.status] - STATUS_ORDER[b.status] ||
        (chapterPos.get(a.plantChapterId ?? "") ?? 999) -
          (chapterPos.get(b.plantChapterId ?? "") ?? 999) ||
        b.updatedAt - a.updatedAt
      );
    });

  const resolveContextChapterId =
    view === "chapter"
      ? selectedChapterId
      : activeChapterId && chapterPos.has(activeChapterId)
        ? activeChapterId
        : null;

  async function updateItem(
    item: Foreshadowing,
    patch: Partial<SaveForeshadowingInput>,
    successMsg: string,
    busy = item.id,
  ) {
    if (busyKey) return;
    setBusyKey(busy);
    try {
      await onSave(toSaveInput(item, patch));
      onToast(successMsg);
    } catch (err) {
      console.error("update foreshadowing failed", err);
      onToast("保存失败，请重试");
    } finally {
      setBusyKey(null);
    }
  }

  function markPlanted(item: Foreshadowing) {
    const plantChapterId =
      item.plantChapterId ?? (view === "chapter" ? selectedChapterId : null);
    void updateItem(
      item,
      { status: "planted", plantChapterId },
      `已标记「${item.title}」为待回收`,
    );
  }

  function restoreAbandoned(item: Foreshadowing) {
    void updateItem(
      item,
      { status: "planted", resolveChapterId: null, resolveNote: "" },
      `已把「${item.title}」恢复为待回收`,
    );
  }

  async function handleConfirmResolve(note: string) {
    if (!resolveTarget || !resolveContextChapterId || busyKey) return;
    const target = resolveTarget;
    setBusyKey("resolve");
    try {
      await onSave(
        toSaveInput(target, {
          status: "resolved",
          resolveChapterId: resolveContextChapterId,
          resolveNote: note,
        }),
      );
      onToast(`已把「${target.title}」标记为在本章回收`);
      setResolveTarget(null);
    } catch (err) {
      console.error("resolve foreshadowing failed", err);
      onToast("保存失败，请重试");
    } finally {
      setBusyKey(null);
    }
  }

  async function handleConfirmUndo() {
    if (!undoTarget || busyKey) return;
    const target = undoTarget;
    setBusyKey("undo");
    try {
      await onSave(
        toSaveInput(target, {
          status: "planted",
          resolveChapterId: null,
          resolveNote: "",
        }),
      );
      onToast(`已撤销「${target.title}」的回收，恢复为待回收`);
      setUndoTarget(null);
    } catch (err) {
      console.error("undo foreshadowing resolve failed", err);
      onToast("保存失败，请重试");
    } finally {
      setBusyKey(null);
    }
  }

  async function handleConfirmDelete() {
    if (!deleteTarget || busyKey) return;
    const target = deleteTarget;
    setBusyKey("delete");
    try {
      await onDelete(target.id);
      onToast(`已删除伏笔「${target.title}」`);
      setDeleteTarget(null);
    } catch (err) {
      console.error("delete foreshadowing failed", err);
      onToast("删除失败，请重试");
    } finally {
      setBusyKey(null);
    }
  }

  function openEdit(
    item: Foreshadowing,
    initialStatus?: ForeshadowingStatus,
    defaultChapterId: string | null = null,
  ) {
    setEditor({ item, initialStatus, defaultChapterId });
  }

  function openNew() {
    const defaultChapterId = view === "chapter" ? selectedChapterId : null;
    setEditor({ item: null, initialStatus: "planted", defaultChapterId });
  }

  function renderCard(item: Foreshadowing, contextChapterId: string | null) {
    const overdue = isOverdue(item);
    const canQuickResolve = Boolean(contextChapterId && chapterPos.has(contextChapterId));
    const busy = busyKey !== null;
    const quickResolveChapter = canQuickResolve ? chapterName(contextChapterId) : "";
    return (
      <article
        key={item.id}
        className={`fs-card status-${item.status}${focusId === item.id ? " focus" : ""}`}
        data-fs-id={item.id}
      >
        <div className="fs-card-head">
          <span className="fs-status-dot" aria-hidden="true" />
          <h3>{item.title}</h3>
          <span className={`fs-status-chip ${item.status}`}>
            {FORESHADOWING_STATUS_LABEL[item.status]}
          </span>
          {overdue ? <span className="fs-overdue-chip">计划章已过</span> : null}
        </div>
        {item.detail ? <p className="fs-card-detail">{item.detail}</p> : null}
        {item.status === "resolved" && item.resolveNote ? (
          <p className="fs-card-resolve-note">回收说明：{item.resolveNote}</p>
        ) : null}
        <div className="fs-card-meta">
          <span>
            {item.plantChapterId ? `埋于 ${chapterName(item.plantChapterId)}` : "未指定埋设章"}
          </span>
          {item.plannedResolveChapterId ? (
            <span>计划回收：{chapterName(item.plannedResolveChapterId)}</span>
          ) : null}
          {item.status === "resolved" && item.resolveChapterId ? (
            <span>实际回收：{chapterName(item.resolveChapterId)}</span>
          ) : null}
        </div>
        {overdue && frontierChapter ? (
          <p className="fs-overdue-hint">
            已写到 {chapterName(frontierChapter.id)}，计划回收章已过；可以安排在本章回收，或编辑调整计划章。
          </p>
        ) : null}
        <div className="fs-card-actions">
          {item.status === "planned" ? (
            <button
              type="button"
              className="fs-action-btn primary-soft"
              disabled={busy}
              onClick={() => markPlanted(item)}
            >
              {busyKey === item.id ? "保存中…" : "标记已埋设"}
            </button>
          ) : null}
          {item.status === "planted" ? (
            <button
              type="button"
              className="fs-action-btn primary-soft"
              disabled={busy}
              title={
                canQuickResolve
                  ? `在 ${quickResolveChapter} 回收`
                  : "打开编辑页选择回收章节并标记已回收"
              }
              onClick={() =>
                canQuickResolve ? setResolveTarget(item) : openEdit(item, "resolved", contextChapterId)
              }
            >
              {canQuickResolve
                ? view === "chapter"
                  ? "在本章回收"
                  : "在当前写作章回收"
                : "标记已回收"}
            </button>
          ) : null}
          {item.status === "resolved" ? (
            <button
              type="button"
              className="fs-action-btn"
              disabled={busy}
              onClick={() => setUndoTarget(item)}
            >
              撤销回收
            </button>
          ) : null}
          {item.status === "abandoned" ? (
            <button
              type="button"
              className="fs-action-btn primary-soft"
              disabled={busy}
              onClick={() => restoreAbandoned(item)}
            >
              {busyKey === item.id ? "保存中…" : "恢复为待回收"}
            </button>
          ) : null}
          <button
            type="button"
            className="fs-action-btn"
            disabled={busy}
            onClick={() => openEdit(item)}
          >
            编辑
          </button>
          <button
            type="button"
            className="fs-action-btn danger"
            disabled={busy}
            onClick={() => setDeleteTarget(item)}
          >
            删除
          </button>
        </div>
      </article>
    );
  }

  return (
    <>
      <div className="fs-body">
        <div className="fs-inner">
          <div className="fs-toolbar">
            <div className="fs-view-switch" role="tablist" aria-label="伏笔视图">
              <button
                type="button"
                role="tab"
                aria-selected={view === "chapter"}
                className={view === "chapter" ? "on" : ""}
                onClick={() => setView("chapter")}
              >
                本章
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={view === "book"}
                className={view === "book" ? "on" : ""}
                onClick={() => setView("book")}
              >
                全书
              </button>
            </div>
            <button type="button" className="primary fs-add-btn" onClick={openNew}>
              ＋ 记伏笔
            </button>
          </div>

          <div className="fs-stats" aria-label="伏笔统计">
            <span className="fs-stat">
              待回收 <b>{pendingCount}</b>
            </span>
            <span className="fs-stat">
              计划中 <b>{plannedCount}</b>
            </span>
            <span className="fs-stat">
              已回收 <b>{resolvedCount}</b>
            </span>
            {abandonedCount > 0 ? (
              <span className="fs-stat">
                已放弃 <b>{abandonedCount}</b>
              </span>
            ) : null}
            <span className={`fs-stat${overdueCount > 0 ? " warn" : ""}`}>
              计划章已过 <b>{overdueCount}</b>
            </span>
          </div>

          {view === "chapter" ? (
            <>
              {orderedChapters.length ? (
                <>
                  <div className="fs-chapter-row">
                    <label className="fs-chapter-select">
                      <span>查看章节</span>
                      <select
                        value={selectedChapterId ?? ""}
                        onChange={(e) => setSelectedChapterId(e.target.value || null)}
                      >
                        <ChapterOptions volumes={volumes} chapters={chapters} />
                      </select>
                    </label>
                    {activeChapterId &&
                    selectedChapterId !== activeChapterId &&
                    chapterPos.has(activeChapterId) ? (
                      <button
                        type="button"
                        className="fs-link-btn"
                        onClick={() => setSelectedChapterId(activeChapterId)}
                      >
                        回到当前写作章
                      </button>
                    ) : null}
                  </div>
                  <p className="fs-hint">
                    按章节查看已埋设、计划回收和已回收的伏笔；底部「全书待回收」汇总其他章节尚未回收的线索。
                  </p>

                  {items.length === 0 ? (
                    <div className="fs-empty">
                      <strong>还没有记录伏笔</strong>
                      <p>
                        点右上角「＋ 记伏笔」，默认会把埋设章设为当前选中的这一章；也可以先切到「全书」记一条暂不绑定章节的伏笔。
                      </p>
                      <button type="button" className="primary fs-empty-btn" onClick={openNew}>
                        ＋ 记第一条伏笔
                      </button>
                    </div>
                  ) : (
                    <>
                      {plantItems.length === 0 &&
                      plannedResolveItems.length === 0 &&
                      resolvedItems.length === 0 &&
                      externalPending.length === 0 ? (
                        <div className="fs-empty">
                          <strong>这一章还没有关联伏笔</strong>
                          <p>
                            {selectedChapter
                              ? `点「＋ 记伏笔」新建时，埋设章会默认设为「${selectedChapter.title || "未命名章节"}」。`
                              : "点「＋ 记伏笔」开始记录。"}
                          </p>
                        </div>
                      ) : null}

                      {plantItems.length > 0 ? (
                        <section className="fs-section">
                          <h3 className="fs-section-title">
                            本章埋设 <em>{plantItems.length} 条</em>
                          </h3>
                          <div className="fs-list">
                            {plantItems.map((item) => renderCard(item, selectedChapterId))}
                          </div>
                        </section>
                      ) : null}

                      {plannedResolveItems.length > 0 ? (
                        <section className="fs-section">
                          <h3 className="fs-section-title">
                            本章计划回收 <em>{plannedResolveItems.length} 条</em>
                          </h3>
                          <div className="fs-list">
                            {plannedResolveItems.map((item) =>
                              renderCard(item, selectedChapterId),
                            )}
                          </div>
                        </section>
                      ) : null}

                      {resolvedItems.length > 0 ? (
                        <section className="fs-section">
                          <h3 className="fs-section-title">
                            本章回收 <em>{resolvedItems.length} 条</em>
                          </h3>
                          <div className="fs-list">
                            {resolvedItems.map((item) => renderCard(item, selectedChapterId))}
                          </div>
                        </section>
                      ) : null}

                      {externalPending.length > 0 ? (
                        <details
                          className="fs-pending-details"
                          open={externalPending.some(isOverdue) || undefined}
                        >
                          <summary>
                            <span>全书待回收</span>
                            <em>{externalPending.length} 条待回收</em>
                          </summary>
                          <p className="fs-hint">
                            其他章节埋设或计划回收的线索；过期项已排在前面，可以点「在本章回收」把它们收束到当前章。
                          </p>
                          <div className="fs-list">
                            {externalPending.map((item) =>
                              renderCard(item, selectedChapterId),
                            )}
                          </div>
                        </details>
                      ) : null}
                    </>
                  )}
                </>
              ) : (
                <div className="fs-empty">
                  <strong>还没有章节</strong>
                  <p>
                    先去写作页新建章节，再回来按章管理伏笔；也可以切到「全书」先记录暂不绑定章节的伏笔。
                  </p>
                  <button
                    type="button"
                    className="primary fs-empty-btn"
                    onClick={() => setView("book")}
                  >
                    去全书视图
                  </button>
                </div>
              )}
            </>
          ) : (
            <>
              <div className="fs-filter-row">
                <div className="fs-filter-chips" role="group" aria-label="按状态筛选">
                  {(
                    [
                      ["all", "全部", items.length],
                      ["planted", "待回收", pendingCount],
                      ["planned", "计划中", plannedCount],
                      ["resolved", "已回收", resolvedCount],
                      ["abandoned", "已放弃", abandonedCount],
                    ] as const
                  ).map(([key, label, count]) => (
                    <button
                      key={key}
                      type="button"
                      className={`fs-filter-chip${filter === key ? " on" : ""}`}
                      onClick={() => setFilter(key)}
                    >
                      {label} <em>{count}</em>
                    </button>
                  ))}
                </div>
                <label className="fs-search">
                  <input
                    type="search"
                    aria-label="搜索伏笔"
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder="搜索伏笔标题或说明"
                  />
                </label>
              </div>

              {items.length === 0 ? (
                <div className="fs-empty">
                  <strong>还没有记录伏笔</strong>
                  <p>全书视图会汇总所有章节的埋设与回收；也可以在这里先记一条暂不绑定章节的伏笔。</p>
                  <button type="button" className="primary fs-empty-btn" onClick={openNew}>
                    ＋ 记第一条伏笔
                  </button>
                </div>
              ) : bookItems.length === 0 ? (
                <div className="fs-empty">
                  <strong>没有符合条件的伏笔</strong>
                  <p>
                    {q ? `没有找到包含「${query.trim()}」的记录，试试其他关键词。` : "换一个状态筛选看看。"}
                  </p>
                </div>
              ) : (
                <div className="fs-list fs-book-list">
                  {bookItems.map((item) => renderCard(item, activeChapterId))}
                </div>
              )}
            </>
          )}
        </div>
      </div>

      {editor ? (
        <ForeshadowingEditorPage
          workId={workId}
          workTitle={workTitle}
          volumes={volumes}
          chapters={chapters}
          item={editor.item}
          initialStatus={editor.initialStatus}
          defaultChapterId={editor.defaultChapterId}
          onSave={onSave}
          onClose={() => setEditor(null)}
          onToast={onToast}
        />
      ) : null}

      {resolveTarget && resolveContextChapterId ? (
        <ResolveDialog
          item={resolveTarget}
          chapterName={chapterName(resolveContextChapterId)}
          busy={busyKey === "resolve"}
          onCancel={() => {
            if (busyKey !== "resolve") setResolveTarget(null);
          }}
          onConfirm={(note) => void handleConfirmResolve(note)}
        />
      ) : null}

      {deleteTarget ? (
        <ConfirmDialog
          title="删除伏笔"
          message={`确定删除伏笔「${deleteTarget.title}」吗？删除后无法恢复；如果只是暂时不用了，可以在编辑里把状态改成「已放弃」。`}
          confirmText="删除伏笔"
          busyText="删除中…"
          portal
          busy={busyKey === "delete"}
          onCancel={() => {
            if (busyKey !== "delete") setDeleteTarget(null);
          }}
          onConfirm={() => void handleConfirmDelete()}
        />
      ) : null}

      {undoTarget ? (
        <ConfirmDialog
          title="撤销回收"
          message={`确定把「${undoTarget.title}」恢复为待回收吗？已填写的实际回收章节和回收说明会被清除。`}
          confirmText="恢复为待回收"
          cancelText="取消"
          busyText="保存中…"
          portal
          busy={busyKey === "undo"}
          onCancel={() => {
            if (busyKey !== "undo") setUndoTarget(null);
          }}
          onConfirm={() => void handleConfirmUndo()}
        />
      ) : null}
    </>
  );
}