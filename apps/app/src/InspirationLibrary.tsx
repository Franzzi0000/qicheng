import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useAndroidBack } from "./backNav";
import ConfirmDialog from "./ConfirmDialog";
import InspirationEditorPage from "./InspirationEditorPage";
import { SidebarIcon } from "./SidebarIcon";
import { animateIn, animateListIn, MOTION } from "./motion";
import {
  deleteInspiration,
  listGlobalInspirations,
  listWorkAssets,
  listWorkInspirations,
  listWorks,
  moveInspiration,
  saveInspiration,
  saveWorkAsset,
  type InspirationRecord,
  type InspirationStatus,
  type OutlineNode,
  type Work,
} from "./db";

type InspirationLibraryProps = {
  mode: "work" | "global";
  workId?: string;
  workTitle?: string;
  works?: Work[];
  chapters?: { id: string; title: string }[];
  outlineNodes?: OutlineNode[];
  scopeSwitch?: { label: string; onClick: () => void };
  /** 宽屏页面头部已有说明时，隐藏正文里重复的一句提示。 */
  hideHint?: boolean;
  onChanged?: () => void;
  onCreateWorkFromInspiration?: (item: InspirationRecord) => void;
  onAppendToChapter?: (text: string) => Promise<boolean>;
  onToast: (msg: string) => void;
};

type Draft = { title: string; content: string; tags: string };

const EMPTY_DRAFT: Draft = { title: "", content: "", tags: "" };

