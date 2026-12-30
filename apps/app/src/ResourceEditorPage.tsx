import { useState } from "react";
import EditorPageShell from "./EditorPageShell";
import ConfirmDialog from "./ConfirmDialog";
import { saveWorkAsset, type WorkAsset } from "./db";

type ResourceEditorPageProps = {
  workId: string;
  workTitle: string;
  asset: WorkAsset | null;
  onSaved: (asset: WorkAsset, isNew: boolean) => void;
  onDelete?: (asset: WorkAsset) => Promise<boolean>;
  onClose: () => void;
  onToast: (msg: string) => void;
};

type ResourceDraft = {
  title: string;
  aliasesText: string;
  content: string;
};

function draftFromAsset(asset: WorkAsset | null): ResourceDraft {
  if (!asset) return { title: "", aliasesText: "", content: "" };
  return {
    title: asset.title,
    aliasesText: asset.aliases.join("、"),
    content: asset.content,
  };
}

export default function ResourceEditorPage({
  workId,
  workTitle,
  asset,
  onSaved,
  onDelete,
  onClose,
  onToast,
}: ResourceEditorPageProps) {
  const isNew = !asset;
  const [draft, setDraft] = useState<ResourceDraft>(() => draftFromAsset(asset));
  const [initialSnapshot] = useState(() => JSON.stringify(draftFromAsset(asset)));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const dirty = JSON.stringify(draft) !== initialSnapshot;
  const title = draft.title.trim();

  async function handleSave() {
    if (saving) return;
    if (!title) {
      setError("请填写资料标题。");
      return;
    }
    setSaving(true);
    setError("");
    try {
      const saved = await saveWorkAsset({
        id: asset?.id,
        workId,
        kind: "style",
        title,
        aliases: draft.aliasesText
          .split(/[，,、\n]/)
          .map((s) => s.trim())
          .filter(Boolean),
        content: draft.content,
        summary: draft.content.trim().slice(0, 72),
        source: asset?.source || "manual",
      });
      onSaved(saved, isNew);
      onToast(isNew ? `已新建资料「${saved.title}」` : `已保存资料「${saved.title}」`);
      onClose();
    } catch (err) {
      console.error("save resource failed", err);
      setError("保存失败，请重试。");
    } finally {
      setSaving(false);
    }
  }

  async function handleDelete() {
    if (!asset || !onDelete || deleting) return;
    setDeleting(true);
    try {
      const ok = await onDelete(asset);
      setDeleteOpen(false);
      if (ok) onClose();
    } finally {
      setDeleting(false);
    }
  }

  const footerStart =
    asset && onDelete ? (
      <button
        type="button"
        className="editor-delete-btn"
        disabled={saving || deleting}
        onClick={() => setDeleteOpen(true)}
      >
        删除
      </button>
    ) : null;

  return (
    <>
      <EditorPageShell
        title={`${isNew ? "新建" : "编辑"}资料`}
        backLabel="资料"
        context={`《${workTitle || "未命名作品"}》· 文风与杂项资料`}
        dirty={dirty}
        blocked={saving || deleting}
        onClose={onClose}
        footerStart={footerStart}
        footerActions={
          <button
            type="button"
            className="primary editor-save-btn"
            disabled={saving || !title}
            onClick={() => void handleSave()}
          >
            {saving ? "保存中…" : "保存资料"}
          </button>
        }
      >
        <section className="editor-section">
          <h2 className="editor-section-title">基本信息</h2>
          <label className="wc-field">
            <span>标题</span>
            <input
              autoFocus={isNew}
              value={draft.title}
              onChange={(e) => setDraft({ ...draft, title: e.target.value })}
              placeholder="例如：文风范例 / 杂项资料"
            />
          </label>
          <label className="wc-field">
            <span>别名（选填）</span>
            <input
              value={draft.aliasesText}
              onChange={(e) => setDraft({ ...draft, aliasesText: e.target.value })}
              placeholder="用逗号或顿号分隔"
            />
          </label>
        </section>

        <section className="editor-section">
          <h2 className="editor-section-title">资料内容</h2>
          <label className="wc-field">
            <span>内容</span>
            <textarea
              className="editor-prose-area"
              rows={14}
              value={draft.content}
              onChange={(e) => setDraft({ ...draft, content: e.target.value })}
              placeholder="粘贴 1–2 段最能代表你文风的原文，或记录其他杂项资料。"
            />
          </label>
          {error ? (
            <p className="asset-error" role="alert">
              {error}
            </p>
          ) : null}
        </section>
      </EditorPageShell>

      {deleteOpen && asset ? (
        <ConfirmDialog
          title="删除资料"
          message={`删除后会移入回收站保留 30 天，可在「设置 → 回收站」恢复。确定删除资料「${asset.title}」吗？`}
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
