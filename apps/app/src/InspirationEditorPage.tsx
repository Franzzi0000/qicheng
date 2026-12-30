import { useState } from "react";
import EditorPageShell from "./EditorPageShell";
import ConfirmDialog from "./ConfirmDialog";
import {
  saveInspiration,
  type InspirationRecord,
  type InspirationStatus,
  type OutlineNode,
} from "./db";

type InspirationEditorPageProps = {
  item: InspirationRecord;
  mode: "work" | "global";
  workId?: string;
  workTitle?: string;
  outlineNodes?: OutlineNode[];
  onSaved: (item: InspirationRecord) => void;
  onDelete: (item: InspirationRecord) => Promise<boolean>;
  onClose: () => void;
  onToast: (msg: string) => void;
};

type InspirationDraft = {
  title: string;
  content: string;
  tagsText: string;
  status: InspirationStatus;
  pinned: boolean;
  linkedOutlineId: string;
};

const STATUS_OPTIONS: { value: InspirationStatus; label: string }[] = [
  { value: "inbox", label: "未整理" },
  { value: "used", label: "已使用" },
  { value: "archived", label: "已归档" },
];

function parseTags(raw: string): string[] {
  return Array.from(
    new Set(
      raw
        .split(/[，,、#\s]+/)
        .map((s) => s.trim())
        .filter(Boolean),
    ),
  );
}

function draftFromItem(item: InspirationRecord): InspirationDraft {
  return {
    title: item.title,
    content: item.content,
    tagsText: item.tags.join("、"),
    status: item.status,
    pinned: item.pinned,
    linkedOutlineId: item.linkedOutlineId ?? "",
  };
}

function serializeDraft(draft: InspirationDraft): string {
  return JSON.stringify(draft);
}

export default function InspirationEditorPage({
  item,
  mode,
  workId,
  workTitle,
  outlineNodes,
  onSaved,
  onDelete,
  onClose,
  onToast,
}: InspirationEditorPageProps) {
  const [draft, setDraft] = useState<InspirationDraft>(() => draftFromItem(item));
  const [initialSnapshot] = useState(() => serializeDraft(draftFromItem(item)));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const dirty = serializeDraft(draft) !== initialSnapshot;
  const chapterNodes = (outlineNodes ?? []).filter((n) => n.type === "chapter" || n.type === "note");

  async function handleSave() {
    if (saving) return;
    const content = draft.content.trim();
    if (!content) {
      setError("灵感内容不能为空。");
      return;
    }
    setSaving(true);
    setError("");
    try {
      const linkedNode =
        mode === "work" && draft.linkedOutlineId
          ? chapterNodes.find((n) => n.id === draft.linkedOutlineId) ?? null
          : null;
      const saved = await saveInspiration({
        ...item,
        workId: mode === "global" ? null : item.workId ?? workId ?? null,
        title: draft.title.trim(),
        content,
        tags: parseTags(draft.tagsText),
        status: draft.status,
        pinned: draft.pinned,
        linkedOutlineId: mode === "work" ? draft.linkedOutlineId || null : null,
        linkedChapterId: mode === "work" ? linkedNode?.chapterId ?? null : null,
      });
      onSaved(saved);
      onToast("灵感已保存");
      onClose();
    } catch (err) {
      console.error("save inspiration failed", err);
      setError(err instanceof Error ? err.message : "保存灵感失败");
    } finally {
      setSaving(false);
    }
  }

  async function handleDelete() {
    if (deleting) return;
    setDeleting(true);
    try {
      const ok = await onDelete(item);
      setDeleteOpen(false);
      if (ok) onClose();
    } finally {
      setDeleting(false);
    }
  }

  const context =
    mode === "global"
      ? `全局灵感${item.originLabel ? ` · ${item.originLabel}` : ""}`
      : `《${workTitle || "当前作品"}》· 灵感`;

  return (
    <>
      <EditorPageShell
        title="编辑灵感"
        backLabel={mode === "global" ? "灵感库" : "灵感"}
        context={context}
        dirty={dirty}
        blocked={saving || deleting}
        onClose={onClose}
        footerStart={
          <button
            type="button"
            className="editor-delete-btn"
            disabled={saving || deleting}
            onClick={() => setDeleteOpen(true)}
          >
            删除
          </button>
        }
        footerActions={
          <button
            type="button"
            className="primary editor-save-btn"
            disabled={saving || !draft.content.trim()}
            onClick={() => void handleSave()}
          >
            {saving ? "保存中…" : "保存灵感"}
          </button>
        }
      >
        <section className="editor-section">
          <h2 className="editor-section-title">灵感内容</h2>
          <label className="wc-field">
            <span>标题（可留空）</span>
            <input
              value={draft.title}
              onChange={(e) => setDraft({ ...draft, title: e.target.value })}
              placeholder="没想好标题可以留空"
            />
          </label>
          <label className="wc-field">
            <span>内容</span>
            <textarea
              className="editor-prose-area"
              rows={14}
              value={draft.content}
              onChange={(e) => setDraft({ ...draft, content: e.target.value })}
              placeholder="想到什么就先写下来……"
            />
          </label>
          <label className="wc-field">
            <span>标签（用逗号、顿号或空格分开）</span>
            <input
              value={draft.tagsText}
              onChange={(e) => setDraft({ ...draft, tagsText: e.target.value })}
              placeholder="例如：桥段、伏笔、角色"
            />
          </label>
        </section>

        <section className="editor-section">
          <h2 className="editor-section-title">整理</h2>
          <div className="wc-field">
            <span>状态</span>
            <div className="editor-status-row" role="radiogroup" aria-label="灵感状态">
              {STATUS_OPTIONS.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  role="radio"
                  aria-checked={draft.status === opt.value}
                  className={`wc-filter-chip${draft.status === opt.value ? " on" : ""}`}
                  onClick={() => setDraft({ ...draft, status: opt.value })}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          <label className="editor-toggle-row">
            <span>
              <strong>置顶这条灵感</strong>
              <em>置顶后会排在灵感列表最前面</em>
            </span>
            <input
              type="checkbox"
              className="switch-input"
              checked={draft.pinned}
              onChange={(e) => setDraft({ ...draft, pinned: e.target.checked })}
            />
          </label>

          {mode === "work" ? (
            chapterNodes.length ? (
              <label className="wc-field">
                <span>关联章节大纲</span>
                <select
                  value={draft.linkedOutlineId}
                  onChange={(e) => setDraft({ ...draft, linkedOutlineId: e.target.value })}
                >
                  <option value="">不关联</option>
                  {chapterNodes.map((n) => (
                    <option key={n.id} value={n.id}>
                      {n.title}
                    </option>
                  ))}
                </select>
              </label>
            ) : (
              <p className="wc-hint">还没有章节大纲，可先到「大纲」里新建。</p>
            )
          ) : null}

          {error ? (
            <p className="asset-error" role="alert">
              {error}
            </p>
          ) : null}
        </section>
      </EditorPageShell>

      {deleteOpen ? (
        <ConfirmDialog
          title="删除灵感"
          message="删除后会移入回收站保留 30 天，可在「设置 → 回收站」恢复。确定删除这条灵感吗？"
          confirmText="确认删除"
          portal
          busyText="删除中…"
          busy={deleting}
          onCancel={() => {
            if (!deleting) setDeleteOpen(false);
          }}
          onConfirm={() => void handleDelete()}
        />
      ) : null}
    </>
  );
}
