import { useEffect, useMemo, useState } from "react";
import { useAndroidBack } from "./backNav";
import AssetEditorPage from "./AssetEditorPage";
import { deleteWorkAsset, type Chapter, type OutlineNode, type WorkAsset } from "./db";
import {
  assetCategory,
  CHARACTER_FIELDS,
  CHARACTER_ROLES,
  deriveSummaryFromContent,
  LORE_CATEGORIES,
  LORE_FIELDS,
  type AssetFieldDef,
} from "./workCenter";

type AssetProfilePanelProps = {
  kind: "character" | "lore";
  workId: string;
  workTitle?: string;
  assets: WorkAsset[];
  outlineNodes: OutlineNode[];
  chapters: Chapter[];
  onChange: (updater: (prev: WorkAsset[]) => WorkAsset[]) => void;
  onOutlineNodesChange?: (updater: (prev: OutlineNode[]) => OutlineNode[]) => void;
  onToast: (msg: string) => void;
};

function fieldsFor(kind: "character" | "lore"): AssetFieldDef[] {
  return kind === "character" ? CHARACTER_FIELDS : LORE_FIELDS;
}

function categoriesFor(kind: "character" | "lore"): string[] {
  return kind === "character" ? CHARACTER_ROLES : LORE_CATEGORIES;
}

function defaultCategory(kind: "character" | "lore"): string {
  return kind === "character" ? "其他" : "其他";
}

function sourceLabel(source: string): string {
  if (source === "ai-naming" || source === "ai") return "AI 拟定";
  if (source === "inspiration") return "来自灵感";
  if (source === "legacy") return "旧版资料";
  return "";
}

