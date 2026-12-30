import { useEffect, useRef, useState } from "react";
import EditToolsPanel, {
  type ReplaceRequest,
  type SearchJumpRequest,
} from "./EditToolsPanel";
import AiCreationPanel, {
  type CreationApplyPayload,
  type CreationAssetInput,
  type CreationOutlineInput,
  type CreationOutlineSaveResult,
} from "./AiCreationPanel";
import ChapterSnapshotsPanel from "./ChapterSnapshotsPanel";
import ExportPanel from "./ExportPanel";
import { SidebarIcon, type SidebarIconName } from "./SidebarIcon";
import { htmlToPlainText, type ChapterCatalogItem } from "./aiCreation";
import { useSwipeDismiss } from "./useSwipeDismiss";
import { useAndroidBack } from "./backNav";
import {
  loadLatestAiSession,
  loadLatestAiSessionForChapter,
  type AiSessionRecord,
  type ChapterSnapshot,
  type Foreshadowing,
  type InspirationRecord,
  type OutlineNode,
  type WorkAsset,
} from "./db";
import type { SearchableChapter } from "./editorTools";
import { creationModeLabel, hasMeaningfulSession, type CreationMode, type CreationSessionData } from "./aiCreation";

export type ToolView =
  | "home"
  | "format"
  | "search"
  | "replace"
  | "creation"
  | "snapshots"
  | "export";

type ToolsSheetProps = {
  open: boolean;
  presentation?: "sheet" | "page";
  initialView?: ToolView;
  initialCreationMode?: CreationMode;
  busy?: boolean;
  onWorkingChange?: (busy: boolean) => void;
  workId: string;
  workTitle: string;
  workIntro: string;
  genres: string[];
  assets: WorkAsset[];
  outlineNodes: OutlineNode[];
  inspirations: InspirationRecord[];
  foreshadowings: Foreshadowing[];
  chapterCount: number;
  activeChapterId: string | null;
  activeChapterTitle: string;
  getChapters: () => SearchableChapter[];
  getCreationChapters: () => SearchableChapter[];
  getChapterCatalog: () => ChapterCatalogItem[];
  getCurrentHtml: () => string;
  onClose: () => void;
  onViewChange?: (view: ToolView, mode?: CreationMode) => void;
  onToast: (msg: string) => void;
  onJump: (request: SearchJumpRequest) => void;
  onTypesetCurrent: () => void | Promise<void>;
  onRequestTypesetAll: () => void;
  onRequestReplace: (request: ReplaceRequest) => void;
  onApplyChapter: (payload: CreationApplyPayload) => Promise<boolean>;
  onSaveOutline: (input: CreationOutlineInput) => Promise<CreationOutlineSaveResult>;
  onAddAsset: (input: CreationAssetInput) => Promise<boolean>;
  onRestoreSnapshot: (snapshot: ChapterSnapshot) => Promise<boolean>;
};

type RecentInfo = {
  mode: CreationMode;
  title: string;
  updatedAt: number;
};

const CREATION_CARDS: {
  mode: CreationMode;
  badge: string;
  title: string;
  desc: string;
}[] = [
  { mode: "idea", badge: "想", title: "灵感成文", desc: "一句话灵感，扩写成章节方案和正文" },
  { mode: "guide", badge: "问", title: "跟着 AI 想", desc: "没思路时，AI 一次问一个问题带你构思" },
  { mode: "brief", badge: "纲", title: "按剧情写章", desc: "已有本章粗纲，直接扩写成完整正文" },
  { mode: "naming", badge: "名", title: "AI 起名", desc: "角色、地名、宗门、武器、功法" },
];

const EDIT_CARDS: {
  view: ToolView;
  icon: SidebarIconName;
  title: string;
  desc: string;
}[] = [
  { view: "format", icon: "format", title: "一键排版", desc: "首行缩进 2 字符，段后隔一行，清理空段" },
  { view: "search", icon: "search", title: "搜索", desc: "仅本章 / 全书查找，定位并高亮命中" },
  { view: "replace", icon: "replace", title: "替换", desc: "仅本章 / 全书一键替换，保留正文格式" },
  { view: "snapshots", icon: "history", title: "历史快照", desc: "查看并恢复 AI 改写、排版、替换前的旧版本" },
  { view: "export", icon: "export", title: "导出正文", desc: "导出整部作品或单个章节 TXT / Markdown" },
];

function parseRecent(rec: AiSessionRecord | null): RecentInfo | null {
  if (!rec) return null;
  try {
    const parsed = JSON.parse(rec.state) as Partial<CreationSessionData>;
    if (!parsed || parsed.version !== 1 || !parsed.mode) return null;
    const mode = parsed.mode as CreationMode;
    if (!["idea", "guide", "brief", "naming"].includes(mode)) return null;
    if (!hasMeaningfulSession(parsed as CreationSessionData)) return null;
    const title =
      (parsed.resultTitle || parsed.planTitle || parsed.naming?.items?.[0]?.name || parsed.input || "")
        .toString()
        .trim()
        .replace(/\s+/g, " ")
        .slice(0, 18) || "上次进度";
    return { mode, title, updatedAt: rec.updatedAt };
  } catch {
    return null;
  }
}

