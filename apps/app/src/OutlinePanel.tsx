import { useEffect, useMemo, useState } from "react";
import { useAndroidBack } from "./backNav";
import OutlineEditorPage, { type OutlineEditorTarget } from "./OutlineEditorPage";
import {
  deleteOutlineNode,
  saveOutlineNode,
  type Chapter,
  type Foreshadowing,
  type OutlineNode,
  type OutlineNodeType,
  type Volume,
  type WorkAsset,
} from "./db";
import { groupOutlineNodes, OUTLINE_STATUS_LABEL } from "./workCenter";

type OutlinePanelProps = {
  workId: string;
  workTitle: string;
  workIntro: string;
  nodes: OutlineNode[];
  assets: WorkAsset[];
  volumes: Volume[];
  chapters: Chapter[];
  foreshadowings?: Foreshadowing[];
  onChange: (updater: (prev: OutlineNode[]) => OutlineNode[]) => void;
  onOpenChapter: (chapterId: string) => void;
  onCreateChapterFromOutline: (node: OutlineNode) => Promise<string | null>;
  onOpenForeshadowing?: (chapterId: string) => void;
  onToast: (msg: string) => void;
};

export default function OutlinePanel({
  workId,
  workTitle,
  workIntro,
  nodes,
  assets,
  chapters,
  foreshadowings = [],
  onChange,
  onOpenChapter,
  onCreateChapterFromOutline,
  onOpenForeshadowing,
  onToast,
}: OutlinePanelProps) {
  const [editor, setEditor] = useState<OutlineEditorTarget | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [busyNodeId, setBusyNodeId] = useState<string | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [freshId, setFreshId] = useState<string | null>(null);

  useEffect(() => {
    if (!freshId) return;
    const timer = window.setTimeout(() => {
      setFreshId((cur) => (cur === freshId ? null : cur));
    }, 1400);
    return () => window.clearTimeout(timer);
  }, [freshId]);

  useAndroidBack(() => {
    if (deletingId) {
      setDeletingId(null);
      return true;
    }
    if (expandedId) {
      setExpandedId(null);
      return true;
    }
    return false;
  });

  const sections = useMemo(() => groupOutlineNodes(nodes), [nodes]);
  const characters = assets.filter((a) => a.kind === "character");
  const loreAssets = assets.filter((a) => a.kind === "lore");
  const chapterMap = new Map(chapters.map((c) => [c.id, c]));

  function openNew(type: OutlineNodeType, parentId = "") {
    setDeletingId(null);
    setExpandedId(null);
    setEditor({ node: null, type, parentId });
  }

  function openEdit(node: OutlineNode) {
    setDeletingId(null);
    setExpandedId(null);
    setEditor({ node, type: node.type });
  }

  function handleEditorSaved(saved: OutlineNode) {
    onChange((prev) => {
      const exists = prev.some((n) => n.id === saved.id);
      return exists ? prev.map((n) => (n.id === saved.id ? saved : n)) : [...prev, saved];
    });
    setExpandedId(saved.id);
    setFreshId(saved.id);
  }

  async function performDelete(node: OutlineNode): Promise<boolean> {
    try {
      await deleteOutlineNode(node.id);
      onChange((prev) =>
        prev
          .filter((n) => n.id !== node.id)
          .map((n) => (n.parentId === node.id ? { ...n, parentId: null } : n)),
      );
      setDeletingId(null);
      setExpandedId((cur) => (cur === node.id ? null : cur));
      if (freshId === node.id) setFreshId(null);
      onToast(`已删除大纲「${node.title}」`);
      return true;
    } catch (err) {
      onToast("删除大纲失败");
      return false;
    }
  }

  async function handleDelete(node: OutlineNode) {
    setBusyNodeId(node.id);
    try {
      await performDelete(node);
    } finally {
      setBusyNodeId(null);
    }
  }

  async function moveSibling(node: OutlineNode, direction: -1 | 1) {
    const siblings = nodes
      .filter(
        (n) =>
          n.type === node.type &&
          (n.parentId ?? null) === (node.parentId ?? null) &&
          (node.type !== "chapter" || n.parentId === node.parentId),
      )
      .sort((a, b) => a.sortOrder - b.sortOrder || a.createdAt - b.createdAt);
    const index = siblings.findIndex((n) => n.id === node.id);
    const swapWith = siblings[index + direction];
    if (!swapWith) return;
    setBusyNodeId(node.id);
    try {
      const a = await saveOutlineNode({ ...node, sortOrder: swapWith.sortOrder });
      const b = await saveOutlineNode({ ...swapWith, sortOrder: node.sortOrder });
      onChange((prev) => prev.map((n) => (n.id === a.id ? a : n.id === b.id ? b : n)));
    } catch (err) {
      onToast("调整顺序失败");
    } finally {
      setBusyNodeId(null);
    }
  }

  async function createChapterFor(node: OutlineNode) {
    setBusyNodeId(node.id);
    try {
      const chapterId = await onCreateChapterFromOutline(node);
      if (chapterId) {
        onToast(`已按大纲建立章节「${node.title}」`);
      }
    } finally {
      setBusyNodeId(null);
    }
  }

  const renderChapterCard = (node: OutlineNode) => {
    const linkedChapter = node.chapterId ? chapterMap.get(node.chapterId) ?? null : null;
    const expanded = expandedId === node.id;
    const busy = busyNodeId === node.id;
    const charNames = node.characterIds
      .map((id) => characters.find((c) => c.id === id)?.title)
      .filter(Boolean);
    const loreNames = node.loreIds
      .map((id) => loreAssets.find((a) => a.id === id)?.title)
      .filter(Boolean);
    return (
      <article
        key={node.id}
        className={`wc-outline-card chapter${expanded ? " expanded" : ""}${freshId === node.id ? " fresh" : ""}`}
      >
        <button
          type="button"
          className="wc-outline-card-main"
          onClick={() => setExpandedId(expanded ? null : node.id)}
        >
          <div className="wc-outline-row">
            <span className="wc-outline-title">{node.title}</span>
            <span className={`wc-status ${node.status}`}>{OUTLINE_STATUS_LABEL[node.status]}</span>
          </div>
          {node.summary.trim() ? <p className="wc-outline-summary">{node.summary}</p> : null}
          <div className="wc-outline-meta">
            {linkedChapter ? (
              <span>
                正文：{linkedChapter.title} · {linkedChapter.wordCount} 字
              </span>
            ) : (
              <span>还没有对应章节</span>
            )}
            {node.source === "ai" ? <span className="wc-ai-badge">AI 拟定</span> : null}
            {charNames.length ? <span>人物 {charNames.length}</span> : null}
            {loreNames.length ? <span>设定 {loreNames.length}</span> : null}
            <span>{expanded ? "收起" : "展开"}</span>
          </div>
        </button>
        {expanded ? (
          <div className="wc-outline-detail">
            {node.beats.length ? (
              <ol className="wc-beats">
                {node.beats.map((b, i) => (
                  <li key={`${i}-${b}`}>{b}</li>
                ))}
              </ol>
            ) : null}
            {!node.beats.length && node.notes.trim() ? (
              <p className="wc-outline-notes">{node.notes}</p>
            ) : null}
            {charNames.length ? <p className="wc-link-line">出场人物：{charNames.join("、")}</p> : null}
            {loreNames.length ? <p className="wc-link-line">相关设定：{loreNames.join("、")}</p> : null}
            {node.beats.length && node.notes.trim() ? (
              <p className="wc-link-line">补充：{node.notes}</p>
            ) : null}
            <div className="wc-action-row">
              <button type="button" className="wc-btn" disabled={busy} onClick={() => openEdit(node)}>
                编辑
              </button>
              {linkedChapter ? (
                <button
                  type="button"
                  className="wc-btn primary-soft"
                  disabled={busy}
                  onClick={() => onOpenChapter(linkedChapter.id)}
                >
                  打开正文
                </button>
              ) : (
                <button
                  type="button"
                  className="wc-btn primary-soft"
                  disabled={busy}
                  onClick={() => void createChapterFor(node)}
                >
                  按大纲建章
                </button>
              )}
              <button
                type="button"
                className="wc-btn"
                disabled={busy}
                onClick={() => void moveSibling(node, -1)}
              >
                上移
              </button>
              <button
                type="button"
                className="wc-btn"
                disabled={busy}
                onClick={() => void moveSibling(node, 1)}
              >
                下移
              </button>
              {deletingId === node.id ? (
                <>
                  <button type="button" className="wc-btn danger" disabled={busy} onClick={() => void handleDelete(node)}>
                    确认删除
                  </button>
                  <button type="button" className="wc-btn" onClick={() => setDeletingId(null)}>
                    取消
                  </button>
                </>
              ) : (
                <button type="button" className="wc-btn danger" onClick={() => setDeletingId(node.id)}>
                  删除
                </button>
              )}
            </div>
          </div>
        ) : null}
      </article>
    );
  };

  return (
    <div className="wc-outline">
      <div className="wc-outline-toolbar">
        <button type="button" className="primary" onClick={() => openNew("chapter")}>
          ＋ 新建章节大纲
        </button>
        <button type="button" className="wc-btn" onClick={() => openNew("volume")}>
          ＋ 新建卷
        </button>
        <button type="button" className="wc-btn" onClick={() => openNew("note")}>
          ＋ 自由记录
        </button>
      </div>

      {sections.premise ? (
        <section className={`wc-premise${freshId === sections.premise.id ? " fresh" : ""}`}>
          <div className="wc-section-title">
            <span>作品总纲</span>
            <button type="button" className="prompt-link-btn" onClick={() => openEdit(sections.premise!)}>
              编辑
            </button>
          </div>
          <h3>{sections.premise.title || workTitle}</h3>
          <p>{sections.premise.summary || workIntro || "还没有写总纲。先写下这本书的主题、主线和核心冲突。"}</p>
          {sections.premise.notes.trim() ? <p className="wc-link-line">{sections.premise.notes}</p> : null}
        </section>
      ) : (
        <section className="wc-premise empty">
          <div className="wc-section-title">
            <span>作品总纲</span>
            <button type="button" className="prompt-link-btn" onClick={() => openNew("premise")}>
              ＋ 写总纲
            </button>
          </div>
          <p>{workIntro || "先写下这本书的主题、主线和核心冲突，AI 写章时会优先参考。"}</p>
        </section>
      )}

      {sections.volumes.map(({ volume, chapters: volumeChapters }) => {
        const expanded = expandedId === volume.id;
        const busy = busyNodeId === volume.id;
        const volIndex = sections.volumes.findIndex((v) => v.volume.id === volume.id);
        return (
          <section key={volume.id} className={`wc-volume${freshId === volume.id ? " fresh" : ""}`}>
            <div className="wc-volume-head">
              <button
                type="button"
                className="wc-volume-main"
                onClick={() => setExpandedId(expanded ? null : volume.id)}
              >
                <span className="wc-volume-title">{volume.title || "未命名卷"}</span>
                <span className="wc-group-count">{volumeChapters.length} 章大纲</span>
              </button>
              <div className="wc-action-row">
                <button type="button" className="wc-btn" onClick={() => openNew("chapter", volume.id)}>
                  ＋ 章节
                </button>
                <button type="button" className="wc-btn" disabled={busy} onClick={() => openEdit(volume)}>
                  编辑卷
                </button>
                <button
                  type="button"
                  className="wc-btn"
                  disabled={busy || volIndex === 0}
                  onClick={() => void moveSibling(volume, -1)}
                >
                  上移
                </button>
                <button
                  type="button"
                  className="wc-btn"
                  disabled={busy || volIndex === sections.volumes.length - 1}
                  onClick={() => void moveSibling(volume, 1)}
                >
                  下移
                </button>
              </div>
            </div>
            {volume.summary.trim() ? <p className="wc-outline-summary">{volume.summary}</p> : null}
            {volume.notes.trim() && expanded ? <p className="wc-link-line">{volume.notes}</p> : null}
            {volumeChapters.length ? (
              <div className="wc-outline-list">
                {volumeChapters.map((node) => renderChapterCard(node))}
              </div>
            ) : (
              <p className="wc-hint">这一卷还没有章节大纲。</p>
            )}
          </section>
        );
      })}

      {sections.looseChapters.length ? (
        <section className="wc-volume">
          <div className="wc-volume-head">
            <div className="wc-volume-main">
              <span className="wc-volume-title">未归卷的章节大纲</span>
              <span className="wc-group-count">{sections.looseChapters.length} 章大纲</span>
            </div>
          </div>
          <div className="wc-outline-list">
            {sections.looseChapters.map((node) => renderChapterCard(node))}
          </div>
        </section>
      ) : null}

      <section className="wc-volume">
        <div className="wc-volume-head">
          <div className="wc-volume-main">
            <span className="wc-volume-title">自由记录 / 旧版大纲</span>
            <span className="wc-group-count">{sections.notes.length} 条记录</span>
          </div>
        </div>
        {sections.notes.length ? (
          <div className="wc-outline-list">
            {sections.notes.map((node) => {
              const expanded = expandedId === node.id;
              const busy = busyNodeId === node.id;
              return (
                <article
                  key={node.id}
                  className={`wc-outline-card note${expanded ? " expanded" : ""}${freshId === node.id ? " fresh" : ""}`}
                >
                  <button
                    type="button"
                    className="wc-outline-card-main"
                    onClick={() => setExpandedId(expanded ? null : node.id)}
                  >
                    <div className="wc-outline-row">
                      <span className="wc-outline-title">{node.title}</span>
                      <span className={`wc-status ${node.status}`}>{OUTLINE_STATUS_LABEL[node.status]}</span>
                    </div>
                    <p className="wc-outline-summary">{node.summary || node.notes.slice(0, 120)}</p>
                  </button>
                  {expanded ? (
                    <div className="wc-outline-detail">
                      {node.notes.trim() ? <p className="wc-outline-notes">{node.notes}</p> : <p className="wc-hint">暂无内容。</p>}
                      <div className="wc-action-row">
                        <button type="button" className="wc-btn" disabled={busy} onClick={() => openEdit(node)}>
                          编辑
                        </button>
                        {deletingId === node.id ? (
                          <>
                            <button type="button" className="wc-btn danger" disabled={busy} onClick={() => void handleDelete(node)}>
                              确认删除
                            </button>
                            <button type="button" className="wc-btn" onClick={() => setDeletingId(null)}>
                              取消
                            </button>
                          </>
                        ) : (
                          <button type="button" className="wc-btn danger" onClick={() => setDeletingId(node.id)}>
                            删除
                          </button>
                        )}
                      </div>
                    </div>
                  ) : null}
                </article>
              );
            })}
          </div>
        ) : (
          <p className="wc-hint">还没放进卷里的零散大纲、临时想法或旧版大纲资料可以记在这里。</p>
        )}
      </section>

      {!sections.volumes.length && !sections.looseChapters.length ? (
        <div className="wc-empty">还没有章节大纲。点上方「新建章节大纲」开始搭大纲，或者用 AI 创作生成方案后存进这里。</div>
      ) : null}

      {editor ? (
        <OutlineEditorPage
          workId={workId}
          workTitle={workTitle}
          nodes={nodes}
          assets={assets}
          chapters={chapters}
          foreshadowings={foreshadowings}
          target={editor}
          onSaved={handleEditorSaved}
          onDelete={editor.node ? performDelete : undefined}
          onOpenForeshadowing={onOpenForeshadowing}
          onClose={() => setEditor(null)}
          onToast={onToast}
        />
      ) : null}
    </div>
  );
}