export default function AssetProfilePanel({
  kind,
  workId,
  workTitle = "",
  assets,
  outlineNodes,
  chapters,
  onChange,
  onOutlineNodesChange,
  onToast,
}: AssetProfilePanelProps) {
  const [viewingId, setViewingId] = useState<string | null>(null);
  const [editorOpen, setEditorOpen] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [categoryFilter, setCategoryFilter] = useState("全部");
  const [query, setQuery] = useState("");
  const [freshId, setFreshId] = useState<string | null>(null);

  useEffect(() => {
    setConfirmDelete(false);
  }, [viewingId]);

  useEffect(() => {
    if (!freshId) return;
    const timer = window.setTimeout(() => {
      setFreshId((cur) => (cur === freshId ? null : cur));
    }, 1400);
    return () => window.clearTimeout(timer);
  }, [freshId]);

  useAndroidBack(() => {
    if (confirmDelete) {
      if (!deleting) setConfirmDelete(false);
      return true;
    }
    if (viewingId) {
      setViewingId(null);
      return true;
    }
    return false;
  });

  const kindLabel = kind === "character" ? "人物" : "世界观";
  const fdefs = fieldsFor(kind);
  const cats = categoriesFor(kind);
  const list = assets.filter((a) => a.kind === kind);
  const viewing = viewingId ? list.find((a) => a.id === viewingId) ?? null : null;
  const filterCats = useMemo(() => {
    const seen = new Set<string>(cats);
    for (const asset of list) {
      const cat = assetCategory(asset);
      if (cat && cat !== "其他") seen.add(cat);
    }
    return Array.from(seen);
  }, [cats, list]);

  useEffect(() => {
    if (categoryFilter !== "全部" && !filterCats.includes(categoryFilter)) {
      setCategoryFilter("全部");
    }
  }, [categoryFilter, filterCats]);

  const relatedOutline = useMemo(() => {
    if (!viewing) return [];
    return outlineNodes.filter((n) =>
      kind === "character" ? n.characterIds.includes(viewing.id) : n.loreIds.includes(viewing.id),
    );
  }, [outlineNodes, viewing, kind]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return list.filter((a) => {
      const cat = assetCategory(a);
      if (categoryFilter !== "全部" && cat !== categoryFilter) return false;
      if (!q) return true;
      return `${a.title} ${a.aliases.join(" ")} ${a.summary} ${a.content} ${a.category}`
        .toLowerCase()
        .includes(q);
    });
  }, [list, categoryFilter, query]);

  function openNew() {
    setEditorOpen(true);
  }

  function openEdit() {
    if (!viewing) return;
    setEditorOpen(true);
  }

  function handleEditorSaved(saved: WorkAsset, isNew: boolean) {
    onChange((prev) => {
      const exists = prev.some((a) => a.id === saved.id);
      return exists ? prev.map((a) => (a.id === saved.id ? saved : a)) : [...prev, saved];
    });
    if (isNew) {
      setViewingId(null);
      setFreshId(saved.id);
    } else {
      setViewingId(saved.id);
    }
  }

  async function deleteAsset(asset: WorkAsset): Promise<boolean> {
    if (deleting) return false;
    setDeleting(true);
    try {
      await deleteWorkAsset(asset.id);
      onOutlineNodesChange?.((prev) =>
        prev.map((n) => ({
          ...n,
          characterIds: n.characterIds.filter((x) => x !== asset.id),
          loreIds: n.loreIds.filter((x) => x !== asset.id),
        })),
      );
      onChange((prev) => prev.filter((a) => a.id !== asset.id));
      setConfirmDelete(false);
      if (viewingId === asset.id) setViewingId(null);
      if (freshId === asset.id) setFreshId(null);
      onToast(`已删除${kindLabel}「${asset.title}」，可在 设置 → 回收站 恢复`);
      return true;
    } catch (err) {
      console.error("delete asset failed", err);
      onToast("删除失败，请重试");
      return false;
    } finally {
      setDeleting(false);
    }
  }

  const editorNode = editorOpen ? (
    <AssetEditorPage
      kind={kind}
      workId={workId}
      workTitle={workTitle}
      asset={viewing}
      onSaved={handleEditorSaved}
      onDelete={viewing ? deleteAsset : undefined}
      onClose={() => setEditorOpen(false)}
      onToast={onToast}
    />
  ) : null;

  if (viewing) {
    const badge = sourceLabel(viewing.source);
    return (
      <>
        <div className="wc-subpage">
          <div className="wc-subhead">
            <button type="button" className="wc-back" onClick={() => setViewingId(null)}>
              ← 返回{kindLabel}
            </button>
            <button type="button" className="ghost wc-edit-btn" onClick={openEdit}>
              编辑
            </button>
          </div>
          <article className="wc-profile">
            <div className="wc-profile-head">
              <div>
                <p className="wc-profile-kicker">
                  {viewing.category || defaultCategory(kind)}
                  {badge ? <span className="wc-ai-badge">{badge}</span> : null}
                </p>
                <h2>{viewing.title}</h2>
                {viewing.aliases.length ? (
                  <p className="wc-profile-alias">别名：{viewing.aliases.join(" / ")}</p>
                ) : null}
              </div>
            </div>
            {viewing.summary.trim() ? (
              <p className="wc-profile-summary">{viewing.summary}</p>
            ) : null}
            {fdefs.map((def) => {
              const value = (viewing.meta[def.key] ?? "").trim();
              if (!value) return null;
              return (
                <section className="wc-profile-section" key={def.key}>
                  <h3>{def.label}</h3>
                  <p>{value}</p>
                </section>
              );
            })}
            {viewing.content.trim() && viewing.content.trim() !== viewing.summary.trim() ? (
              <section className="wc-profile-section">
                <h3>{kind === "character" ? "补充备注 / 原始资料" : "补充说明 / 原始资料"}</h3>
                <p>{viewing.content}</p>
              </section>
            ) : null}
            {!viewing.summary.trim() && !fdefs.some((d) => (viewing.meta[d.key] ?? "").trim()) && !viewing.content.trim() ? (
              <p className="wc-empty">这份档案还没有内容，点右上角「编辑」补充。</p>
            ) : null}
            {relatedOutline.length ? (
              <section className="wc-profile-section">
                <h3>关联章节大纲</h3>
                <ul className="wc-related-list">
                  {relatedOutline.map((n) => {
                    const ch = n.chapterId ? chapters.find((c) => c.id === n.chapterId) : null;
                    return (
                      <li key={n.id}>
                        <span>{n.title}</span>
                        <em>{ch ? `正文：${ch.title} · ${ch.wordCount} 字` : "尚未关联正文"}</em>
                      </li>
                    );
                  })}
                </ul>
              </section>
            ) : null}
            <div className="wc-profile-actions">
              {confirmDelete ? (
                <div className="wc-delete-confirm">
                  <span className="wc-delete-warn">
                    删除后会移入回收站保留 30 天，可在「设置 → 回收站」恢复。确定删除{kindLabel}「{viewing.title}」吗？
                  </span>
                  <div className="wc-delete-btns">
                    <button
                      type="button"
                      className="wc-btn"
                      disabled={deleting}
                      onClick={() => setConfirmDelete(false)}
                    >
                      取消
                    </button>
                    <button
                      type="button"
                      className="wc-btn confirm-danger"
                      disabled={deleting}
                      onClick={() => void deleteAsset(viewing)}
                    >
                      {deleting ? "删除中…" : "确认删除"}
                    </button>
                  </div>
                </div>
              ) : (
                <>
                  <button type="button" className="wc-btn" onClick={openEdit}>
                    编辑档案
                  </button>
                  <button type="button" className="wc-btn danger" onClick={() => setConfirmDelete(true)}>
                    删除
                  </button>
                </>
              )}
            </div>
          </article>
        </div>
        {editorNode}
      </>
    );
  }

  return (
    <>
      <div className="wc-assets">
        <div className="wc-assets-toolbar">
          <button type="button" className="primary" onClick={openNew}>
            ＋ 新建{kindLabel}
          </button>
          <span className="wc-count">共 {list.length} 条</span>
        </div>
        <div className="wc-insp-filters">
          {["全部", ...filterCats].map((cat) => {
            const count = cat === "全部" ? list.length : list.filter((a) => assetCategory(a) === cat).length;
            if (cat !== "全部" && count === 0) return null;
            return (
              <button
                key={cat}
                type="button"
                className={`wc-filter-chip${categoryFilter === cat ? " on" : ""}`}
                onClick={() => setCategoryFilter(cat)}
              >
                {cat} {count}
              </button>
            );
          })}
        </div>
        <input
          className="wc-search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={`搜索${kindLabel}名称、别名或内容`}
          aria-label={`搜索${kindLabel}`}
        />
        {list.length === 0 ? (
          <div className="wc-empty">
            {kind === "character"
              ? "还没有人物档案。先建主角和重要配角，写章节大纲时就能直接关联出场人物。"
              : "还没有世界观设定。地理、势力、规则、物品等都可以按分类记下来，写章节大纲时可直接关联。"}
          </div>
        ) : filtered.length === 0 ? (
          <div className="wc-empty">没有符合条件的{kindLabel}。</div>
        ) : (
          <div className="wc-profile-list">
            {filtered.map((asset) => {
              const badge = sourceLabel(asset.source);
              const summary = asset.summary.trim() || deriveSummaryFromContent(asset.content);
              return (
                <button
                  key={asset.id}
                  type="button"
                  className={`wc-profile-card${freshId === asset.id ? " fresh" : ""}`}
                  onClick={() => setViewingId(asset.id)}
                >
                  <div className="wc-profile-card-head">
                    <span className="wc-profile-name">{asset.title}</span>
                    <span className="wc-cat-badge">{assetCategory(asset)}</span>
                    {badge ? <span className="wc-ai-badge">{badge}</span> : null}
                  </div>
                  {asset.aliases.length ? <p className="wc-profile-alias">别名：{asset.aliases.join(" / ")}</p> : null}
                  <p className="wc-profile-card-summary">{summary || "（暂无简介，点开补充）"}</p>
                </button>
              );
            })}
          </div>
        )}
      </div>
      {editorNode}
    </>
  );
}
