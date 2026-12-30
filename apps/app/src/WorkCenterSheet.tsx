import { useEffect, useLayoutEffect, useRef, useState } from "react";
import AssetProfilePanel from "./AssetProfilePanel";
import ConfirmDialog from "./ConfirmDialog";
import ForeshadowingPanel from "./ForeshadowingPanel";
import InspirationLibrary from "./InspirationLibrary";
import OutlinePanel from "./OutlinePanel";
import ResourceEditorPage from "./ResourceEditorPage";
import { useAndroidBack } from "./backNav";
import { useSwipeDismiss } from "./useSwipeDismiss";
import { animateIn, MOTION } from "./motion";
import {
  deleteWorkAsset,
  type Chapter,
  type Foreshadowing,
  type OutlineNode,
  type SaveForeshadowingInput,
  type Volume,
  type WorkAsset,
} from "./db";

export type WorkCenterTab =
  | "outline"
  | "foreshadowing"
  | "character"
  | "lore"
  | "inspiration"
  | "resources";

type WorkCenterSheetProps = {
  presentation?: "sheet" | "page";
  workId: string;
  workTitle: string;
  workIntro: string;
  assets: WorkAsset[];
  onAssetsChange: (updater: (prev: WorkAsset[]) => WorkAsset[]) => void;
  outlineNodes: OutlineNode[];
  onOutlineNodesChange: (updater: (prev: OutlineNode[]) => OutlineNode[]) => void;
  volumes: Volume[];
  chapters: Chapter[];
  activeChapterId: string | null;
  foreshadowings?: Foreshadowing[];
  onSaveForeshadowing: (input: SaveForeshadowingInput) => Promise<Foreshadowing>;
  onDeleteForeshadowing: (id: string) => Promise<void>;
  inspirationCount: number;
  onInspirationsChanged: () => void;
  onOpenChapter: (chapterId: string) => void;
  onCreateChapterFromOutline: (node: OutlineNode) => Promise<string | null>;
  onOpenForeshadowing?: (chapterId: string) => void;
  onAppendToChapter: (text: string) => Promise<boolean>;
  onClose: () => void;
  onToast: (msg: string) => void;
  initialTab?: WorkCenterTab;
  initialInspoGlobal?: boolean;
  initialForeshadowChapterId?: string | null;
  initialForeshadowFocusId?: string | null;
};

const TABS: { id: WorkCenterTab; label: string }[] = [
  { id: "outline", label: "大纲" },
  { id: "foreshadowing", label: "伏笔" },
  { id: "character", label: "人物" },
  { id: "lore", label: "世界观" },
  { id: "inspiration", label: "灵感" },
  { id: "resources", label: "资料" },
];

