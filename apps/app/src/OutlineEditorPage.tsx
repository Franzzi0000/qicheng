import { useMemo, useState } from "react";
import EditorPageShell from "./EditorPageShell";
import ConfirmDialog from "./ConfirmDialog";
import {
  saveOutlineNode,
  type Chapter,
  type Foreshadowing,
  type OutlineNode,
  type OutlineNodeStatus,
  type OutlineNodeType,
  type WorkAsset,
} from "./db";
import { groupOutlineNodes, nextOutlineSort, OUTLINE_STATUS_LABEL } from "./workCenter";

export type OutlineEditorTarget = {
  node: OutlineNode | null;
  type: OutlineNodeType;
  parentId?: string;
};

type OutlineEditorPageProps = {
  workId: string;
  workTitle: string;
  nodes: OutlineNode[];
  assets: WorkAsset[];
  chapters: Chapter[];
  foreshadowings?: Foreshadowing[];
  target: OutlineEditorTarget;
  onSaved: (node: OutlineNode, isNew: boolean) => void;
  onDelete?: (node: OutlineNode) => Promise<boolean>;
  onOpenForeshadowing?: (chapterId: string) => void;
  onClose: () => void;
  onToast: (msg: string) => void;
};

type Draft = {
  id?: string;
  type: OutlineNodeType;
  parentId: string;
  title: string;
  summary: string;
  beatsText: string;
  notes: string;
  status: OutlineNodeStatus;
  chapterId: string;
  characterIds: string[];
  loreIds: string[];
  source: string;
  sortOrder?: number;
};

const STATUS_OPTIONS: OutlineNodeStatus[] = ["planned", "writing", "done"];

function draftFromNode(node: OutlineNode): Draft {
  return {
    id: node.id,
    type: node.type,
    parentId: node.parentId ?? "",
    title: node.title,
    summary: node.summary,
    beatsText: node.beats.join("\n"),
    notes: node.notes,
    status: node.status,
    chapterId: node.chapterId ?? "",
    characterIds: node.characterIds,
    loreIds: node.loreIds,
    source: node.source,
    sortOrder: node.sortOrder,
  };
}

function newDraft(target: OutlineEditorTarget, nodes: OutlineNode[]): Draft {
  const type = target.type;
  const parentId = target.parentId ?? "";
  return {
    type,
    parentId,
    title:
      type === "premise"
        ? "作品总纲"
        : type === "volume"
          ? `第${nodes.filter((n) => n.type === "volume").length + 1}卷`
          : type === "note"
            ? nodes.some((n) => n.source === "legacy") && !nodes.some((n) => n.type === "note" && n.source !== "legacy")
              ? "旧版大纲资料"
              : "自由记录"
            : "",
    summary: "",
    beatsText: "",
    notes: "",
    status: type === "note" ? "note" : "planned",
    chapterId: "",
    characterIds: [],
    loreIds: [],
    source: "manual",
    sortOrder: nextOutlineSort(nodes, type, parentId || null),
  };
}

function kindTitle(type: OutlineNodeType): string {
  return type === "chapter"
    ? "章节大纲"
    : type === "volume"
      ? "卷大纲"
      : type === "premise"
        ? "作品总纲"
        : "大纲记录";
}

function serializeDraft(draft: Draft): string {
  return JSON.stringify(draft);
}

function toggleId(list: string[], id: string): string[] {
  return list.includes(id) ? list.filter((x) => x !== id) : [...list, id];
}

