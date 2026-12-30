import { useState } from "react";
import EditorPageShell from "./EditorPageShell";
import { saveInspiration, type InspirationRecord, type OutlineNode } from "./db";

type InspirationCreatePageProps = {
  workId: string;
  workTitle: string;
  outlineNodes?: OutlineNode[];
  initialScope?: "work" | "global";
  onClose: () => void;
  onSaved: (saved: InspirationRecord) => void;
  onToast: (msg: string) => void;
};

type Draft = {
  scope: "work" | "global";
  title: string;
  content: string;
  tagsText: string;
  linkedOutlineId: string;
};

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

/**
 * 记灵感全屏二级页。
 * 与其它内容编辑页一致：返回 / 取消都走未保存确认，避免误触遮罩或下滑手势丢内容。
 */
export default function InspirationCreatePage({
  workId,
  workTitle,
  outlineNodes,
  initialScope = "work",
  onClose,
  onSaved,
  onToast,
}: InspirationCreatePageProps) {
  const [draft, setDraft] = useState<Draft>(() => ({
    scope: initialScope,
    title: "",
    content: "",
    tagsText: "",
    linkedOutlineId: "",
  }));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  const dirty =
    draft.scope !== initialScope ||
    draft.title.trim() !== "" ||
    draft.content.trim() !== "" ||
    draft.tagsText.trim() !== "" ||
    draft.linkedOutlineId !== "";

  const chapterNodes = (outlineNodes ?? []).filter(
    (n) => n.type === "chapter" || n.type === "note",
  );

  async function handleSave() {
    if (saving) return;
    const content = draft.content.trim();
    if (!content) {
      setError("先写下一点灵感。");
      return;
    }
    setSaving(true);
    setError("");
    try {
      const linkedNode =
        draft.scope === "work" && draft.linkedOutlineId
          ? chapterNodes.find((n) => n.id === draft.linkedOutlineId) ?? null
          : null;
      const saved = await saveInspiration({
        workId: draft.scope === "work" ? workId : null,
        title: draft.title.trim(),
        content,
        tags: parseTags(draft.tagsText),
        status: "inbox",
        linkedOutlineId: draft.scope === "work" ? draft.linkedOutlineId || null : null,
        linkedChapterId: draft.scope === "work" ? linkedNode?.chapterId ?? null : null,
      });
      onSaved(saved);
      onClose();
      onToast(draft.scope === "work" ? "已记入本书灵感" : "已记入全局灵感");
    } catch (err) {
      console.error("save inspiration failed", err);
      setError(
        err instanceof Error && err.message ? err.message : "保存灵感失败，请重试。",
      );
    } finally {
      setSaving(false);
    }
  }

  return (
    <EditorPageShell
      title="记灵感"
      backLabel="写作"
      context={`《${workTitle || "未命名作品"}》· 灵感`}
      dirty={dirty}
      blocked={saving}
      onClose={onClose}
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
        <h2 className="editor-section-title">归属</h2>
        <div className="wc-scope-switch" role="radiogroup" aria-label="灵感归属">
          <button
            type="button"
            role="radio"
            aria-checked={draft.scope === "work"}
            className={draft.scope === "work" ? "on" : ""}
            onClick={() => setDraft((prev) => ({ ...prev, scope: "work" }))}
          >
            本书《{workTitle || "当前作品"}》
          </button>
          <button
            type="button"
            role="radio"
            aria-checked={draft.scope === "global"}
            className={draft.scope === "global" ? "on" : ""}
            onClick={() => setDraft((prev) => ({ ...prev, scope: "global" }))}
          >
            全局灵感
          </button>
        </div>
      </section>

      <section className="editor-section">
        <h2 className="editor-section-title">灵感内容</h2>
        <label className="wc-field">
          <span>标题（可留空）</span>
          <input
            value={draft.title}
            onChange={(e) => setDraft((prev) => ({ ...prev, title: e.target.value }))}
            placeholder="没想好标题可以留空"
            maxLength={80}
            aria-label="灵感标题"
          />
        </label>
        <label className="wc-field">
          <span>内容</span>
          <textarea
            className="editor-prose-area"
            autoFocus
            rows={12}
            value={draft.content}
            onChange={(e) => setDraft((prev) => ({ ...prev, content: e.target.value }))}
            placeholder="忽然想到的一段画面、一句台词或一个新角色……先记下来，不用决定放哪一章。"
            aria-label="灵感内容"
          />
        </label>
      </section>

      <details className="insp-more">
        <summary>
          <span>更多整理（标签、关联章节）</span>
          <em>可选</em>
        </summary>
        <div className="insp-more-body">
          <label className="wc-field">
            <span>标签（用逗号、顿号或空格分开）</span>
            <input
              value={draft.tagsText}
              onChange={(e) => setDraft((prev) => ({ ...prev, tagsText: e.target.value }))}
              placeholder="例如：桥段、伏笔、角色"
            />
          </label>
          {draft.scope === "work" ? (
            chapterNodes.length ? (
              <label className="wc-field">
                <span>关联章节大纲</span>
                <select
                  value={draft.linkedOutlineId}
                  onChange={(e) =>
                    setDraft((prev) => ({ ...prev, linkedOutlineId: e.target.value }))
                  }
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
          ) : (
            <p className="wc-hint">全局灵感不关联章节；之后可在灵感库里移入作品。</p>
          )}
        </div>
      </details>

      {error ? (
        <p className="asset-error" role="alert">
          {error}
        </p>
      ) : null}
    </EditorPageShell>
  );
}