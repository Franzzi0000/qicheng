import { useState } from "react";
import EditorPageShell from "./EditorPageShell";
import ConfirmDialog from "./ConfirmDialog";
import { saveWorkAsset, type WorkAsset } from "./db";
import {
  assetCategory,
  CHARACTER_FIELDS,
  CHARACTER_ROLES,
  LORE_CATEGORIES,
  LORE_FIELDS,
  type AssetFieldDef,
} from "./workCenter";

type AssetKind = "character" | "lore";

type AssetEditorPageProps = {
  kind: AssetKind;
  workId: string;
  workTitle: string;
  asset: WorkAsset | null;
  onSaved: (asset: WorkAsset, isNew: boolean) => void;
  onDelete?: (asset: WorkAsset) => Promise<boolean>;
  onClose: () => void;
  onToast: (msg: string) => void;
};

type AssetDraft = {
  id?: string;
  kind: AssetKind;
  title: string;
  aliasesText: string;
  category: string;
  summary: string;
  meta: Record<string, string>;
  content: string;
  source: string;
};

function fieldsFor(kind: AssetKind): AssetFieldDef[] {
  return kind === "character" ? CHARACTER_FIELDS : LORE_FIELDS;
}

function categoriesFor(kind: AssetKind): string[] {
  return kind === "character" ? CHARACTER_ROLES : LORE_CATEGORIES;
}

function draftFromAsset(kind: AssetKind, asset: WorkAsset | null): AssetDraft {
  if (!asset) {
    return {
      kind,
      title: "",
      aliasesText: "",
      category: "其他",
      summary: "",
      meta: {},
      content: "",
      source: "manual",
    };
  }
  return {
    id: asset.id,
    kind: asset.kind === "lore" ? "lore" : "character",
    title: asset.title,
    aliasesText: asset.aliases.join("、"),
    category: assetCategory(asset),
    summary: asset.summary,
    meta: { ...asset.meta },
    content: asset.content,
    source: asset.source || "manual",
  };
}

function serializeDraft(draft: AssetDraft): string {
  return JSON.stringify(draft);
}