export default function WorkCenterSheet({
  presentation = "sheet",
  workId,
  workTitle,
  workIntro,
  assets,
  onAssetsChange,
  outlineNodes,
  onOutlineNodesChange,
  volumes,
  chapters,
  activeChapterId,
  foreshadowings = [],
  onSaveForeshadowing,
  onDeleteForeshadowing,
  inspirationCount,
  onInspirationsChanged,
  onOpenChapter,
  onCreateChapterFromOutline,
  onOpenForeshadowing,
  onAppendToChapter,
  onClose,
  onToast,
  initialTab,
  initialInspoGlobal,
  initialForeshadowChapterId,
  initialForeshadowFocusId,
}: WorkCenterSheetProps) {
  const [tab, setTab] = useState<WorkCenterTab>(initialTab ?? "outline");
  const [inspoGlobal, setInspoGlobal] = useState(initialInspoGlobal ?? false);
  const [resourceEditor, setResourceEditor] = useState<{ asset: WorkAsset | null } | null>(null);
  const [deletingResource, setDeletingResource] = useState<WorkAsset | null>(null);
  const [resourceBusy, setResourceBusy] = useState(false);
  const [freshResourceId, setFreshResourceId] = useState<string | null>(null);
  const sheetRef = useRef<HTMLDivElement | null>(null);
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const isPage = presentation === "page";

  const { dragY, dragging } = useSwipeDismiss(sheetRef, !isPage, onClose, ".wc-body");

  useLayoutEffect(() => {
    const panel = bodyRef.current?.querySelector<HTMLElement>(".wc-panel");
    const handle = animateIn(panel, { y: 6, duration: MOTION.panel });
    return () => handle.cancel();
  }, [tab]);

  useEffect(() => {
    if (!freshResourceId) return;
    const timer = window.setTimeout(() => {
      setFreshResourceId((cur) => (cur === freshResourceId ? null : cur));
    }, 1400);
    return () => window.clearTimeout(timer);
  }, [freshResourceId]);

  useAndroidBack(() => {
    onClose();
    return true;
  });

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || resourceEditor) return;
      if (e.isComposing || e.keyCode === 229) return;
      // 全屏二级页（大纲、伏笔、人物、灵感等编辑页）打开时由二级页自己处理 Esc
      if (document.querySelector(".editor-page-layer")) return;
      e.preventDefault();
      onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose, resourceEditor]);

  const resourceAssets = assets.filter((a) => a.kind === "style");

  function handleResourceSaved(saved: WorkAsset) {
    onAssetsChange((prev) =>
      prev.some((a) => a.id === saved.id) ? prev.map((a) => (a.id === saved.id ? saved : a)) : [...prev, saved],
    );
    setFreshResourceId(saved.id);
  }

  async function handleResourceDelete(asset: WorkAsset): Promise<boolean> {
    try {
      await deleteWorkAsset(asset.id);
      onAssetsChange((prev) => prev.filter((a) => a.id !== asset.id));
      if (freshResourceId === asset.id) setFreshResourceId(null);
      onToast(`已删除资料「${asset.title}」，可在 设置 → 回收站 恢复`);
      return true;
    } catch (err) {
      console.error("delete resource failed", err);
      onToast("删除资料失败");
      return false;
    }
  }

  const pendingForeshadowCount = foreshadowings.filter((f) => f.status === "planted").length;

  const tabsNode = (
    <div className="wc-tabs" role="tablist" aria-label="作品中心分类">
      {TABS.map((t) => (
        <button
          key={t.id}
          type="button"
          role="tab"
          aria-selected={tab === t.id}
          className={`wc-tab${tab === t.id ? " on" : ""}`}
          onClick={() => {
            setTab(t.id);
            if (t.id !== "inspiration") setInspoGlobal(false);
          }}
        >
          {t.label}
          {t.id === "outline" && outlineNodes.length ? <em>{outlineNodes.length}</em> : null}
          {t.id === "foreshadowing" && pendingForeshadowCount ? (
            <em>{pendingForeshadowCount}</em>
          ) : null}
          {t.id === "character" ? (
            <em>{assets.filter((a) => a.kind === "character").length}</em>
          ) : null}
          {t.id === "lore" ? <em>{assets.filter((a) => a.kind === "lore").length}</em> : null}
          {t.id === "inspiration" && inspirationCount ? <em>{inspirationCount}</em> : null}
        </button>
      ))}
    </div>
  );

  const panelNode = (
    <div className="wc-panel" key={tab}>
      {tab === "outline" ? (
        <OutlinePanel
          workId={workId}
          workTitle={workTitle}
          workIntro={workIntro}
          nodes={outlineNodes}
          assets={assets}
          volumes={volumes}
          chapters={chapters}
          foreshadowings={foreshadowings}
          onChange={onOutlineNodesChange}
          onOpenChapter={onOpenChapter}
          onCreateChapterFromOutline={onCreateChapterFromOutline}
          onOpenForeshadowing={onOpenForeshadowing}
          onToast={onToast}
        />
      ) : null}

      {tab === "foreshadowing" ? (
        <ForeshadowingPanel
          workId={workId}
          workTitle={workTitle}
          volumes={volumes}
          chapters={chapters}
          activeChapterId={activeChapterId}
          initialChapterId={initialForeshadowChapterId}
          initialFocusId={initialForeshadowFocusId}
          items={foreshadowings}
          onSave={onSaveForeshadowing}
          onDelete={onDeleteForeshadowing}
          onToast={onToast}
        />
      ) : null}

      {tab === "character" ? (
        <AssetProfilePanel
          kind="character"
          workId={workId}
          workTitle={workTitle}
          assets={assets}
          outlineNodes={outlineNodes}
          chapters={chapters}
          onChange={onAssetsChange}
          onOutlineNodesChange={onOutlineNodesChange}
          onToast={onToast}
        />
      ) : null}

      {tab === "lore" ? (
        <AssetProfilePanel
          kind="lore"
          workId={workId}
          workTitle={workTitle}
          assets={assets}
          outlineNodes={outlineNodes}
          chapters={chapters}
          onChange={onAssetsChange}
          onOutlineNodesChange={onOutlineNodesChange}
          onToast={onToast}
        />
      ) : null}

      {tab === "inspiration" ? (
        <InspirationLibrary
          key={inspoGlobal ? "global" : "work"}
          mode={inspoGlobal ? "global" : "work"}
          workId={workId}
          workTitle={workTitle}
          outlineNodes={inspoGlobal ? [] : outlineNodes}
          scopeSwitch={{
            label: inspoGlobal ? "返回本书灵感" : "全局灵感",
            onClick: () => setInspoGlobal((v) => !v),
          }}
          onChanged={onInspirationsChanged}
          onAppendToChapter={inspoGlobal ? undefined : onAppendToChapter}
          onToast={onToast}
        />
      ) : null}

      {tab === "resources" ? (
        <div className="wc-assets">
          <div className="wc-assets-toolbar">
            <button
              type="button"
              className="primary"
              onClick={() => setResourceEditor({ asset: null })}
            >
              ＋ 新建资料
            </button>
            <span className="wc-count">文风与杂项 {resourceAssets.length} 条</span>
          </div>
          <p className="wc-hint">人物、世界观和大纲已分别收进上方对应入口；这里放文风范例和其他不好归类的资料，同样会作为 AI 参考。</p>
          {resourceAssets.length ? (
            <div className="wc-profile-list">
              {resourceAssets.map((asset) => (
                <div
                  key={asset.id}
                  className={`wc-profile-card static${freshResourceId === asset.id ? " fresh" : ""}`}
                >
                  <div className="wc-profile-card-head">
                    <span className="wc-profile-name">{asset.title}</span>
                  </div>
                  {asset.aliases.length ? (
                    <p className="wc-profile-alias">别名：{asset.aliases.join(" / ")}</p>
                  ) : null}
                  <p className="wc-profile-card-summary">{asset.content.trim() || "（暂无内容）"}</p>
                  <div className="wc-action-row">
                    <button
                      type="button"
                      className="wc-btn"
                      onClick={() => setResourceEditor({ asset })}
                    >
                      编辑
                    </button>
                    <button
                      type="button"
                      className="wc-btn danger"
                      onClick={() => setDeletingResource(asset)}
                    >
                      删除
                    </button>
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div className="wc-empty">还没有文风或杂项资料。</div>
          )}
        </div>
      ) : null}
    </div>
  );

  const overlays = (
    <>
      {resourceEditor ? (
        <ResourceEditorPage
          workId={workId}
          workTitle={workTitle}
          asset={resourceEditor.asset}
          onSaved={(saved) => handleResourceSaved(saved)}
          onDelete={resourceEditor.asset ? handleResourceDelete : undefined}
          onClose={() => setResourceEditor(null)}
          onToast={onToast}
        />
      ) : null}

      {deletingResource ? (
        <ConfirmDialog
          title="删除资料"
          message={`确定删除「${deletingResource.title}」吗？删除后会移入回收站，可在 设置 → 回收站 恢复。`}
          confirmText="确认删除"
          busy={resourceBusy}
          portal
          onCancel={() => {
            if (!resourceBusy) setDeletingResource(null);
          }}
          onConfirm={() => {
            if (resourceBusy) return;
            setResourceBusy(true);
            void handleResourceDelete(deletingResource).finally(() => {
              setResourceBusy(false);
              setDeletingResource(null);
            });
          }}
        />
      ) : null}
    </>
  );

  if (isPage) {
    return (
      <>
        <section className="ws-page wc-page" role="region" aria-label="作品中心">
          <header className="ws-page-head">
            <div className="ws-page-titles">
              <h1>作品中心</h1>
              <p>《{workTitle || "未命名作品"}》 · 大纲、伏笔、人物、世界观、灵感与资料</p>
            </div>
            <span className="ws-page-head-spacer" aria-hidden="true" />
          </header>
          {tabsNode}
          <div className="wc-body wc-page-body" ref={bodyRef}>
            {panelNode}
          </div>
        </section>
        {overlays}
      </>
    );
  }

  return (
    <div className="overlay wc-overlay" onClick={onClose}>
      <div
        ref={sheetRef}
        className={`sheet wc-sheet${dragging ? " dragging" : ""}`}
        style={{ transform: `translateY(${dragY}px)` }}
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-label="作品中心"
      >
        <div className="sheet-handle" />
        <div className="wc-head">
          <div>
            <h2>作品</h2>
            <p className="wc-work-sub">《{workTitle || "未命名作品"}》 · 大纲、伏笔与设定</p>
          </div>
          <button type="button" className="ghost" onClick={onClose}>
            完成
          </button>
        </div>
        {tabsNode}
        <div className="wc-body" ref={bodyRef}>
          {panelNode}
        </div>
      </div>
      {overlays}
    </div>
  );
}