export default function ToolsSheet({
  open,
  presentation = "sheet",
  initialView = "home",
  initialCreationMode = "idea",
  busy = false,
  onWorkingChange,
  workId,
  workTitle,
  workIntro,
  genres,
  assets,
  outlineNodes,
  inspirations,
  foreshadowings,
  chapterCount,
  activeChapterId,
  activeChapterTitle,
  getChapters,
  getCreationChapters,
  getChapterCatalog,
  getCurrentHtml,
  onClose,
  onViewChange,
  onToast,
  onJump,
  onTypesetCurrent,
  onRequestTypesetAll,
  onRequestReplace,
  onApplyChapter,
  onSaveOutline,
  onAddAsset,
  onRestoreSnapshot,
}: ToolsSheetProps) {
  const [view, setView] = useState<ToolView>("home");
  const [creationMode, setCreationMode] = useState<CreationMode>("idea");
  const [aiBusy, setAiBusy] = useState(false);
  const [recent, setRecent] = useState<RecentInfo | null>(null);
  const sheetRef = useRef<HTMLDivElement | null>(null);
  const isPage = presentation === "page";
  const working = busy || aiBusy;

  const closeSafely = () => {
    if (!working) onClose();
  };
  const { dragY, dragging } = useSwipeDismiss(
    sheetRef,
    open && !isPage && !working,
    closeSafely,
    ".tool-sheet-body",
  );

  useEffect(() => {
    onWorkingChange?.(open && working);
  }, [open, working, onWorkingChange]);

  useEffect(() => {
    if (open) {
      setView(initialView);
      setCreationMode(initialCreationMode);
      setAiBusy(false);
    }
    // 打开时应用入口参数；宽屏页面下侧栏直接切换入口时也要同步切换
  }, [open, initialView, initialCreationMode]);

  useEffect(() => {
    let cancelled = false;
    if (!open || view !== "home") {
      setRecent(null);
      return;
    }
    const request = activeChapterId
      ? loadLatestAiSessionForChapter(workId, activeChapterId)
      : loadLatestAiSession(workId);
    request
      .then((rec) => {
        if (!cancelled) setRecent(parseRecent(rec));
      })
      .catch(() => {
        if (!cancelled) setRecent(null);
      });
    return () => {
      cancelled = true;
    };
  }, [open, view, workId, activeChapterId]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      // 中文输入法按 Esc 取消候选词时不应关闭面板
      if (e.isComposing || e.keyCode === 229) return;
      e.preventDefault();
      if (!working) closeSafely();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, working]);

  useAndroidBack(() => {
    if (!open) return false;
    if (working) return true;
    if (view === "home") {
      onClose();
    } else {
      setView("home");
      setAiBusy(false);
      onViewChange?.("home");
    }
    return true;
  });

  function openCreation(mode: CreationMode) {
    setCreationMode(mode);
    setView("creation");
    setAiBusy(false);
    onViewChange?.("creation", mode);
  }

  function goHome() {
    if (working) return;
    setView("home");
    setAiBusy(false);
    onViewChange?.("home");
  }

  function openEditTool(view: ToolView) {
    setView(view);
    onViewChange?.(view);
  }

  if (!open) return null;

  const subTitle =
    view === "creation"
      ? creationModeLabel(creationMode)
      : view === "snapshots"
        ? "历史快照"
        : view === "export"
          ? "导出正文"
          : view === "home"
            ? "工具"
            : "编辑工具";

  const pageHeading =
    view === "creation"
      ? creationModeLabel(creationMode)
      : view === "snapshots"
        ? "历史快照"
        : view === "export"
          ? "导出正文"
          : view === "format"
            ? "一键排版"
            : view === "search"
              ? "搜索"
              : view === "replace"
                ? "替换"
                : "工具";
  const pageSub =
    view === "creation"
      ? `《${workTitle || "未命名作品"}》 · AI 创作`
      : view === "home"
        ? `《${workTitle || "未命名作品"}》 · 全部工具`
        : `《${workTitle || "未命名作品"}》 · 编辑工具`;

  const bodyNode = (
    <>
      {view === "home" ? (
        <div className="tool-sheet-body">
          <div className="tool-home">
            {recent ? (
              <button
                type="button"
                className="tool-recent-card"
                onClick={() => openCreation(recent.mode)}
              >
                <span className="tool-recent-tag">继续上次</span>
                <span className="tool-recent-main">
                  {creationModeLabel(recent.mode)} · {recent.title}
                </span>
                <span className="tool-recent-arrow" aria-hidden="true">
                  ›
                </span>
              </button>
            ) : null}

            <section className="tool-home-section">
              <h3>AI 创作</h3>
              <div className="tool-ai-grid">
                {CREATION_CARDS.map((card) => (
                  <button
                    type="button"
                    key={card.mode}
                    className={`tool-ai-card tool-ai-card-${card.mode}`}
                    onClick={() => openCreation(card.mode)}
                  >
                    <span className="tool-ai-badge" aria-hidden="true">
                      {card.badge}
                    </span>
                    <span className="tool-ai-card-body">
                      <span className="tool-ai-card-title">{card.title}</span>
                      <span className="tool-ai-card-desc">{card.desc}</span>
                    </span>
                  </button>
                ))}
              </div>
            </section>

            <section className="tool-home-section">
              <h3>编辑工具</h3>
              <div className="tool-edit-list">
                {EDIT_CARDS.map((card) => (
                  <button
                    type="button"
                    key={card.view}
                    className="tool-edit-row"
                    onClick={() => openEditTool(card.view)}
                  >
                    <span className="tool-edit-badge" aria-hidden="true">
                      <SidebarIcon name={card.icon} />
                    </span>
                    <span className="tool-edit-row-body">
                      <span className="tool-edit-row-title">{card.title}</span>
                      <span className="tool-edit-row-desc">{card.desc}</span>
                    </span>
                    <span className="tool-edit-arrow" aria-hidden="true">
                      ›
                    </span>
                  </button>
                ))}
              </div>
            </section>

            <p className="tool-note">
              写正文用底部格式栏；改选中的文字用选区工具条；整章生成、起名、排版、搜索、替换、历史快照和导出都从这里进。伏笔管理在「作品中心 → 伏笔」。
            </p>
          </div>
        </div>
      ) : null}

      {view === "format" || view === "search" || view === "replace" ? (
        <EditToolsPanel
          key={view}
          initialTab={view}
          showTabs={!isPage}
          chapterCount={chapterCount}
          busy={busy}
          getChapters={getChapters}
          onJump={onJump}
          onTypesetCurrent={onTypesetCurrent}
          onRequestTypesetAll={onRequestTypesetAll}
          onRequestReplace={onRequestReplace}
        />
      ) : null}

      {view === "snapshots" ? (
        activeChapterId ? (
          <ChapterSnapshotsPanel
            key={activeChapterId}
            chapterId={activeChapterId}
            chapterTitle={activeChapterTitle}
            getCurrentText={() => htmlToPlainText(getCurrentHtml())}
            onRestore={onRestoreSnapshot}
            onToast={onToast}
          />
        ) : (
          <div className="tool-sheet-body snapshot-body">
            <p className="snapshot-empty">当前没有打开的章节，请先打开一章再查看历史快照。</p>
          </div>
        )
      ) : null}

      {view === "export" ? (
        <ExportPanel
          workId={workId}
          workTitle={workTitle}
          chapterCount={chapterCount}
          activeChapterId={activeChapterId}
          getChapters={getChapters}
          onToast={onToast}
        />
      ) : null}

      {view === "creation" ? (
        <div className="tool-sheet-body creation-body">
          <AiCreationPanel
            key={`${creationMode}-${activeChapterId ?? "none"}`}
            workId={workId}
            mode={creationMode}
            workTitle={workTitle}
            workIntro={workIntro}
            genres={genres}
            assets={assets}
            outlineNodes={outlineNodes}
            inspirations={inspirations}
            foreshadowings={foreshadowings}
            activeChapterId={activeChapterId}
            activeChapterTitle={activeChapterTitle}
            getCreationChapters={getCreationChapters}
            getChapterCatalog={getChapterCatalog}
            getCurrentHtml={getCurrentHtml}
            onToast={onToast}
            onBusyChange={setAiBusy}
            onCloseTools={onClose}
            onApplyChapter={onApplyChapter}
            onSaveOutline={onSaveOutline}
            onAddAsset={onAddAsset}
          />
        </div>
      ) : null}
    </>
  );

  if (isPage) {
    return (
      <section className="ws-page tool-page" role="region" aria-label={pageHeading}>
        <header className="ws-page-head">
          <div className="ws-page-titles">
            <h1>{pageHeading}</h1>
            <p>{pageSub}</p>
          </div>
          <span className="ws-page-head-spacer" aria-hidden="true" />
        </header>
        <div className="tool-page-body">
          <div className={`tool-page-inner tool-page-inner-${view}`}>{bodyNode}</div>
        </div>
      </section>
    );
  }

  return (
    <div className="overlay tool-overlay" onClick={closeSafely}>
      <div
        ref={sheetRef}
        className={`sheet tool-sheet${dragging ? " dragging" : ""}`}
        style={{ transform: `translateY(${dragY}px)` }}
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-label="工具"
      >
        <div className="sheet-handle" />
        <div className="tool-sheet-head">
          {view === "home" ? (
            <h2>工具</h2>
          ) : (
            <button
              type="button"
              className="tool-back-btn"
              disabled={working}
              onClick={goHome}
            >
              ← 返回
            </button>
          )}
          {view === "home" ? <span className="tool-head-spacer" /> : <span className="tool-head-title">{subTitle}</span>}
          <button type="button" className="ghost" disabled={working} onClick={closeSafely}>
            完成
          </button>
        </div>
        {bodyNode}
      </div>
    </div>
  );
}