export default function AssetEditorPage({
  kind,
  workId,
  workTitle,
  asset,
  onSaved,
  onDelete,
  onClose,
  onToast,
}: AssetEditorPageProps) {
  const kindLabel = kind === "character" ? "人物" : "世界观";
  const isNew = !asset;
  const fdefs = fieldsFor(kind);
  const cats = categoriesFor(kind);
  const initialCategory = asset ? assetCategory(asset) : "其他";
  const [draft, setDraft] = useState<AssetDraft>(() => draftFromAsset(kind, asset));
  const [initialSnapshot] = useState(() => serializeDraft(draftFromAsset(kind, asset)));
  const [customMode, setCustomMode] = useState(() => !cats.includes(initialCategory));
  const [customCategory, setCustomCategory] = useState(() => (cats.includes(initialCategory) ? "" : initialCategory));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const dirty = serializeDraft(draft) !== initialSnapshot;
  const title = draft.title.trim();

  async function handleSave() {
    if (saving) return;
    if (!title) {
      setError(`请填写${kindLabel}名称。`);
      return;
    }
    setSaving(true);
    setError("");
    try {
      const saved = await saveWorkAsset({
        id: draft.id,
        workId,
        kind: draft.kind,
        title,
        aliases: draft.aliasesText
          .split(/[，,、\n]/)
          .map((s) => s.trim())
          .filter(Boolean),
        content: draft.content,
        summary: draft.summary,
        category: (customMode ? customCategory.trim() : draft.category.trim()) || "其他",
        meta: draft.meta,
        source: draft.source || "manual",
      });
      onSaved(saved, isNew);
      onToast(isNew ? `已新建${kindLabel}「${saved.title}」` : `已保存${kindLabel}「${saved.title}」`);
      onClose();
    } catch (err) {
      console.error("save asset failed", err);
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
      if (ok) {
        setDeleteOpen(false);
        onClose();
      } else {
        setDeleteOpen(false);
      }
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
        title={`${isNew ? "新建" : "编辑"}${kindLabel}`}
        backLabel={kindLabel}
        context={`《${workTitle || "未命名作品"}》· ${kindLabel}`}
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
            {saving ? "保存中…" : `保存${kindLabel}`}
          </button>
        }
      >
        <section className="editor-section">
          <h2 className="editor-section-title">基本信息</h2>
          <label className="wc-field">
            <span>{kind === "character" ? "姓名" : "设定名称"}</span>
            <input
              autoFocus={isNew}
              value={draft.title}
              onChange={(e) => setDraft({ ...draft, title: e.target.value })}
              placeholder={
                kind === "character"
                  ? "填写人物姓名"
                  : "填写名称，如地名、功法、势力或物品"
              }
            />
          </label>
          <div className="wc-field-grid">
            <div className="wc-field">
              <span>{kind === "character" ? "角色定位" : "分类"}</span>
              <select
                aria-label={kind === "character" ? "角色定位" : "分类"}
                value={customMode ? "__custom__" : draft.category}
                onChange={(e) => {
                  const value = e.target.value;
                  if (value === "__custom__") {
                    setCustomMode(true);
                    setCustomCategory("");
                    setDraft({ ...draft, category: "" });
                    return;
                  }
                  setCustomMode(false);
                  setCustomCategory("");
                  setDraft({ ...draft, category: value });
                }}
              >
                {cats.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
                <option value="__custom__">自定义…</option>
              </select>
              {customMode ? (
                <input
                  className="asset-custom-category-input"
                  aria-label={kind === "character" ? "自定义角色定位" : "自定义分类"}
                  value={customCategory}
                  maxLength={24}
                  onChange={(e) => {
                    setCustomCategory(e.target.value);
                    setDraft({ ...draft, category: e.target.value });
                  }}
                  placeholder={
                    kind === "character"
                      ? "输入自定义角色定位，留空则归为「其他」"
                      : "输入自定义分类，留空则归为「其他」"
                  }
                />
              ) : null}
            </div>
            <label className="wc-field">
              <span>别名 / 别称（选填）</span>
              <input
                value={draft.aliasesText}
                onChange={(e) => setDraft({ ...draft, aliasesText: e.target.value })}
                placeholder="用逗号或顿号分隔"
              />
            </label>
          </div>
          <label className="wc-field">
            <span>一句话简介</span>
            <textarea
              rows={3}
              value={draft.summary}
              onChange={(e) => setDraft({ ...draft, summary: e.target.value })}
              placeholder={
                kind === "character"
                  ? "用一句话说清他是谁、现在在干什么"
                  : "用一句话说清这个设定最关键的规则或特点"
              }
            />
          </label>
        </section>

        <section className="editor-section">
          <h2 className="editor-section-title">详细档案</h2>
          {fdefs.map((def) => (
            <label className="wc-field" key={def.key}>
              <span>{def.label}</span>
              {def.multiline ? (
                <textarea
                  rows={def.key === "background" || def.key === "relations" ? 5 : 4}
                  value={draft.meta[def.key] ?? ""}
                  onChange={(e) =>
                    setDraft({ ...draft, meta: { ...draft.meta, [def.key]: e.target.value } })
                  }
                  placeholder={def.placeholder}
                />
              ) : (
                <input
                  value={draft.meta[def.key] ?? ""}
                  onChange={(e) =>
                    setDraft({ ...draft, meta: { ...draft.meta, [def.key]: e.target.value } })
                  }
                  placeholder={def.placeholder}
                />
              )}
            </label>
          ))}
        </section>

        <section className="editor-section">
          <h2 className="editor-section-title">补充资料</h2>
          <label className="wc-field">
            <span>补充备注 / 原始资料</span>
            <textarea
              rows={6}
              value={draft.content}
              onChange={(e) => setDraft({ ...draft, content: e.target.value })}
              placeholder="自由记录其他细节、原始资料或补充说明。"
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
          title={`删除${kindLabel}`}
          message={`删除后会移入回收站保留 30 天，可在「设置 → 回收站」恢复。确定删除${kindLabel}「${asset.title}」吗？`}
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