const STATUS_LABEL: Record<InspirationStatus, string> = {
  inbox: "未整理",
  used: "已使用",
  archived: "已归档",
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

function excerpt(text: string, max = 90): string {
  const clean = text.replace(/\s+/g, " ").trim();
  return clean.length > max ? `${clean.slice(0, max)}…` : clean;
}

export default function InspirationLibrary({
  mode,
  workId,
  workTitle,
  works,
  outlineNodes,
  scopeSwitch,
  hideHint = false,
  onChanged,
  onCreateWorkFromInspiration,
  onAppendToChapter,
  onToast,
}: InspirationLibraryProps) {
  const [items, setItems] = useState<InspirationRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [workOptions, setWorkOptions] = useState<Work[]>(works ?? []);
  const [query, setQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<"all" | InspirationStatus>("all");
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [newDraft, setNewDraft] = useState<Draft>(EMPTY_DRAFT);
  const [discardAddOpen, setDiscardAddOpen] = useState(false);
  const [editingItem, setEditingItem] = useState<InspirationRecord | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [targetByItem, setTargetByItem] = useState<Record<string, string>>({});
  const [appendTarget, setAppendTarget] = useState<InspirationRecord | null>(null);
  const [freshId, setFreshId] = useState<string | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);

  const addDirty =
    newDraft.title.trim() !== "" || newDraft.content.trim() !== "" || newDraft.tags.trim() !== "";

  function closeAdd() {
    setAdding(false);
    setNewDraft(EMPTY_DRAFT);
    setDiscardAddOpen(false);
  }

  function requestCancelAdd() {
    if (addDirty) {
      setDiscardAddOpen(true);
      return;
    }
    closeAdd();
  }

  useAndroidBack(() => {
    if (appendTarget) {
      setAppendTarget(null);
      return true;
    }
    if (deletingId) {
      setDeletingId(null);
      return true;
    }
    if (adding) {
      requestCancelAdd();
      return true;
    }
    if (expandedId) {
      setExpandedId(null);
      return true;
    }
    return false;
  });

  async function reload() {
    try {
      const list =
        mode === "global"
          ? await listGlobalInspirations()
          : await listWorkInspirations(workId ?? "");
      setItems(list);
    } catch (err) {
      console.error("load inspirations failed", err);
      onToast("读取灵感失败");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    setLoading(true);
    setFreshId(null);
    setExpandedId(null);
    setAdding(false);
    setEditingItem(null);
    setDeletingId(null);
    void reload();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, workId]);

  // 首次进入或切换作品 / 全局灵感时，让当前可见的前几张卡片错峰入场。
  useLayoutEffect(() => {
    if (loading) return;
    const cards = listRef.current?.querySelectorAll<HTMLElement>(".wc-insp-card");
    const handle = animateListIn(cards);
    return () => handle.cancel();
  }, [loading, mode, workId]);

  // 新建的灵感单独给一次轻微放大 + 高亮反馈。
  useLayoutEffect(() => {
    if (!freshId) return;
    const el = listRef.current?.querySelector<HTMLElement>('.wc-insp-card[data-fresh="true"]');
    if (!el) return;
    const handle = animateIn(el, { y: 4, scale: 0.98, duration: MOTION.base });
    const timer = window.setTimeout(() => {
      setFreshId((cur) => (cur === freshId ? null : cur));
    }, 420);
    return () => {
      window.clearTimeout(timer);
      handle.cancel();
    };
  }, [freshId]);

  useEffect(() => {
    if (mode === "global" && !works) {
      listWorks().then(setWorkOptions).catch(() => {});
    } else if (works) {
      setWorkOptions(works);
    }
  }, [mode, works]);

  function replaceItem(saved: InspirationRecord) {
    setItems((prev) => {
      const exists = prev.some((it) => it.id === saved.id);
      const next = exists ? prev.map((it) => (it.id === saved.id ? saved : it)) : [saved, ...prev];
      return [...next].sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.updatedAt - a.updatedAt);
    });
    onChanged?.();
  }

  async function createNew() {
    const content = newDraft.content.trim();
    if (!content) {
      onToast("先写下灵感内容");
      return;
    }
    setBusyId("new");
    try {
      const saved = await saveInspiration({
        workId: mode === "global" ? null : workId ?? null,
        title: newDraft.title.trim(),
        content,
        tags: parseTags(newDraft.tags),
        status: "inbox",
      });
      replaceItem(saved);
      setFreshId(saved.id);
      setNewDraft(EMPTY_DRAFT);
      setAdding(false);
      setExpandedId(saved.id);
      onToast(mode === "global" ? "已记入全局灵感" : "已记入本书灵感");
    } catch (err) {
      onToast(err instanceof Error ? err.message : "保存灵感失败");
    } finally {
      setBusyId(null);
    }
  }

  function handleEditorSaved(saved: InspirationRecord) {
    replaceItem(saved);
    setExpandedId(saved.id);
    setFreshId(saved.id);
    setEditingItem(null);
  }

  async function patchItem(item: InspirationRecord, patch: Partial<InspirationRecord>, msg?: string) {
    setBusyId(item.id);
    try {
      const saved = await saveInspiration({ ...item, ...patch });
      replaceItem(saved);
      if (msg) onToast(msg);
    } catch (err) {
      onToast(err instanceof Error ? err.message : "更新灵感失败");
    } finally {
      setBusyId(null);
    }
  }

  async function performDelete(item: InspirationRecord): Promise<boolean> {
    setBusyId(item.id);
    try {
      await deleteInspiration(item.id);
      setItems((prev) => prev.filter((it) => it.id !== item.id));
      setDeletingId(null);
      setExpandedId((cur) => (cur === item.id ? null : cur));
      setFreshId((cur) => (cur === item.id ? null : cur));
      onChanged?.();
      onToast("灵感已移入回收站，可在 设置 → 回收站 恢复");
      return true;
    } catch (err) {
      onToast(err instanceof Error ? err.message : "删除灵感失败");
      return false;
    } finally {
      setBusyId(null);
    }
  }

  async function handleDelete(item: InspirationRecord) {
    await performDelete(item);
  }

  async function handleLinkOutline(item: InspirationRecord, outlineId: string) {
    const node = (outlineNodes ?? []).find((n) => n.id === outlineId) ?? null;
    await patchItem(
      item,
      { linkedOutlineId: outlineId || null, linkedChapterId: node?.chapterId ?? null },
      outlineId ? `已关联大纲「${node?.title ?? ""}」` : "已取消大纲关联",
    );
  }

  async function moveToWork(item: InspirationRecord) {
    const targetId = targetByItem[item.id] ?? workOptions[0]?.id ?? "";
    if (!targetId) {
      onToast("还没有可放入的作品");
      return;
    }
    setBusyId(item.id);
    try {
      await moveInspiration(item.id, targetId, "");
      setItems((prev) => prev.filter((it) => it.id !== item.id));
      onChanged?.();
      const target = workOptions.find((w) => w.id === targetId);
      onToast(`已移入《${target?.title ?? "作品"}》的灵感`);
    } catch (err) {
      onToast("移入作品失败");
    } finally {
      setBusyId(null);
    }
  }

  async function copyToWork(item: InspirationRecord) {
    const targetId = targetByItem[item.id] ?? workOptions[0]?.id ?? "";
    if (!targetId) {
      onToast("还没有可放入的作品");
      return;
    }
    setBusyId(item.id);
    try {
      await saveInspiration({
        workId: targetId,
        title: item.title,
        content: item.content,
        tags: item.tags,
        status: "inbox",
        originLabel: "来自全局灵感",
      });
      onChanged?.();
      const target = workOptions.find((w) => w.id === targetId);
      onToast(`已复制一份到《${target?.title ?? "作品"}》`);
    } catch (err) {
      onToast("复制到作品失败");
    } finally {
      setBusyId(null);
    }
  }

  async function convertToAsset(item: InspirationRecord, kind: "character" | "lore") {
    let targetId = workId ?? "";
    if (mode === "global" || !targetId) {
      targetId = targetByItem[item.id] ?? workOptions[0]?.id ?? "";
    }
    if (!targetId) {
      onToast("请先选择要放入的作品");
      return;
    }
    setBusyId(item.id);
    try {
      const existing = await listWorkAssets(targetId);
      const baseTitle =
        item.title.trim() || excerpt(item.content, 12).replace(/[，。！？,.!?\s]+$/g, "") || (kind === "character" ? "未命名人物" : "未命名设定");
      let title = baseTitle;
      let seq = 2;
      while (existing.some((a) => a.title.trim().toLowerCase() === title.toLowerCase())) {
        title = `${baseTitle}（${seq}）`;
        seq += 1;
      }
      await saveWorkAsset({
        workId: targetId,
        kind,
        title,
        aliases: [],
        content: item.content,
        summary: excerpt(item.content, 80),
        category: "其他",
        meta: {},
        source: "inspiration",
      });
      if (item.status !== "used") {
        await saveInspiration({ ...item, status: "used" });
      }
      if (mode === "work") replaceItem({ ...item, status: "used" });
      else setItems((prev) => prev.map((it) => (it.id === item.id ? { ...it, status: "used" } : it)));
      onChanged?.();
      onToast(`已转为${kind === "character" ? "人物" : "设定"}：${title}`);
    } catch (err) {
      onToast("转为设定失败，请重试");
    } finally {
      setBusyId(null);
    }
  }

  async function confirmAppend() {
    if (!appendTarget || !onAppendToChapter) return;
    const item = appendTarget;
    setAppendTarget(null);
    setBusyId(item.id);
    try {
      const ok = await onAppendToChapter(item.content.trim());
      if (ok && item.status !== "used") {
        const saved = await saveInspiration({ ...item, status: "used" });
        replaceItem(saved);
      }
      if (ok) onToast("已追加到当前章末尾");
    } finally {
      setBusyId(null);
    }
  }

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return items.filter((item) => {
      if (statusFilter !== "all" && item.status !== statusFilter) return false;
      if (!q) return true;
      return `${item.title} ${item.content} ${item.tags.join(" ")} ${item.originLabel}`
        .toLowerCase()
        .includes(q);
    });
  }, [items, query, statusFilter]);

  const counts = useMemo(
    () => ({
      all: items.length,
      inbox: items.filter((i) => i.status === "inbox").length,
      used: items.filter((i) => i.status === "used").length,
      archived: items.filter((i) => i.status === "archived").length,
    }),
    [items],
  );

  return (
    <div className="wc-inspiration">
      <div className="wc-insp-toolbar">
        <button
          type="button"
          className="primary wc-insp-add"
          onClick={() => {
            if (adding) {
              requestCancelAdd();
              return;
            }
            setNewDraft(EMPTY_DRAFT);
            setAdding(true);
          }}
        >
          {adding ? "收起" : "＋ 记灵感"}
        </button>
        {scopeSwitch ? (
          <button type="button" className="ghost wc-insp-scope" onClick={scopeSwitch.onClick}>
            {scopeSwitch.label}
          </button>
        ) : null}
      </div>

      {!hideHint ? (
        mode === "work" ? (
          <p className="wc-hint">属于《{workTitle || "当前作品"}》的灵感；拿不准放哪章也可以先放着。</p>
        ) : (
          <p className="wc-hint">不关联任何一本书的念头都可以先放这里，之后可移入作品或以此新建作品。</p>
        )
      ) : null}

      {adding ? (
        <div className="wc-insp-editor">
          <input
            value={newDraft.title}
            onChange={(e) => setNewDraft((d) => ({ ...d, title: e.target.value }))}
            placeholder="标题（可留空）"
            aria-label="灵感标题"
          />
          <textarea
            autoFocus
            rows={5}
            value={newDraft.content}
            onChange={(e) => setNewDraft((d) => ({ ...d, content: e.target.value }))}
            placeholder="想到什么就先写下来……可以不决定放在哪一章。"
            aria-label="灵感内容"
          />
          <input
            value={newDraft.tags}
            onChange={(e) => setNewDraft((d) => ({ ...d, tags: e.target.value }))}
            placeholder="标签，用逗号或空格分开（可选）"
            aria-label="灵感标签"
          />
          <div className="sheet-actions">
            <button
              type="button"
              className="ghost"
              disabled={busyId === "new"}
              onClick={requestCancelAdd}
            >
              取消
            </button>
            <button
              type="button"
              className="primary"
              disabled={busyId === "new" || !newDraft.content.trim()}
              onClick={() => void createNew()}
            >
              {busyId === "new" ? "保存中…" : "保存灵感"}
            </button>
          </div>
        </div>
      ) : null}

      <div className="wc-insp-filters">
        {(["all", "inbox", "used", "archived"] as const).map((key) => (
          <button
            key={key}
            type="button"
            className={`wc-filter-chip${statusFilter === key ? " on" : ""}`}
            onClick={() => setStatusFilter(key)}
          >
            {key === "all" ? "全部" : STATUS_LABEL[key]} {counts[key]}
          </button>
        ))}
      </div>
      <input
        className="wc-search"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        placeholder="搜索灵感标题、内容或标签"
        aria-label="搜索灵感"
      />

      {loading ? (
        <p className="tool-empty">正在读取灵感…</p>
      ) : items.length === 0 ? (
        <div className="wc-empty wc-insp-empty">
          <span className="wc-insp-empty-icon" aria-hidden="true">
            <SidebarIcon name={mode === "global" ? "sparkles" : "idea"} />
          </span>
          <strong>{mode === "global" ? "灵感库还是空的" : "这本书还没有灵感"}</strong>
          <p>
            {mode === "global"
              ? "忽然想到的角色、桥段或一句话，都可以先记在这里，之后再慢慢整理进作品。"
              : "写正文时想到什么，可以随时记下来；之后可整理为人物、设定，或追加到章节里。"}
          </p>
          {mode === "global" ? (
            <button
              type="button"
              className="primary wc-insp-empty-cta"
              onClick={() => {
                setNewDraft(EMPTY_DRAFT);
                setAdding(true);
              }}
            >
              ＋ 记下第一条灵感
            </button>
          ) : null}
        </div>
      ) : shown.length === 0 ? (
        <div className="wc-empty wc-insp-empty compact">
          <strong>没有找到匹配的灵感</strong>
          <p>试试更换关键词，或切回「全部」状态。</p>
          <button
            type="button"
            className="wc-btn"
            onClick={() => {
              setQuery("");
              setStatusFilter("all");
            }}
          >
            清空筛选
          </button>
        </div>
      ) : (
        <div className="wc-insp-list" ref={listRef}>
          {shown.map((item) => {
            const expanded = expandedId === item.id;
            const busy = busyId === item.id;
            const targetId = targetByItem[item.id] ?? workOptions[0]?.id ?? "";
            const chapterNodes = (outlineNodes ?? []).filter((n) => n.type === "chapter" || n.type === "note");
            return (
              <article
                key={item.id}
                className={`wc-insp-card${expanded ? " expanded" : ""}`}
                data-fresh={freshId === item.id ? "true" : undefined}
              >
                    <button
                      type="button"
                      className="wc-insp-card-main"
                      onClick={() => setExpandedId(expanded ? null : item.id)}
                    >
                      <div className="wc-insp-card-head">
                        <span className="wc-insp-title">
                          {item.pinned ? <span className="wc-pin">置顶</span> : null}
                          {item.title.trim() || "随手记"}
                        </span>
                        <span className={`wc-status ${item.status}`}>{STATUS_LABEL[item.status]}</span>
                      </div>
                      <p className="wc-insp-body">{item.content}</p>
                      <div className="wc-insp-meta">
                        {mode === "global" && item.originLabel ? <span>{item.originLabel}</span> : null}
                        {item.tags.map((t) => (
                          <span key={t} className="wc-tag">#{t}</span>
                        ))}
                        {item.linkedOutlineId ? (
                          <span className="wc-linked">
                            已关联：{outlineNodes?.find((n) => n.id === item.linkedOutlineId)?.title ?? "大纲"}
                          </span>
                        ) : null}
                        <span>{expanded ? "收起" : "展开操作"}</span>
                      </div>
                    </button>
                    {expanded ? (
                      <div className="wc-insp-actions">
                        <div className="wc-action-row">
                          <button type="button" className="wc-btn" disabled={busy} onClick={() => setEditingItem(item)}>
                            编辑
                          </button>
                          <button
                            type="button"
                            className="wc-btn"
                            disabled={busy}
                            onClick={() => void patchItem(item, { pinned: !item.pinned }, item.pinned ? "已取消置顶" : "已置顶")}
                          >
                            {item.pinned ? "取消置顶" : "置顶"}
                          </button>
                          {item.status !== "used" ? (
                            <button
                              type="button"
                              className="wc-btn"
                              disabled={busy}
                              onClick={() => void patchItem(item, { status: "used" }, "已标记为已使用")}
                            >
                              标为已用
                            </button>
                          ) : (
                            <button
                              type="button"
                              className="wc-btn"
                              disabled={busy}
                              onClick={() => void patchItem(item, { status: "inbox" }, "已退回未整理")}
                            >
                              退回未整理
                            </button>
                          )}
                          {item.status !== "archived" ? (
                            <button
                              type="button"
                              className="wc-btn"
                              disabled={busy}
                              onClick={() => void patchItem(item, { status: "archived" }, "已归档")}
                            >
                              归档
                            </button>
                          ) : null}
                          {deletingId === item.id ? (
                            <>
                              <button
                                type="button"
                                className="wc-btn danger"
                                disabled={busy}
                                onClick={() => void handleDelete(item)}
                              >
                                确认删除
                              </button>
                              <button type="button" className="wc-btn" onClick={() => setDeletingId(null)}>
                                取消
                              </button>
                            </>
                          ) : (
                            <button type="button" className="wc-btn danger" onClick={() => setDeletingId(item.id)}>
                              删除
                            </button>
                          )}
                        </div>

                        {(mode === "work" || mode === "global") && (
                          <div className="wc-action-group">
                            <div className="wc-action-label">
                              {mode === "global" ? "选择目标作品" : "整理为作品内容"}
                            </div>
                            {mode === "global" ? (
                              workOptions.length ? (
                                <select
                                  className="wc-select"
                                  value={targetId}
                                  onChange={(e) =>
                                    setTargetByItem((prev) => ({ ...prev, [item.id]: e.target.value }))
                                  }
                                  aria-label="选择目标作品"
                                >
                                  {workOptions.map((w) => (
                                    <option key={w.id} value={w.id}>
                                      {w.title}
                                    </option>
                                  ))}
                                </select>
                              ) : (
                                <p className="wc-hint">还没有作品，可以先「以此新建作品」。</p>
                              )
                            ) : null}
                            <div className="wc-action-row">
                              {mode === "global" ? (
                                <>
                                  <button
                                    type="button"
                                    className="wc-btn primary-soft"
                                    disabled={busy || !workOptions.length}
                                    onClick={() => void moveToWork(item)}
                                  >
                                    移入作品
                                  </button>
                                  <button
                                    type="button"
                                    className="wc-btn"
                                    disabled={busy || !workOptions.length}
                                    onClick={() => void copyToWork(item)}
                                  >
                                    复制到作品
                                  </button>
                                </>
                              ) : chapterNodes.length ? (
                                <label className="wc-inline-field">
                                  <span>关联章节大纲</span>
                                  <select
                                    className="wc-select"
                                    value={item.linkedOutlineId ?? ""}
                                    disabled={busy}
                                    onChange={(e) => void handleLinkOutline(item, e.target.value)}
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
                                <span className="wc-hint">还没有章节大纲，可先到「大纲」里新建。</span>
                              )}
                            </div>
                            <div className="wc-action-row">
                              <button
                                type="button"
                                className="wc-btn"
                                disabled={busy || (mode === "global" && !workOptions.length)}
                                onClick={() => void convertToAsset(item, "character")}
                              >
                                转为人物
                              </button>
                              <button
                                type="button"
                                className="wc-btn"
                                disabled={busy || (mode === "global" && !workOptions.length)}
                                onClick={() => void convertToAsset(item, "lore")}
                              >
                                转为设定
                              </button>
                              {mode === "global" && onCreateWorkFromInspiration ? (
                                <button
                                  type="button"
                                  className="wc-btn primary-soft"
                                  disabled={busy}
                                  onClick={() => onCreateWorkFromInspiration(item)}
                                >
                                  以此新建作品
                                </button>
                              ) : null}
                              {mode === "work" && onAppendToChapter ? (
                                <button
                                  type="button"
                                  className="wc-btn primary-soft"
                                  disabled={busy}
                                  onClick={() => setAppendTarget(item)}
                                >
                                  追加到当前章
                                </button>
                              ) : null}
                            </div>
                          </div>
                        )}
                      </div>
                    ) : null}
              </article>
            );
          })}
        </div>
      )}

      {discardAddOpen ? (
        <ConfirmDialog
          title="放弃这条灵感？"
          message="已经写下的灵感内容还没有保存，关闭后会丢失。"
          confirmText="放弃"
          cancelText="继续编辑"
          busy={false}
          onCancel={() => setDiscardAddOpen(false)}
          onConfirm={closeAdd}
        />
      ) : null}

      {appendTarget ? (
        <ConfirmDialog
          title="追加到当前章"
          message={`把这条灵感追加到当前章正文末尾？内容：\n\n${excerpt(appendTarget.content, 160)}`}
          confirmText="追加"
          busy={false}
          busyText="追加中…"
          onConfirm={() => void confirmAppend()}
          onCancel={() => setAppendTarget(null)}
        />
      ) : null}

      {editingItem ? (
        <InspirationEditorPage
          item={editingItem}
          mode={mode}
          workId={workId}
          workTitle={workTitle}
          outlineNodes={outlineNodes}
          onSaved={handleEditorSaved}
          onDelete={performDelete}
          onClose={() => setEditingItem(null)}
          onToast={onToast}
        />
      ) : null}
    </div>
  );
}