export default function OutlineEditorPage({
  workId,
  workTitle,
  nodes,
  assets,
  chapters,
  foreshadowings = [],
  target,
  onSaved,
  onDelete,
  onOpenForeshadowing,
  onClose,
  onToast,
}: OutlineEditorPageProps) {
  const isNew = !target.node;
  const label = kindTitle(target.type);
  const [draft, setDraft] = useState<Draft>(() =>
    target.node ? draftFromNode(target.node) : newDraft(target, nodes),
  );
  const [initialSnapshot] = useState(() => serializeDraft(draft));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const sections = useMemo(() => groupOutlineNodes(nodes), [nodes]);
  const characters = assets.filter((a) => a.kind === "character");
  const loreAssets = assets.filter((a) => a.kind === "lore");
  const dirty = serializeDraft(draft) !== initialSnapshot;

  const isChapter = draft.type === "chapter";
  const isPremise = draft.type === "premise";
  const isVolume = draft.type === "volume";
  const isNote = draft.type === "note";

  const chapterForeshadowCount = useMemo(() => {
    if (!draft.chapterId) return 0;
    return foreshadowings.filter(
      (item) =>
        item.status !== "abandoned" &&
        (item.plantChapterId === draft.chapterId ||
          item.plannedResolveChapterId === draft.chapterId ||
          item.resolveChapterId === draft.chapterId),
    ).length;
  }, [foreshadowings, draft.chapterId]);

  async function persistDraft(closeAfter: boolean): Promise<boolean> {
    if (saving) return false;
    const title = draft.title.trim();
    if (!title) {
      setError("请填写标题。");
      return false;
    }
    setSaving(true);
    setError("");
    try {
      const beats = draft.beatsText
        .split(/\r?\n/)
        .map((line) => line.replace(/^\s*(?:[-*•]|\d+[.、)])\s*/, "").trim())
        .filter(Boolean);
      const saved = await saveOutlineNode({
        id: draft.id,
        workId,
        type: draft.type,
        parentId: draft.type === "chapter" && draft.parentId ? draft.parentId : null,
        title,
        summary: draft.summary,
        notes: draft.notes,
        beats,
        status: draft.type === "note" ? "note" : draft.status,
        chapterId: draft.type === "chapter" && draft.chapterId ? draft.chapterId : null,
        characterIds: draft.characterIds,
        loreIds: draft.loreIds,
        sortOrder: draft.sortOrder,
        source: draft.source || "manual",
      });
      onSaved(saved, isNew);
      onToast(isNew ? `已新建大纲「${saved.title}」` : `已保存大纲「${saved.title}」`);
      if (closeAfter) onClose();
      return true;
    } catch (err) {
      console.error("save outline failed", err);
      setError("保存大纲失败，请重试。");
      return false;
    } finally {
      setSaving(false);
    }
  }

  async function handleSave() {
    await persistDraft(true);
  }

  async function handleOpenForeshadowing() {
    if (!draft.chapterId || !onOpenForeshadowing || saving) return;
    if (dirty) {
      const ok = await persistDraft(false);
      if (!ok) return;
    }
    onOpenForeshadowing(draft.chapterId);
  }

  async function handleDelete() {
    if (!target.node || !onDelete || deleting) return;
    setDeleting(true);
    try {
      const ok = await onDelete(target.node);
      setDeleteOpen(false);
      if (ok) onClose();
    } finally {
      setDeleting(false);
    }
  }

  const footerStart =
    target.node && onDelete ? (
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
        title={`${isNew ? "新建" : "编辑"}${label}`}
        backLabel="大纲"
        context={`《${workTitle || "未命名作品"}》· 大纲`}
        dirty={dirty}
        blocked={saving || deleting}
        onClose={onClose}
        footerStart={footerStart}
        footerActions={
          <button
            type="button"
            className="primary editor-save-btn"
            disabled={saving || !draft.title.trim()}
            onClick={() => void handleSave()}
          >
            {saving ? "保存中…" : "保存大纲"}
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
              placeholder={isChapter ? "填写章节标题" : "填写分卷标题"}
            />
          </label>

          {isChapter ? (
            <div className="wc-field-grid">
              <label className="wc-field">
                <span>所属卷</span>
                <select
                  value={draft.parentId}
                  onChange={(e) => setDraft({ ...draft, parentId: e.target.value })}
                >
                  <option value="">未归卷</option>
                  {sections.volumes.map(({ volume }) => (
                    <option key={volume.id} value={volume.id}>
                      {volume.title}
                    </option>
                  ))}
                </select>
              </label>
              <label className="wc-field">
                <span>状态</span>
                <select
                  value={draft.status}
                  onChange={(e) => setDraft({ ...draft, status: e.target.value as OutlineNodeStatus })}
                >
                  {STATUS_OPTIONS.map((st) => (
                    <option key={st} value={st}>
                      {OUTLINE_STATUS_LABEL[st]}
                    </option>
                  ))}
                </select>
              </label>
            </div>
          ) : null}

          {isChapter ? (
            <label className="wc-field">
              <span>关联实际章节</span>
              <select
                value={draft.chapterId}
                onChange={(e) => setDraft({ ...draft, chapterId: e.target.value })}
              >
                <option value="">暂不关联</option>
                {chapters.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.title}（{c.wordCount} 字）
                  </option>
                ))}
              </select>
            </label>
          ) : null}
        </section>

        <section className="editor-section">
          <h2 className="editor-section-title">内容</h2>
          <label className="wc-field">
            <span>{isChapter ? "本章概要" : isPremise ? "总纲：主题、主线与核心冲突" : "概要"}</span>
            <textarea
              rows={isPremise ? 7 : 4}
              value={draft.summary}
              onChange={(e) => setDraft({ ...draft, summary: e.target.value })}
              placeholder={
                isPremise
                  ? "这本书讲什么、主角要什么、最大的阻力是什么、结局方向……"
                  : isVolume
                    ? "这一卷主要推进什么、卷末发生什么变化"
                    : "一两句话概括这部分内容"
              }
            />
          </label>

          {isChapter ? (
            <label className="wc-field">
              <span>情节点（一行一个）</span>
              <textarea
                rows={7}
                value={draft.beatsText}
                onChange={(e) => setDraft({ ...draft, beatsText: e.target.value })}
                placeholder={"按先后顺序写下本章关键节点，每行一条：\n开场发生什么\n矛盾如何推进\n章节在哪里收束"}
              />
            </label>
          ) : null}

          {!isChapter && !isNote ? (
            <label className="wc-field">
              <span>补充说明</span>
              <textarea
                rows={5}
                value={draft.notes}
                onChange={(e) => setDraft({ ...draft, notes: e.target.value })}
                placeholder="其他需要记住的内容"
              />
            </label>
          ) : null}

          {isNote ? (
            <label className="wc-field">
              <span>正文</span>
              <textarea
                className="editor-prose-area"
                rows={14}
                value={draft.notes}
                onChange={(e) => setDraft({ ...draft, notes: e.target.value })}
                placeholder="自由记录大纲、伏笔或阶段想法"
              />
            </label>
          ) : null}
        </section>

        {isChapter ? (
          <section className="editor-section">
            <h2 className="editor-section-title">关联与补充</h2>
            <div className="wc-field">
              <span>出场人物</span>
              {characters.length ? (
                <div className="wc-chip-picker">
                  {characters.map((a) => (
                    <button
                      type="button"
                      key={a.id}
                      className={`wc-pick-chip${draft.characterIds.includes(a.id) ? " on" : ""}`}
                      onClick={() =>
                        setDraft({ ...draft, characterIds: toggleId(draft.characterIds, a.id) })
                      }
                    >
                      {a.title}
                    </button>
                  ))}
                </div>
              ) : (
                <p className="wc-hint">还没有人物档案，可先到「人物」里新建。</p>
              )}
            </div>
            <div className="wc-field">
              <span>相关设定</span>
              {loreAssets.length ? (
                <div className="wc-chip-picker">
                  {loreAssets.map((a) => (
                    <button
                      type="button"
                      key={a.id}
                      className={`wc-pick-chip${draft.loreIds.includes(a.id) ? " on" : ""}`}
                      onClick={() => setDraft({ ...draft, loreIds: toggleId(draft.loreIds, a.id) })}
                    >
                      {a.title}
                    </button>
                  ))}
                </div>
              ) : (
                <p className="wc-hint">还没有世界观设定，可先到「世界观」里新建。</p>
              )}
            </div>
            <label className="wc-field">
              <span>补充说明</span>
              <textarea
                rows={4}
                value={draft.notes}
                onChange={(e) => setDraft({ ...draft, notes: e.target.value })}
                placeholder="节奏提醒、需要呼应的细节（伏笔请记到伏笔管理）"
              />
            </label>
            {draft.chapterId ? (
              onOpenForeshadowing ? (
                <div className="oe-fs-row">
                  <button
                    type="button"
                    className="oe-fs-link"
                    disabled={saving}
                    onClick={() => void handleOpenForeshadowing()}
                  >
                    本章伏笔（{chapterForeshadowCount} 条）→ 去伏笔管理
                  </button>
                  <span className="wc-hint">
                    埋设、计划回收与实际回收统一在伏笔管理维护；{dirty ? "点击会先保存当前大纲再前往。" : "本栏的补充说明保留不变。"}
                  </span>
                </div>
              ) : (
                <p className="wc-hint">
                  伏笔的埋设、计划回收和实际回收请到伏笔管理记录；本栏保留节奏提醒和需要呼应的细节。
                </p>
              )
            ) : (
              <p className="wc-hint">
                关联实际章节后，可以在这里直接前往该章的伏笔管理；伏笔本身请统一记到伏笔管理。
              </p>
            )}
          </section>
        ) : null}

        {error ? (
          <p className="asset-error" role="alert">
            {error}
          </p>
        ) : null}
      </EditorPageShell>

      {deleteOpen && target.node ? (
        <ConfirmDialog
          title="删除大纲"
          message={`确定删除大纲「${target.node.title}」吗？删除后无法恢复。`}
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
