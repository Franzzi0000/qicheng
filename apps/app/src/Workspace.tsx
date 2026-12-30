import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import ChapterEditor, {
  type ChapterEditorHandle,
  type EditorChange,
  type SearchJump,
} from "./Editor";
import ToolsSheet, { type ToolView } from "./ToolsSheet";
import type { SearchJumpRequest } from "./EditToolsPanel";
import { WorkspaceSidebar } from "./AppSidebar";
import { useCanCollapseSidebar, useWideSidebar } from "./useWideLayout";
import type { Theme } from "./preferences";
import {
  loadChapterGoal,
  loadTypography,
  saveChapterGoal,
  saveTypography,
  subscribeTypography,
} from "./editorPrefs";
import type { CreationMode } from "./aiCreation";
import type {
  CreationApplyPayload,
  CreationAssetInput,
  CreationOutlineInput,
  CreationOutlineSaveResult,
} from "./AiCreationPanel";
import { htmlToPlainText, textToChapterHtml, type ChapterCatalogItem } from "./aiCreation";
import WorkCenterSheet, { type WorkCenterTab } from "./WorkCenterSheet";
import InspirationCreatePage from "./InspirationCreatePage";
import { guardEditorPages } from "./EditorPageShell";
import ConfirmDialog from "./ConfirmDialog";
import { useSwipeDismiss } from "./useSwipeDismiss";
import { animateIn, MOTION } from "./motion";
import { useAndroidBack } from "./backNav";
import {
  createChapter,
  createChapterSnapshot,
  createVolume,
  deleteChapter,
  deleteForeshadowing,
  deleteWork as deleteWorkById,
  countWords,
  getWorkspace,
  listForeshadowings,
  listOutlineNodes,
  listWorkAssets,
  listWorkInspirations,
  moveChapterInVolume,
  moveChapterToVolume,
  moveVolumeInWork,
  renameVolume,
  renameWork,
  saveChapter,
  saveChapterContentsBatch,
  saveForeshadowing,
  saveOutlineNode,
  saveWorkAsset,
  setLastChapter,
  type Chapter,
  type ChapterSnapshot,
  type Foreshadowing,
  type InspirationRecord,
  type OutlineNode,
  type SaveForeshadowingInput,
  type Volume,
  type Work,
  type WorkAsset,
} from "./db";
import {
  formatChapterHtml,
  replaceInHtml,
  searchChapters,
  type SearchableChapter,
} from "./editorTools";

export type WorkspaceCenterTarget = {
  tab: WorkCenterTab;
  inspoGlobal?: boolean;
  /** 打开作品中心「伏笔」时定位到的章节 / 条目 */
  foreshadowChapterId?: string | null;
  foreshadowFocusId?: string | null;
};

export type WorkspaceForeshadowTarget = {
  chapterId?: string | null;
  itemId?: string | null;
};

type ToolEntry = {
  view: ToolView;
  mode?: CreationMode;
};

type WorkspaceProps = {
  workId: string;
  onBack: () => void;
  onToast: (msg: string) => void;
  onOpenSettings: () => void;
  theme: Theme;
  onThemeChange: (theme: Theme) => void;
  /** 从全局搜索进入时，加载完成后直接打开作品中心的指定标签。 */
  initialCenter?: WorkspaceCenterTarget | null;
  onInitialCenterConsumed?: () => void;
  /** 从全局搜索进入时，加载完成后直接打开伏笔管理并定位到对应伏笔。 */
  initialForeshadowing?: WorkspaceForeshadowTarget | null;
  onInitialForeshadowingConsumed?: () => void;
  sidebarCollapsed: boolean;
  onToggleSidebarCollapsed: () => void;
};

type SaveState = "saved" | "saving" | "dirty" | "error";

type Draft = {
  chapterId: string;
  workId: string;
  title: string;
  content: string;
  plainText: string;
  wordCount: number;
};

type BulkConfirm =
  | { kind: "typeset"; chapterCount: number }
  | {
      kind: "replace";
      query: string;
      replacement: string;
      caseSensitive: boolean;
      chapterCount: number;
      matchCount: number;
    };

type PromptState = {
  heading: string;
  label: string;
  initial: string;
  placeholder: string;
  confirmText: string;
  onConfirm: (value: string) => Promise<void> | void;
};

function formatClock(ts: number | null): string {
  if (!ts) return "";
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function formatWords(n: number): string {
  if (n >= 10000) return `${(n / 10000).toFixed(1)} 万字`;
  return `${n} 字`;
}

const CN_DIGITS = ["零", "一", "二", "三", "四", "五", "六", "七", "八", "九"];

function cnNumber(n: number): string {
  if (n < 10) return CN_DIGITS[n];
  if (n === 10) return "十";
  if (n < 20) return `十${CN_DIGITS[n - 10]}`;
  if (n < 100) {
    const tens = Math.floor(n / 10);
    const ones = n % 10;
    return `${CN_DIGITS[tens]}十${ones ? CN_DIGITS[ones] : ""}`;
  }
  return String(n);
}

function PromptDialog({
  state,
  onClose,
}: {
  state: PromptState;
  onClose: () => void;
}) {
  const [value, setValue] = useState(state.initial);
  const [busy, setBusy] = useState(false);

  useAndroidBack(() => {
    if (!busy) onClose();
    return true;
  });

  async function submit() {
    const v = value.trim();
    if (!v || busy) return;
    setBusy(true);
    try {
      await state.onConfirm(v);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="dialog-overlay" onClick={busy ? undefined : onClose}>
      <div className="dialog" onClick={(e) => e.stopPropagation()}>
        <h3>{state.heading}</h3>
        <label>
          <span>{state.label}</span>
          <input
            autoFocus
            value={value}
            onChange={(e) => setValue(e.target.value)}
            placeholder={state.placeholder}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                void submit();
              }
            }}
          />
        </label>
        <div className="dialog-actions">
          <button type="button" className="ghost" disabled={busy} onClick={onClose}>
            取消
          </button>
          <button
            type="button"
            className="primary"
            disabled={busy || !value.trim()}
            onClick={() => void submit()}
          >
            {busy ? "处理中…" : state.confirmText}
          </button>
        </div>
      </div>
    </div>
  );
}

export default function Workspace({
  workId,
  onBack,
  onToast,
  onOpenSettings,
  theme,
  onThemeChange,
  initialCenter = null,
  onInitialCenterConsumed,
  initialForeshadowing = null,
  onInitialForeshadowingConsumed,
  sidebarCollapsed,
  onToggleSidebarCollapsed,
}: WorkspaceProps) {
  const wideSidebar = useWideSidebar();
  const canCollapseSidebar = useCanCollapseSidebar();
  const sidebarRail = !canCollapseSidebar || sidebarCollapsed;
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [work, setWork] = useState<Work | null>(null);
  const [volumes, setVolumes] = useState<Volume[]>([]);
  const [chapters, setChapters] = useState<Chapter[]>([]);
  const [activeChapterId, setActiveChapterId] = useState<string | null>(null);
  const [titleInput, setTitleInput] = useState("");
  const [liveWords, setLiveWords] = useState(0);
  const [typography, setTypography] = useState(() => loadTypography());
  const [chapterGoal, setChapterGoal] = useState<number | null>(null);
  const [goalOpen, setGoalOpen] = useState(false);
  const [goalDraft, setGoalDraft] = useState("");
  const [editorRevision, setEditorRevision] = useState(0);
  const [saveState, setSaveState] = useState<SaveState>("saved");
  const [savedAt, setSavedAt] = useState<number | null>(null);
  const [tocOpen, setTocOpen] = useState(false);
  const [assetsOpen, setAssetsOpen] = useState(false);
  const [quickInspOpen, setQuickInspOpen] = useState(false);
  const [titleBubble, setTitleBubble] = useState(false);
  const titleBubbleTextRef = useRef<HTMLSpanElement | null>(null);
  const [assets, setAssets] = useState<WorkAsset[]>([]);
  const [outlineNodes, setOutlineNodes] = useState<OutlineNode[]>([]);
  const [inspirations, setInspirations] = useState<InspirationRecord[]>([]);
  const [foreshadowings, setForeshadowings] = useState<Foreshadowing[]>([]);
  const [prompt, setPrompt] = useState<PromptState | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<Chapter | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteWorkConfirm, setDeleteWorkConfirm] = useState(false);
  const [deletingWork, setDeletingWork] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const [toolsOpen, setToolsOpen] = useState(false);
  const [toolEntry, setToolEntry] = useState<ToolEntry>({ view: "home" });
  const [bulkConfirm, setBulkConfirm] = useState<BulkConfirm | null>(null);
  const [bulkBusy, setBulkBusy] = useState(false);
  const [toolBusy, setToolBusy] = useState(false);
  const [searchJump, setSearchJump] = useState<(SearchJump & { chapterId: string }) | null>(null);
  const [structureBusy, setStructureBusy] = useState(false);
  const [tocExpandedId, setTocExpandedId] = useState<string | null>(null);
  const [centerInitial, setCenterInitial] = useState<WorkspaceCenterTarget | null>(null);

  const chaptersRef = useRef<Chapter[]>([]);
  const editorRef = useRef<ChapterEditorHandle | null>(null);
  const lastReplaceSnapshotRef = useRef<string | null>(null);
  const searchJumpSeqRef = useRef(0);
  const draftRef = useRef<Draft | null>(null);
  const currentMetaRef = useRef<{ chapterId: string | null; title: string }>({
    chapterId: null,
    title: "",
  });
  const dirtyRef = useRef(false);
  const saveTimerRef = useRef<number | null>(null);
  const flushChainRef = useRef<Promise<boolean>>(Promise.resolve(true));
  const tocSheetRef = useRef<HTMLDivElement | null>(null);
  const closeToc = useCallback(() => setTocOpen(false), []);
  const { dragY: tocDragY, dragging: tocDragging } = useSwipeDismiss(
    tocSheetRef,
    tocOpen,
    closeToc,
    ".toc-list",
  );

  useEffect(() => {
    if (!titleBubble) return;
    const timer = window.setTimeout(() => setTitleBubble(false), 2600);
    return () => window.clearTimeout(timer);
  }, [titleBubble]);

  useLayoutEffect(() => {
    if (!titleBubble) return;
    const handle = animateIn(titleBubbleTextRef.current, { y: -4, duration: MOTION.fast });
    return () => handle.cancel();
  }, [titleBubble]);

  // 系统返回：先收起目录，再离开作品（离开前会先保存未落盘内容）。
  const reloadInspirations = useCallback(() => {
    // 灵感转为人物/设定、移入作品后，作品中心的档案与大纲关联也要同步刷新。
    Promise.all([
      listWorkInspirations(workId),
      listWorkAssets(workId),
      listOutlineNodes(workId),
      listForeshadowings(workId),
    ])
      .then(([nextInspirations, nextAssets, nextOutlineNodes, nextForeshadowings]) => {
        setInspirations(nextInspirations);
        setAssets(nextAssets);
        setOutlineNodes(nextOutlineNodes);
        setForeshadowings(nextForeshadowings);
      })
      .catch((err) => console.error("reload work center failed", err));
  }, [workId]);

  useAndroidBack(() => {
    // 工具弹层与全屏二级页内部有自己的返回处理（二级页 → 上一级 → 关闭），这里不再抢拦截。
    if (titleBubble) {
      setTitleBubble(false);
      return true;
    }
    if (assetsOpen) {
      setAssetsOpen(false);
      return true;
    }
    if (tocOpen) {
      closeToc();
      return true;
    }
    if (loading || error || !work) {
      onBack();
      return true;
    }
    void handleBack();
    return true;
  });

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey;
      if (mod && e.shiftKey && !e.altKey && e.key.toLowerCase() === "f") {
        e.preventDefault();
        setTypography(saveTypography({ focusMode: !loadTypography().focusMode }));
        return;
      }
      if (mod && !e.altKey && !e.shiftKey) {
        const key = e.key.toLowerCase();
        if (key !== "f" && key !== "h") return;
        if (toolsOpen || assetsOpen || quickInspOpen || prompt || bulkConfirm) return;
        e.preventDefault();
        openToolsEntry(key === "f" ? "search" : "replace");
        return;
      }
      if (e.key !== "Escape") return;
      // 中文输入法按 Esc 取消候选词时不处理；作品中心由自身处理 Esc（编辑页打开时不会关闭）
      if (e.isComposing || e.keyCode === 229) return;
      if (tocOpen) closeToc();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tocOpen, assetsOpen, quickInspOpen, toolsOpen, prompt, bulkConfirm]);

  useEffect(() => subscribeTypography(() => setTypography(loadTypography())), []);

  useEffect(() => {
    setGoalOpen(false);
    setChapterGoal(activeChapterId ? loadChapterGoal(activeChapterId) : null);
  }, [activeChapterId]);

  function toggleFocusMode() {
    setTypography(saveTypography({ focusMode: !loadTypography().focusMode }));
  }

  function commitChapterGoal() {
    if (!activeChapterId) return;
    const n = Number(goalDraft.trim());
    if (!Number.isFinite(n) || n <= 0) {
      setGoalOpen(false);
      return;
    }
    const target = Math.round(n);
    saveChapterGoal(activeChapterId, target);
    setChapterGoal(target);
    setGoalOpen(false);
  }

  function clearChapterGoal() {
    if (!activeChapterId) return;
    saveChapterGoal(activeChapterId, null);
    setChapterGoal(null);
    setGoalOpen(false);
  }

  const commitChapters = useCallback((next: Chapter[]) => {
    chaptersRef.current = next;
    setChapters(next);
  }, []);

  const updateChapters = useCallback(
    (updater: (prev: Chapter[]) => Chapter[]) => {
      const next = updater(chaptersRef.current);
      chaptersRef.current = next;
      setChapters(next);
    },
    [],
  );

  const getSearchableChapters = useCallback((): SearchableChapter[] => {
    const volumeOrder = new Map<string, number>();
    const volumeTitles = new Map<string, string>();
    volumes.forEach((vol, index) => {
      volumeOrder.set(vol.id, index);
      volumeTitles.set(vol.id, vol.title || "未命名分卷");
    });
    const ordered = [...chaptersRef.current].sort((a, b) => {
      const av = volumeOrder.get(a.volumeId) ?? 9999;
      const bv = volumeOrder.get(b.volumeId) ?? 9999;
      return av - bv || a.sortOrder - b.sortOrder || a.createdAt - b.createdAt;
    });
    const liveHtml = editorRef.current?.getHtml();
    return ordered.map((ch) => {
      const isCurrent = ch.id === activeChapterId;
      return {
        id: ch.id,
        title: isCurrent ? titleInput.trim() || ch.title : ch.title,
        content: isCurrent && liveHtml !== undefined ? liveHtml : ch.content,
        isCurrent,
        volumeId: ch.volumeId,
        volumeTitle: volumeTitles.get(ch.volumeId) ?? "未分卷",
      };
    });
  }, [activeChapterId, titleInput, volumes, editorRevision]);

  // AI 创作只需要当前章与上一章；当前章正文使用编辑器里的最新内容。
  const getCreationChapters = useCallback((): SearchableChapter[] => {
    const ordered = getSearchableChapters();
    const index = ordered.findIndex((c) => c.isCurrent);
    if (index < 0) return [];
    if (index === 0) return [ordered[0]];
    return [ordered[index - 1], ordered[index]];
  }, [getSearchableChapters]);

  const getCurrentEditorHtml = useCallback((): string => {
    return editorRef.current?.getHtml() ?? "";
  }, []);

  const getChapterCatalog = useCallback((): ChapterCatalogItem[] => {
    return getSearchableChapters().map(({ id, title }) => ({ id, title }));
  }, [getSearchableChapters]);

  const handleSaveForeshadowing = useCallback(
    async (input: SaveForeshadowingInput): Promise<Foreshadowing> => {
      const saved = await saveForeshadowing(input);
      setForeshadowings((prev) => {
        const exists = prev.some((item) => item.id === saved.id);
        return exists ? prev.map((item) => (item.id === saved.id ? saved : item)) : [saved, ...prev];
      });
      return saved;
    },
    [],
  );

  const handleDeleteForeshadowing = useCallback(async (id: string): Promise<void> => {
    await deleteForeshadowing(id);
    setForeshadowings((prev) => prev.filter((item) => item.id !== id));
  }, []);

  // 加载作品、卷、章节
  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError("");
    Promise.all([
      getWorkspace(workId),
      listWorkAssets(workId).catch(() => [] as WorkAsset[]),
      listOutlineNodes(workId).catch(() => [] as OutlineNode[]),
      listWorkInspirations(workId).catch(() => [] as InspirationRecord[]),
      listForeshadowings(workId).catch(() => [] as Foreshadowing[]),
    ])
      .then(([data, assetList, outlineList, inspirationList, foreshadowingList]) => {
        if (cancelled) return;
        if (!data) {
          setError("找不到这部作品");
          setLoading(false);
          return;
        }
        setWork(data.work);
        setAssets(assetList);
        setOutlineNodes(outlineList);
        setInspirations(inspirationList);
        setForeshadowings(foreshadowingList);
        setVolumes(data.volumes);
        chaptersRef.current = data.chapters;
        setChapters(data.chapters);
        const active =
          data.chapters.find((c) => c.id === data.work.lastChapterId) ??
          data.chapters[0] ??
          null;
        setActiveChapterId(active?.id ?? null);
        if (active) {
          draftRef.current = {
            chapterId: active.id,
            workId,
            title: active.title,
            content: active.content,
            plainText: active.plainText,
            wordCount: active.wordCount,
          };
          setTitleInput(active.title);
          setLiveWords(active.wordCount);
          setSavedAt(active.updatedAt);
        }
        setSaveState("saved");
        setLoading(false);
      })
      .catch((err) => {
        if (cancelled) return;
        console.error(err);
        setError("本地数据库打开失败，请重试");
        setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [workId]);

  // 全局搜索结果跳转：加载完成后响应初始目标；同一作品内搜索也生效
  useEffect(() => {
    if (loading || error || !work) return;
    if (initialCenter) {
      setToolEntry({ view: "creation" });
      setToolsOpen(false);
      setTocOpen(false);
      setQuickInspOpen(false);
      setTitleBubble(false);
      setCenterInitial(initialCenter);
      setAssetsOpen(true);
      onInitialCenterConsumed?.();
      return;
    }
    if (initialForeshadowing) {
      setTitleBubble(false);
      editorRef.current?.dismissSelection();
      setTocOpen(false);
      setToolsOpen(false);
      setQuickInspOpen(false);
      setCenterInitial({
        tab: "foreshadowing",
        foreshadowChapterId: initialForeshadowing.chapterId ?? null,
        foreshadowFocusId: initialForeshadowing.itemId ?? null,
      });
      setAssetsOpen(true);
      onInitialForeshadowingConsumed?.();
    }
  }, [loading, error, work, initialCenter, initialForeshadowing]);

  const flushSave = useCallback((): Promise<boolean> => {
    if (saveTimerRef.current) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    if (!draftRef.current || !dirtyRef.current) {
      return flushChainRef.current;
    }
    dirtyRef.current = false;
    const snapshot = draftRef.current;
    const title = snapshot.title.trim() || "未命名章节";
    setSaveState("saving");
    const run = flushChainRef.current.then(async () => {
      const now = Date.now();
      try {
        await saveChapter({
          id: snapshot.chapterId,
          workId: snapshot.workId,
          title,
          content: snapshot.content,
          plainText: snapshot.plainText,
          wordCount: snapshot.wordCount,
          updatedAt: now,
        });
      } catch (err) {
        console.error("save chapter failed", err);
        dirtyRef.current = true;
        setSaveState("error");
        onToast("保存失败，内容还在当前页，请重试");
        return false;
      }
      updateChapters((prev) =>
        prev.map((c) =>
          c.id === snapshot.chapterId
            ? {
                ...c,
                title,
                content: snapshot.content,
                plainText: snapshot.plainText,
                wordCount: snapshot.wordCount,
                updatedAt: now,
              }
            : c,
        ),
      );
      setWork((prev) => (prev ? { ...prev, updatedAt: now } : prev));
      if (!dirtyRef.current) {
        setSaveState("saved");
        setSavedAt(now);
      }
      return true;
    });
    flushChainRef.current = run;
    return run;
  }, [onToast, updateChapters]);

  const queueSave = useCallback(() => {
    if (!draftRef.current) return;
    dirtyRef.current = true;
    setSaveState("dirty");
    if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current);
    saveTimerRef.current = window.setTimeout(() => {
      saveTimerRef.current = null;
      void flushSave();
    }, 500);
  }, [flushSave]);

  // 记录当前章节 id 与标题，供异步快照读取最新值
  useEffect(() => {
    currentMetaRef.current = { chapterId: activeChapterId, title: titleInput };
  }, [activeChapterId, titleInput]);

  const saveSnapshot = useCallback(
    async (
      chapterId: string,
      chapterTitle: string,
      contentHtml: string,
      reason: string,
    ): Promise<void> => {
      if (!chapterId || !contentHtml.trim()) return;
      const plainText = htmlToPlainText(contentHtml);
      const wordCount = countWords(plainText);
      await createChapterSnapshot({
        chapterId,
        workId,
        chapterTitle: chapterTitle.trim() || "未命名章节",
        content: contentHtml,
        plainText,
        wordCount,
        reason,
      });
    },
    [workId],
  );

  const trySaveSnapshot = useCallback(
    async (
      chapterId: string,
      chapterTitle: string,
      contentHtml: string,
      reason: string,
    ): Promise<boolean> => {
      try {
        await saveSnapshot(chapterId, chapterTitle, contentHtml, reason);
        return true;
      } catch (err) {
        console.error("save chapter snapshot failed", err);
        return false;
      }
    },
    [saveSnapshot],
  );

  const saveCurrentSnapshot = useCallback(
    async (reason: string): Promise<boolean> => {
      const meta = currentMetaRef.current;
      const html = editorRef.current?.getHtml() ?? "";
      return trySaveSnapshot(meta.chapterId ?? "", meta.title, html, reason);
    },
    [trySaveSnapshot],
  );

  const refreshStructureFromDb = useCallback(async () => {
    const data = await getWorkspace(workId);
    if (!data) return;
    setVolumes(data.volumes);
    chaptersRef.current = data.chapters;
    setChapters(data.chapters);
    if (data.work) setWork(data.work);
  }, [workId]);

  // 切到后台 / 页面隐藏时补一次保存
  useEffect(() => {
    const onHide = () => {
      if (document.visibilityState === "hidden") void flushSave();
    };
    document.addEventListener("visibilitychange", onHide);
    window.addEventListener("pagehide", onHide);
    return () => {
      document.removeEventListener("visibilitychange", onHide);
      window.removeEventListener("pagehide", onHide);
      if (saveTimerRef.current) {
        window.clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
      const snapshot = draftRef.current;
      if (dirtyRef.current && snapshot) {
        dirtyRef.current = false;
        void saveChapter({
          id: snapshot.chapterId,
          workId: snapshot.workId,
          title: snapshot.title.trim() || "未命名章节",
          content: snapshot.content,
          plainText: snapshot.plainText,
          wordCount: snapshot.wordCount,
          updatedAt: Date.now(),
        }).catch((err) => console.error("cleanup save failed", err));
      }
    };
  }, [flushSave]);

  const activateChapter = useCallback(
    (ch: Chapter) => {
      setSearchJump(null);
      if (saveTimerRef.current) {
        window.clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
      dirtyRef.current = false;
      draftRef.current = {
        chapterId: ch.id,
        workId,
        title: ch.title,
        content: ch.content,
        plainText: ch.plainText,
        wordCount: ch.wordCount,
      };
      setTitleInput(ch.title);
      setLiveWords(ch.wordCount);
      setSaveState("saved");
      setSavedAt(ch.updatedAt);
      setActiveChapterId(ch.id);
    },
    [workId],
  );

  const handleEditorChange = useCallback(
    (change: EditorChange) => {
      if (!draftRef.current) return;
      draftRef.current = {
        ...draftRef.current,
        content: change.html,
        plainText: change.plainText,
        wordCount: change.wordCount,
      };
      setLiveWords(change.wordCount);
      setEditorRevision((v) => v + 1);
      queueSave();
    },
    [queueSave],
  );

  function handleTitleChange(value: string) {
    setTitleInput(value);
    if (draftRef.current) {
      draftRef.current = { ...draftRef.current, title: value };
      queueSave();
    }
  }

  function handleTitleBlur() {
    const v = titleInput.trim() || "未命名章节";
    if (v !== titleInput) setTitleInput(v);
    if (draftRef.current) {
      draftRef.current = { ...draftRef.current, title: v };
    }
    void flushSave();
  }

  async function handleBack() {
    if (leaving) return;
    if (dirtyRef.current || saveState === "saving") {
      setLeaving(true);
      const ok = await flushSave();
      if (!ok) {
        setLeaving(false);
        return;
      }
    }
    onBack();
  }

  async function openToc() {
    if (blockToolsBusy()) return;
    const ok = await flushSave();
    if (!ok) return;
    setTitleBubble(false);
    setTocExpandedId(null);
    setTocOpen(true);
  }

  async function selectChapter(id: string) {
    if (id === activeChapterId) {
      closeToc();
      return;
    }
    const ok = await flushSave();
    if (!ok) return;
    const ch = chaptersRef.current.find((c) => c.id === id);
    if (!ch) return;
    activateChapter(ch);
    closeToc();
    void setLastChapter(workId, ch.id).catch((err) => console.error(err));
  }

  function promptAddVolume() {
    setPrompt({
      heading: "新建卷",
      label: "卷名",
      initial: `第${cnNumber(volumes.length + 1)}卷`,
      placeholder: "填写卷名",
      confirmText: "创建",
      onConfirm: async (value) => {
        try {
          const vol = await createVolume(workId, value);
          setVolumes((prev) => [...prev, vol]);
          setWork((prev) => (prev ? { ...prev, updatedAt: Date.now() } : prev));
          setPrompt(null);
          onToast(`已新建「${value}」`);
        } catch (err) {
          console.error(err);
          onToast("新建卷失败");
        }
      },
    });
  }

  function promptRenameWork() {
    if (!work) return;
    const current = work.title;
    setPrompt({
      heading: "重命名作品",
      label: "作品名",
      initial: current,
      placeholder: "输入新的作品名",
      confirmText: "保存",
      onConfirm: async (value) => {
        if (value === current) {
          setPrompt(null);
          return;
        }
        try {
          await renameWork(workId, value);
          setWork((prev) => (prev ? { ...prev, title: value, updatedAt: Date.now() } : prev));
          setPrompt(null);
          onToast(`已重命名为《${value}》`);
        } catch (err) {
          console.error("rename work failed", err);
          onToast("重命名失败，请重试");
        }
      },
    });
  }

  function promptRenameVolume(vol: Volume) {
    setPrompt({
      heading: "重命名卷",
      label: "卷名",
      initial: vol.title,
      placeholder: "卷名",
      confirmText: "保存",
      onConfirm: async (value) => {
        try {
          await renameVolume(vol.id, value);
          setVolumes((prev) =>
            prev.map((v) => (v.id === vol.id ? { ...v, title: value } : v)),
          );
          setPrompt(null);
        } catch (err) {
          console.error(err);
          onToast("重命名失败");
        }
      },
    });
  }

  function promptAddChapter(vol: Volume) {
    const nextNumber = chaptersRef.current.length + 1;
    setPrompt({
      heading: `在「${vol.title}」新建章节`,
      label: "章节标题",
      initial: `第${cnNumber(nextNumber)}章`,
      placeholder: "章节标题",
      confirmText: "创建",
      onConfirm: async (value) => {
        const ok = await flushSave();
        if (!ok) return;
        try {
          const ch = await createChapter(workId, vol.id, value);
          updateChapters((prev) => [...prev, ch]);
          activateChapter(ch);
          setPrompt(null);
          closeToc();
          onToast(`已新建「${value}」`);
        } catch (err) {
          console.error(err);
          onToast("新建章节失败");
        }
      },
    });
  }

  async function handleMoveChapter(chapterId: string, direction: "up" | "down") {
    if (structureBusy) return;
    const ok = await flushSave();
    if (!ok) {
      onToast("当前章保存失败，暂未调整章节");
      return;
    }
    setStructureBusy(true);
    try {
      await moveChapterInVolume(chapterId, direction);
      await refreshStructureFromDb();
    } catch (err) {
      console.error("move chapter failed", err);
      onToast("调整章节顺序失败，请重试");
    } finally {
      setStructureBusy(false);
    }
  }

  async function handleMoveChapterToVolume(chapterId: string, targetVolumeId: string) {
    if (structureBusy) return;
    const target = volumes.find((v) => v.id === targetVolumeId);
    const current = chaptersRef.current.find((c) => c.id === chapterId);
    if (!target || !current || current.volumeId === targetVolumeId) return;
    const ok = await flushSave();
    if (!ok) {
      onToast("当前章保存失败，暂未移动章节");
      return;
    }
    setStructureBusy(true);
    try {
      await moveChapterToVolume(chapterId, targetVolumeId);
      await refreshStructureFromDb();
      setTocExpandedId(null);
      onToast(`已移到「${target.title}」`);
    } catch (err) {
      console.error("move chapter to volume failed", err);
      onToast("移到分卷失败，请重试");
    } finally {
      setStructureBusy(false);
    }
  }

  async function handleMoveVolume(volumeId: string, direction: "up" | "down") {
    if (structureBusy) return;
    const ok = await flushSave();
    if (!ok) {
      onToast("当前章保存失败，暂未调整分卷");
      return;
    }
    setStructureBusy(true);
    try {
      await moveVolumeInWork(volumeId, direction);
      await refreshStructureFromDb();
    } catch (err) {
      console.error("move volume failed", err);
      onToast("调整分卷顺序失败，请重试");
    } finally {
      setStructureBusy(false);
    }
  }

  async function createFirstChapter() {
    try {
      let vol = volumes[0];
      if (!vol) {
        vol = await createVolume(workId, "第一卷");
        setVolumes([vol]);
      }
      const ch = await createChapter(workId, vol.id, "第一章");
      updateChapters((prev) => [...prev, ch]);
      activateChapter(ch);
      onToast("已新建「第一章」");
    } catch (err) {
      console.error(err);
      onToast("新建章节失败");
    }
  }

  async function confirmDeleteChapter() {
    const target = deleteTarget;
    if (!target || deleting) return;
    if (chaptersRef.current.length <= 1) {
      setDeleteTarget(null);
      onToast("至少保留一章");
      return;
    }
    setDeleting(true);
    const ok = await flushSave();
    if (!ok) {
      setDeleting(false);
      return;
    }
    try {
      await deleteChapter(target.id);
      const nextList = chaptersRef.current.filter((c) => c.id !== target.id);
      let replacement: Chapter | null = null;
      if (target.id === activeChapterId) {
        replacement =
          nextList.find((c) => c.volumeId === target.volumeId) ?? nextList[0] ?? null;
      }
      commitChapters(nextList);
      if (replacement) {
        activateChapter(replacement);
        void setLastChapter(workId, replacement.id).catch((err) => console.error(err));
      }
      setWork((prev) => (prev ? { ...prev, updatedAt: Date.now() } : prev));
      setDeleteTarget(null);
      onToast(`已删除「${target.title}」`);
    } catch (err) {
      console.error(err);
      onToast("删除章节失败");
      setDeleteTarget(null);
    } finally {
      setDeleting(false);
    }
  }

  async function confirmDeleteWork() {
    if (deletingWork) return;
    setDeletingWork(true);
    try {
      if (saveTimerRef.current) {
        window.clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
      dirtyRef.current = false;
      draftRef.current = null;
      await deleteWorkById(workId);
      setDeleteWorkConfirm(false);
      onToast("作品已删除");
      onBack();
    } catch (err) {
      console.error(err);
      onToast("删除作品失败");
    } finally {
      setDeletingWork(false);
    }
  }

  async function handleSaveCreationOutline(
    input: CreationOutlineInput,
  ): Promise<CreationOutlineSaveResult> {
    const cleanTitle = input.title.trim() || "AI 章节方案";
    const active = activeChapterId
      ? chaptersRef.current.find((c) => c.id === activeChapterId) ?? null
      : null;
    const lowered = cleanTitle.toLowerCase();
    const existing = activeChapterId
      ? outlineNodes.find((n) => n.type === "chapter" && n.chapterId === activeChapterId) ??
        outlineNodes.find(
          (n) =>
            n.type === "chapter" &&
            !n.chapterId &&
            n.title.trim().toLowerCase() === lowered,
        )
      : outlineNodes.find(
          (n) =>
            n.type === "chapter" &&
            !n.chapterId &&
            n.title.trim().toLowerCase() === lowered,
        );
    const content = input.content.trim();
    const summary = (input.summary ?? "").trim() || content.slice(0, 160);
    const beats = (input.beats ?? []).map((b) => b.trim()).filter(Boolean);
    try {
      const saved = await saveOutlineNode({
        id: existing?.id,
        workId,
        type: "chapter",
        parentId: existing?.parentId ?? null,
        title: cleanTitle,
        summary,
        notes: content,
        beats,
        status: existing?.status === "done" ? "done" : active ? "writing" : "planned",
        chapterId: existing?.chapterId ?? activeChapterId ?? null,
        characterIds: existing?.characterIds ?? [],
        loreIds: existing?.loreIds ?? [],
        sortOrder: existing?.sortOrder,
        source: "ai",
      });
      setOutlineNodes((prev) => {
        const exists = prev.some((n) => n.id === saved.id);
        return exists ? prev.map((n) => (n.id === saved.id ? saved : n)) : [...prev, saved];
      });
      return existing ? "updated" : "created";
    } catch (err) {
      console.error("save creation outline failed", err);
      onToast("保存大纲失败，请重试");
      return false;
    }
  }

  async function handleAddCreationAsset(input: CreationAssetInput): Promise<boolean> {
    const title = input.title.trim();
    if (!title) return false;
    const conflict = assets.find(
      (a) =>
        a.title.trim().toLowerCase() === title.toLowerCase() ||
        a.aliases.some((alias) => alias.trim().toLowerCase() === title.toLowerCase()),
    );
    if (conflict) {
      onToast(`作品中心里已有「${conflict.title}」`);
      return false;
    }
    try {
      const saved = await saveWorkAsset({
        workId,
        kind: input.kind,
        title,
        aliases: [],
        content: input.content ?? "",
        summary: input.summary ?? "",
        category: input.category ?? "",
        meta: input.meta ?? {},
        source: input.source ?? "ai",
      });
      setAssets((prev) => [...prev, saved]);
      onToast(
        `已加入作品中心：${input.kind === "character" ? "人物" : "世界观"}「${title}」`,
      );
      return true;
    } catch (err) {
      console.error("add creation asset failed", err);
      onToast("加入作品中心失败，请重试");
      return false;
    }
  }

  async function handleCreateChapterFromOutline(node: OutlineNode): Promise<string | null> {
    const ok = await flushSave();
    if (!ok) {
      onToast("当前章保存失败，未按大纲建章");
      return null;
    }
    try {
      const volumeNode = node.parentId
        ? outlineNodes.find((n) => n.id === node.parentId) ?? null
        : null;
      let targetVol =
        (volumeNode ? volumes.find((v) => v.title.trim() === volumeNode.title.trim()) : null) ??
        volumes[0] ??
        null;
      if (!targetVol) {
        const createdVol = await createVolume(workId, "第一卷");
        targetVol = createdVol;
        setVolumes((prev) => [...prev, createdVol]);
      }
      const created = await createChapter(workId, targetVol.id, node.title.trim() || "新章节");
      updateChapters((prev) => [...prev, created]);
      const updated = await saveOutlineNode({
        ...node,
        chapterId: created.id,
        status: "writing",
      });
      setOutlineNodes((prev) => prev.map((n) => (n.id === updated.id ? updated : n)));
      return created.id;
    } catch (err) {
      console.error("create chapter from outline failed", err);
      onToast("按大纲建章失败，请重试");
      return null;
    }
  }

  async function handleAppendInspiration(text: string): Promise<boolean> {
    const body = text.trim();
    if (!body) return false;
    return handleApplyCreation({
      action: "append",
      title: activeChapter?.title ?? "灵感",
      body,
      html: textToChapterHtml(body),
    });
  }

  async function handleOpenChapterFromWorkCenter(chapterId: string) {
    setAssetsOpen(false);
    await selectChapter(chapterId);
  }

  async function handleApplyCreation(payload: CreationApplyPayload): Promise<boolean> {
    if (payload.action === "new") {
      const ok = await flushSave();
      if (!ok) {
        onToast("当前章保存失败，未另存新章节");
        return false;
      }
      try {
        const active = activeChapterId
          ? chaptersRef.current.find((c) => c.id === activeChapterId) ?? null
          : null;
        let targetVol = active
          ? volumes.find((v) => v.id === active.volumeId) ?? null
          : volumes[0] ?? null;
        if (!targetVol) {
          const createdVol = await createVolume(workId, "第一卷");
          targetVol = createdVol;
          setVolumes((prev) =>
            prev.some((v) => v.id === createdVol.id) ? prev : [...prev, createdVol],
          );
        }
        const nextNumber = chaptersRef.current.length + 1;
        const title = payload.title.trim() || `第${cnNumber(nextNumber)}章`;
        const created = await createChapter(workId, targetVol.id, title);
        const now = Date.now();
        const plainText = payload.body;
        const wordCount = countWords(plainText);
        try {
          await saveChapter({
            id: created.id,
            workId,
            title,
            content: payload.html,
            plainText,
            wordCount,
            updatedAt: now,
          });
        } catch (err) {
          await deleteChapter(created.id).catch(() => {});
          throw err;
        }
        const full: Chapter = {
          ...created,
          title,
          content: payload.html,
          plainText,
          wordCount,
          updatedAt: now,
        };
        updateChapters((prev) => [...prev, full]);
        activateChapter(full);
        setWork((prev) =>
          prev ? { ...prev, updatedAt: now, lastChapterId: full.id } : prev,
        );
        onToast(`已另存为新章节「${title}」`);
        return true;
      } catch (err) {
        console.error("save creation as new chapter failed", err);
        onToast("另存新章节失败，请重试");
        return false;
      }
    }

    if (!activeChapterId || !editorRef.current) {
      onToast("当前没有打开的章节");
      return false;
    }
    const beforeHtml = editorRef.current.getHtml();
    await trySaveSnapshot(
      activeChapterId,
      titleInput.trim() || activeChapter?.title || "",
      beforeHtml,
      payload.action === "replace" ? "AI 覆盖正文前" : "追加内容前",
    );
    const applied =
      payload.action === "replace"
        ? editorRef.current.replaceContent(payload.html)
        : editorRef.current.appendContent(payload.html);
    if (!applied) {
      onToast("写入正文失败，请重试");
      return false;
    }
    const saved = await flushSave();
    if (!saved) return true;
    onToast(
      payload.action === "replace"
        ? "已替换本章正文，可在编辑器里撤销"
        : payload.action === "append"
          ? "已追加到本章末尾，可在编辑器里撤销"
          : "已写入本章，可在编辑器里撤销",
    );
    return true;
  }

  function blockToolsBusy(): boolean {
    if (toolsOpen && (toolBusy || bulkBusy)) {
      onToast("AI 正在生成或处理中，请等待完成或先取消");
      return true;
    }
    return false;
  }

  function openToolsEntry(view: ToolView, mode?: CreationMode) {
    if (blockToolsBusy()) return;
    setTitleBubble(false);
    editorRef.current?.dismissSelection();
    const active = document.activeElement;
    if (active instanceof HTMLElement) active.blur();
    setTocOpen(false);
    setAssetsOpen(false);
    setQuickInspOpen(false);
    setToolEntry(mode ? { view, mode } : { view });
    setToolsOpen(true);
  }

  function openForeshadowing(chapterId?: string | null, focusId?: string | null) {
    if (blockToolsBusy()) return;
    setTitleBubble(false);
    editorRef.current?.dismissSelection();
    const active = document.activeElement;
    if (active instanceof HTMLElement) active.blur();
    closeToc();
    setToolsOpen(false);
    setQuickInspOpen(false);
    setCenterInitial({
      tab: "foreshadowing",
      foreshadowChapterId: chapterId ?? null,
      foreshadowFocusId: focusId ?? null,
    });
    setAssetsOpen(true);
  }

  function openTools() {
    openToolsEntry("home");
  }

  async function handleOpenSettings() {
    if (blockToolsBusy()) return;
    const ok = await flushSave();
    if (ok) onOpenSettings();
  }

  async function runTypesetCurrent() {
    if (!editorRef.current) return;
    const beforeHtml = editorRef.current.getHtml();
    const res = editorRef.current.applyTypeset();
    if (res.changed) {
      await trySaveSnapshot(
        activeChapterId ?? "",
        titleInput.trim() || activeChapter?.title || "",
        beforeHtml,
        "一键排版前",
      );
    }
    setToolsOpen(false);
    const ok = await flushSave();
    const message = res.changed
      ? `排版完成：整理 ${res.paragraphs} 段${res.removedBlank ? `，清理 ${res.removedBlank} 个空段` : ""}`
      : "本章排版已是最新格式";
    onToast(ok ? message : `${message}，但保存失败，请稍后重试`);
  }

  async function runTypesetAll() {
    if (bulkBusy) return;
    setBulkBusy(true);
    try {
      const activeId = activeChapterId;
      const activeBeforeHtml = activeId && editorRef.current ? editorRef.current.getHtml() : "";
      const currentRes = activeId ? editorRef.current?.applyTypeset() : null;
      let changedChapters = currentRes?.changed ? 1 : 0;
      let removedBlank = currentRes?.removedBlank ?? 0;
      const now = Date.now();
      const updates: Chapter[] = [];

      for (const ch of chaptersRef.current) {
        if (ch.id === activeId) continue;
        const res = formatChapterHtml(ch.content);
        if (!res.changed) continue;
        updates.push({
          ...ch,
          content: res.html,
          plainText: res.plainText,
          wordCount: res.wordCount,
          updatedAt: now,
        });
        changedChapters += 1;
        removedBlank += res.removedBlank;
      }

      if (updates.length) {
        await Promise.all(
          updates.map((u) => trySaveSnapshot(u.id, u.title, u.content, "全书排版前")),
        );
        await saveChapterContentsBatch(
          workId,
          updates.map((u) => ({
            id: u.id,
            content: u.content,
            plainText: u.plainText,
            wordCount: u.wordCount,
            updatedAt: u.updatedAt,
          })),
        );
        const updateMap = new Map(updates.map((u) => [u.id, u]));
        updateChapters((prev) => prev.map((c) => updateMap.get(c.id) ?? c));
        setWork((prev) => (prev ? { ...prev, updatedAt: now } : prev));
      }

      if (currentRes?.changed && activeId) {
        await trySaveSnapshot(
          activeId,
          titleInput.trim() || activeChapter?.title || "",
          activeBeforeHtml,
          "全书排版前",
        );
      }

      let savedCurrent = true;
      if (currentRes?.changed) {
        savedCurrent = await flushSave();
      }
      setBulkConfirm(null);
      setToolsOpen(false);
      const message =
        changedChapters > 0
          ? `全书排版完成：${changedChapters} 章有调整${removedBlank ? `，清理 ${removedBlank} 个空段` : ""}`
          : "全书排版已是最新格式";
      onToast(savedCurrent ? message : `${message}，但当前章保存失败，请稍后重试`);
    } catch (err) {
      console.error("typeset all failed", err);
      onToast("全书排版保存失败，请重试");
    } finally {
      setBulkBusy(false);
    }
  }

  function handleReplaceRequest(request: {
    query: string;
    replacement: string;
    caseSensitive: boolean;
    scope: "chapter" | "book";
    matchIndex?: number;
  }) {
    const chaptersNow = getSearchableChapters();
    const scoped =
      request.scope === "book"
        ? chaptersNow
        : chaptersNow.filter((c) => c.isCurrent);
    const groups = searchChapters(scoped, request.query, request.caseSensitive);
    const matchCount = groups.reduce((sum, group) => sum + group.matches.length, 0);
    if (matchCount === 0) {
      onToast("没有找到可替换的内容");
      return;
    }
    if (request.scope === "chapter") {
      if (typeof request.matchIndex === "number") {
        void runReplaceOne(request.matchIndex, request.query, request.replacement, request.caseSensitive);
      } else {
        void runReplaceCurrent(request.query, request.replacement, request.caseSensitive);
      }
      return;
    }
    setBulkConfirm({
      kind: "replace",
      query: request.query,
      replacement: request.replacement,
      caseSensitive: request.caseSensitive,
      chapterCount: groups.length,
      matchCount,
    });
  }

  async function runReplaceCurrent(query: string, replacement: string, caseSensitive: boolean) {
    if (!editorRef.current) return;
    const matchCount = editorRef.current.countMatches(query, caseSensitive);
    if (matchCount === 0) {
      onToast("没有找到可替换的内容");
      return;
    }
    const beforeHtml = editorRef.current.getHtml();
    await trySaveSnapshot(
      activeChapterId ?? "",
      titleInput.trim() || activeChapter?.title || "",
      beforeHtml,
      "替换前",
    );
    const count = editorRef.current.replaceAll(query, replacement, caseSensitive) ?? 0;
    if (count === 0) {
      onToast("没有找到可替换的内容");
      return;
    }
    setToolsOpen(false);
    const ok = await flushSave();
    onToast(ok ? `已替换 ${count} 处` : `已替换 ${count} 处，但保存失败，请稍后重试`);
  }

  async function runReplaceOne(
    matchIndex: number,
    query: string,
    replacement: string,
    caseSensitive: boolean,
  ) {
    if (!editorRef.current) return;
    const before = editorRef.current.countMatches(query, caseSensitive);
    if (before === 0) {
      onToast("没有找到可替换的内容");
      return;
    }
    const beforeHtml = editorRef.current.getHtml();
    // 逐处替换同样保留替换前快照，但只在第一次替换时留一份，避免连点产生大量重复快照。
    const snapshotKey = `${activeChapterId ?? ""}|${query}|${replacement}`;
    if (lastReplaceSnapshotRef.current !== snapshotKey) {
      await trySaveSnapshot(
        activeChapterId ?? "",
        titleInput.trim() || activeChapter?.title || "",
        beforeHtml,
        "逐处替换前",
      );
      lastReplaceSnapshotRef.current = snapshotKey;
      window.setTimeout(() => {
        if (lastReplaceSnapshotRef.current === snapshotKey) lastReplaceSnapshotRef.current = null;
      }, 60_000);
    }
    const safeIndex = Math.max(0, Math.min(matchIndex, before - 1));
    const count = editorRef.current.replaceOne(query, replacement, caseSensitive, safeIndex) ?? 0;
    if (count === 0) {
      onToast("没有找到可替换的内容");
      return;
    }
    const remaining = editorRef.current.countMatches(query, caseSensitive);
    const ok = await flushSave();
    onToast(
      ok
        ? remaining > 0
          ? `已替换 1 处，本章还剩 ${remaining} 处，可继续逐处处理`
          : "已替换最后 1 处，本章无剩余匹配"
        : "已替换 1 处，但保存失败，请稍后重试",
    );
  }

  async function runReplaceAll(confirm: Extract<BulkConfirm, { kind: "replace" }>) {
    if (bulkBusy) return;
    setBulkBusy(true);
    try {
      const activeId = activeChapterId;
      const activeBeforeHtml = activeId && editorRef.current ? editorRef.current.getHtml() : "";
      const activeHasMatch =
        activeId && editorRef.current
          ? editorRef.current.countMatches(confirm.query, confirm.caseSensitive) > 0
          : false;
      if (activeId && activeHasMatch) {
        await trySaveSnapshot(
          activeId,
          titleInput.trim() || activeChapter?.title || "",
          activeBeforeHtml,
          "全书替换前",
        );
      }
      const currentCount =
        activeId && activeHasMatch
          ? editorRef.current?.replaceAll(
              confirm.query,
              confirm.replacement,
              confirm.caseSensitive,
            ) ?? 0
          : 0;
      const now = Date.now();
      const updates: Chapter[] = [];
      let total = currentCount;
      let changedChapters = currentCount > 0 ? 1 : 0;

      for (const ch of chaptersRef.current) {
        if (ch.id === activeId) continue;
        const res = replaceInHtml(
          ch.content,
          confirm.query,
          confirm.replacement,
          confirm.caseSensitive,
        );
        if (res.count === 0) continue;
        updates.push({
          ...ch,
          content: res.html,
          plainText: res.plainText,
          wordCount: res.wordCount,
          updatedAt: now,
        });
        total += res.count;
        changedChapters += 1;
      }

      if (updates.length) {
        await Promise.all(
          updates.map((u) => trySaveSnapshot(u.id, u.title, u.content, "全书替换前")),
        );
        await saveChapterContentsBatch(
          workId,
          updates.map((u) => ({
            id: u.id,
            content: u.content,
            plainText: u.plainText,
            wordCount: u.wordCount,
            updatedAt: u.updatedAt,
          })),
        );
        const updateMap = new Map(updates.map((u) => [u.id, u]));
        updateChapters((prev) => prev.map((c) => updateMap.get(c.id) ?? c));
        setWork((prev) => (prev ? { ...prev, updatedAt: now } : prev));
      }

      let savedCurrent = true;
      if (currentCount > 0) {
        savedCurrent = await flushSave();
      }
      setBulkConfirm(null);
      setToolsOpen(false);
      onToast(
        savedCurrent
          ? `已替换 ${total} 处，涉及 ${changedChapters} 章`
          : `已替换 ${total} 处，但当前章保存失败，请稍后重试`,
      );
    } catch (err) {
      console.error("replace all failed", err);
      onToast("全书替换保存失败，请重试");
    } finally {
      setBulkBusy(false);
    }
  }

  async function handleRestoreSnapshot(snapshot: ChapterSnapshot): Promise<boolean> {
    if (!activeChapterId || !editorRef.current) {
      onToast("当前没有打开的章节");
      return false;
    }
    const savedBefore = await saveCurrentSnapshot("恢复快照前");
    if (!savedBefore) {
      onToast("保存当前版本失败，暂未恢复快照");
      return false;
    }
    const ok = editorRef.current.replaceContent(snapshot.content);
    if (!ok) {
      onToast("快照内容为空，无法恢复");
      return false;
    }
    const saved = await flushSave();
    if (!saved) {
      onToast("已恢复快照，但保存失败，请稍后重试");
      return false;
    }
    return true;
  }

  function handleSearchJump(request: SearchJumpRequest) {
    const jumpId = ++searchJumpSeqRef.current;
    setToolsOpen(false);
    if (request.chapterId === activeChapterId) {
      setSearchJump({
        id: jumpId,
        chapterId: request.chapterId,
        query: request.query,
        caseSensitive: request.caseSensitive,
        matchIndex: request.matchIndex,
      });
      return;
    }
    const jump = async () => {
      const ok = await flushSave();
      if (!ok) return;
      const target = chaptersRef.current.find((c) => c.id === request.chapterId);
      if (!target) return;
      activateChapter(target);
      void setLastChapter(workId, target.id).catch((err) => console.error(err));
      setSearchJump({
        id: jumpId,
        chapterId: request.chapterId,
        query: request.query,
        caseSensitive: request.caseSensitive,
        matchIndex: request.matchIndex,
      });
    };
    void jump();
  }

  if (loading) {
    return (
      <div className="workspace">
        <header className="ws-top">
          <button className="ws-back" onClick={handleBack} aria-label="返回书架" title="返回书架">
            <span className="ws-back-chevron" aria-hidden="true">‹</span>
          </button>
          <span className="ws-work-title" />
        </header>
        <div className="ws-state">正在打开作品…</div>
      </div>
    );
  }

  if (error || !work) {
    return (
      <div className="workspace">
        <header className="ws-top">
          <button className="ws-back" onClick={onBack} aria-label="返回书架" title="返回书架">
            <span className="ws-back-chevron" aria-hidden="true">‹</span>
          </button>
          <span className="ws-work-title" />
        </header>
        <div className="ws-state">
          <p>{error || "打不开这部作品"}</p>
          <button className="ghost" onClick={onBack}>
            返回书架
          </button>
        </div>
      </div>
    );
  }

  const activeChapter = activeChapterId
    ? chapters.find((c) => c.id === activeChapterId) ?? null
    : null;

  const saveLabel =
    saveState === "saving"
      ? "保存中…"
      : saveState === "dirty"
        ? "待保存"
        : saveState === "error"
          ? "保存失败"
          : savedAt
            ? `已保存 ${formatClock(savedAt)}`
            : "已保存";

  const sidebarPanel: "write" | "toc" | "center" | "creation" | "tool" | "inspiration" =
    quickInspOpen
      ? "inspiration"
      : tocOpen
        ? "toc"
        : assetsOpen
          ? "center"
          : toolsOpen
            ? toolEntry.view === "creation"
              ? "creation"
              : "tool"
            : "write";

  function countChapterForeshadowings(chapterId: string): number {
    return foreshadowings.filter(
      (item) =>
        item.status !== "abandoned" &&
        (item.plantChapterId === chapterId ||
          item.plannedResolveChapterId === chapterId ||
          item.resolveChapterId === chapterId),
    ).length;
  }

  const pendingForeshadowCount = foreshadowings.filter((item) => item.status === "planted").length;
  const activeChapterForeshadowCount = activeChapterId
    ? countChapterForeshadowings(activeChapterId)
    : 0;

  const chapterHeader = (
    <div className="chapter-head">
      <input
        className="chapter-title-input"
        value={titleInput}
        onChange={(e) => handleTitleChange(e.target.value)}
        onBlur={handleTitleBlur}
        placeholder="章节标题"
        aria-label="章节标题"
      />
      <div className="chapter-meta">
        <span className={`save-indicator ${saveState}`}>
          <span className="dot" />
          {saveLabel}
        </span>
        <span className="meta-dot">·</span>
        <span className="chapter-goal">
          <button
            type="button"
            className={`chapter-goal-btn${chapterGoal && liveWords >= chapterGoal ? " done" : ""}`}
            onClick={() => {
              setGoalDraft(chapterGoal ? String(chapterGoal) : "");
              setGoalOpen((open) => !open);
            }}
            title="设置本章字数目标"
          >
            {formatWords(liveWords)}
            {chapterGoal ? ` / ${formatWords(chapterGoal)}` : ""}
          </button>
          {goalOpen ? (
            <span className="chapter-goal-pop">
              <input
                type="number"
                inputMode="numeric"
                min={1}
                placeholder="目标字数"
                value={goalDraft}
                onChange={(e) => setGoalDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") commitChapterGoal();
                  if (e.key === "Escape") setGoalOpen(false);
                }}
              />
              <button type="button" className="model-mini-btn accent" onClick={commitChapterGoal}>
                确定
              </button>
              {chapterGoal ? (
                <button type="button" className="model-mini-btn" onClick={clearChapterGoal}>
                  清除
                </button>
              ) : null}
            </span>
          ) : null}
        </span>
        <span className="meta-dot">·</span>
        <span className="meta-genres">{work.genres.join(" / ")}</span>
        {activeChapterId ? (
          <button
            type="button"
            className="chapter-fs-link"
            onClick={() => openForeshadowing(activeChapterId)}
            title="打开伏笔管理：查看或记录本章埋设与回收的伏笔"
          >
            <span className="chapter-fs-mark" aria-hidden="true" />
            伏笔{activeChapterForeshadowCount > 0 ? ` ${activeChapterForeshadowCount}` : ""}
          </button>
        ) : null}
        <button
          type="button"
          className="chapter-focus-btn"
          onClick={toggleFocusMode}
          title="专注模式：隐藏侧栏与格式工具栏（Ctrl+Shift+F）"
        >
          {typography.focusMode ? "退出专注" : "专注"}
        </button>
      </div>
      {chapterGoal ? (
        <div className="chapter-goal-bar" aria-hidden="true">
          <i style={{ width: `${Math.min(100, Math.round((liveWords / chapterGoal) * 100))}%` }} />
        </div>
      ) : null}
    </div>
  );

  return (
    <div
      className={`workspace with-sidebar${sidebarCollapsed ? " sidebar-collapsed" : ""}`}
      data-focus={typography.focusMode ? "true" : undefined}
    >
      <WorkspaceSidebar
        workTitle={work.title}
        chapterCount={chapters.length}
        foreshadowingPendingCount={pendingForeshadowCount}
        saveState={saveState}
        saveLabel={saveLabel}
        theme={theme}
        activePanel={sidebarPanel}
        activeCreationMode={toolEntry.mode ?? null}
        activeToolView={toolEntry.view}
        collapsible={canCollapseSidebar}
        collapsed={sidebarCollapsed}
        rail={sidebarRail}
        onToggleCollapse={onToggleSidebarCollapsed}
        onBackToShelf={() => {
          guardEditorPages(() => {
            if (blockToolsBusy()) return;
            void handleBack();
          });
        }}
        onRenameWork={promptRenameWork}
        onOpenWrite={() => {
          guardEditorPages(() => {
            if (blockToolsBusy()) return;
            setTitleBubble(false);
            closeToc();
            setToolsOpen(false);
            setAssetsOpen(false);
            setQuickInspOpen(false);
          });
        }}
        onToggleToc={() => {
          guardEditorPages(() => {
            if (blockToolsBusy()) return;
            setTitleBubble(false);
            setToolsOpen(false);
            setAssetsOpen(false);
            setQuickInspOpen(false);
            if (tocOpen) closeToc();
            else void openToc();
          });
        }}
        onOpenCenter={() => {
          guardEditorPages(() => {
            if (blockToolsBusy()) return;
            setTitleBubble(false);
            closeToc();
            setToolsOpen(false);
            setQuickInspOpen(false);
            if (assetsOpen) return;
            setCenterInitial(null);
            setAssetsOpen(true);
          });
        }}
        onOpenCreation={(mode) => guardEditorPages(() => openToolsEntry("creation", mode))}
        onOpenTool={(view) => guardEditorPages(() => openToolsEntry(view))}
        onQuickInspiration={() => {
          if (quickInspOpen) return;
          guardEditorPages(() => {
            if (blockToolsBusy()) return;
            setTitleBubble(false);
            closeToc();
            setToolsOpen(false);
            setAssetsOpen(false);
            setQuickInspOpen(true);
          });
        }}
        onOpenSettings={() => guardEditorPages(() => void handleOpenSettings())}
        onToggleTheme={() => onThemeChange(theme === "dark" ? "light" : "dark")}
      />
      <div className="ws-main">
      <header className="ws-top">
        <button
          className="ws-back"
          onClick={() => void handleBack()}
          disabled={leaving}
          aria-label={leaving ? "正在保存" : "返回书架"}
          title={leaving ? "正在保存" : "返回书架"}
          aria-busy={leaving}
        >
          {leaving ? (
            <span className="ws-back-spinner" aria-hidden="true" />
          ) : (
            <span className="ws-back-chevron" aria-hidden="true">‹</span>
          )}
        </button>
        <button
          type="button"
          className="ws-work-title"
          onClick={() => setTitleBubble((v) => !v)}
          title={work.title}
          aria-label={`书名：${work.title}，点击查看完整书名`}
          aria-expanded={titleBubble}
        >
          <span>{work.title}</span>
        </button>
        <div className="ws-top-actions" role="group" aria-label="作品功能">
          <button
            className="ws-toc-btn"
            onClick={() => {
              setTitleBubble(false);
              setCenterInitial(null);
              setAssetsOpen(true);
            }}
          >
            作品
          </button>
          <button className="ws-toc-btn" onClick={() => void openToc()}>
            目录
          </button>
          <button className="ws-toc-btn" onClick={openTools}>
            工具
          </button>
        </div>
        {titleBubble ? (
          <div className="ws-title-bubble" role="status">
            <span ref={titleBubbleTextRef}>{work.title}</span>
          </div>
        ) : null}
      </header>

      {activeChapter ? (
        <ChapterEditor
          key={activeChapter.id}
          ref={editorRef}
          header={chapterHeader}
          initialContent={activeChapter.content}
          memoryKey={activeChapter.id}
          onChange={handleEditorChange}
          workTitle={work.title}
          chapterTitle={titleInput || activeChapter.title}
          workAssets={assets}
          onToast={onToast}
          onBeforeOverwrite={() => {
            void saveCurrentSnapshot("AI 改写前");
          }}
          searchJump={
            searchJump && searchJump.chapterId === activeChapter.id ? searchJump : null
          }
          onSearchJumpConsumed={() => setSearchJump(null)}
          suspended={toolsOpen || assetsOpen || tocOpen || quickInspOpen}
        />
      ) : (
        <div className="ws-state">
          <p>这部作品还没有章节</p>
          <button className="primary" onClick={() => void createFirstChapter()}>
            写第一章
          </button>
        </div>
      )}

      {tocOpen ? (
        <div className="overlay toc-overlay" onClick={closeToc}>
          <div
            ref={tocSheetRef}
            className={`sheet toc-sheet${tocDragging ? " dragging" : ""}`}
            style={{ transform: `translateY(${tocDragY}px)` }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="sheet-handle" />
            <div className="toc-head">
              <h2>目录</h2>
              <button className="ghost" onClick={closeToc}>
                完成
              </button>
            </div>
            <button
              type="button"
              className="toc-quick-insp"
              onClick={() => {
                closeToc();
                setQuickInspOpen(true);
              }}
            >
              <span>✦ 记灵感</span>
              <em>忽然想到的片段先记下来，不用决定放哪一章</em>
            </button>
            <div className="toc-list">
              {volumes.map((vol, volIndex) => {
                const list = chapters
                  .filter((c) => c.volumeId === vol.id)
                  .sort((a, b) => a.sortOrder - b.sortOrder || a.createdAt - b.createdAt);
                return (
                  <section className="toc-volume" key={vol.id}>
                    <div className="toc-volume-head">
                      <div className="toc-volume-name">
                        <span className="toc-vol-title">{vol.title}</span>
                        <span className="toc-vol-meta">{list.length} 章</span>
                      </div>
                      <div className="toc-volume-actions">
                        <button
                          type="button"
                          className="mini-btn toc-vol-arrow"
                          aria-label={`上移${vol.title}`}
                          disabled={structureBusy || volIndex === 0}
                          onClick={() => void handleMoveVolume(vol.id, "up")}
                        >
                          ↑
                        </button>
                        <button
                          type="button"
                          className="mini-btn toc-vol-arrow"
                          aria-label={`下移${vol.title}`}
                          disabled={structureBusy || volIndex === volumes.length - 1}
                          onClick={() => void handleMoveVolume(vol.id, "down")}
                        >
                          ↓
                        </button>
                        <button
                          type="button"
                          className="mini-btn"
                          disabled={structureBusy}
                          onClick={() => promptRenameVolume(vol)}
                        >
                          改名
                        </button>
                        <button
                          type="button"
                          className="mini-btn accent"
                          disabled={structureBusy}
                          onClick={() => promptAddChapter(vol)}
                        >
                          ＋ 章节
                        </button>
                      </div>
                    </div>
                    {list.length === 0 ? (
                      <p className="toc-empty">还没有章节，点「＋ 章节」开始写</p>
                    ) : (
                      list.map((c, chapterIndex) => {
                        const expanded = tocExpandedId === c.id;
                        const isFirst = chapterIndex === 0;
                        const isLast = chapterIndex === list.length - 1;
                        return (
                          <div className="toc-chapter-wrap" key={c.id}>
                            <div
                              className={`toc-chapter ${c.id === activeChapterId ? "on" : ""}${expanded ? " expanded" : ""}`}
                            >
                              <button
                                type="button"
                                className="toc-chapter-main"
                                onClick={() => void selectChapter(c.id)}
                              >
                                <span className="toc-ch-title">{c.title}</span>
                                <span className="toc-ch-words">{c.wordCount} 字</span>
                              </button>
                              <button
                                type="button"
                                className={`toc-more${expanded ? " open" : ""}`}
                                aria-label={`整理${c.title}`}
                                aria-expanded={expanded}
                                onClick={() => setTocExpandedId(expanded ? null : c.id)}
                              >
                                ⋯
                              </button>
                              <button
                                type="button"
                                className="toc-del"
                                aria-label={`删除${c.title}`}
                                onClick={() => setDeleteTarget(c)}
                              >
                                ×
                              </button>
                            </div>
                            {expanded ? (
                              <div className="toc-chapter-manage">
                                <div className="toc-move-row">
                                  <button
                                    type="button"
                                    className="mini-btn"
                                    disabled={structureBusy || isFirst}
                                    onClick={() => void handleMoveChapter(c.id, "up")}
                                  >
                                    ↑ 上移
                                  </button>
                                  <button
                                    type="button"
                                    className="mini-btn"
                                    disabled={structureBusy || isLast}
                                    onClick={() => void handleMoveChapter(c.id, "down")}
                                  >
                                    ↓ 下移
                                  </button>
                                </div>
                                <label className="toc-move-vol">
                                  <span>移到</span>
                                  <select
                                    value={c.volumeId}
                                    disabled={structureBusy || volumes.length <= 1}
                                    onChange={(e) =>
                                      void handleMoveChapterToVolume(c.id, e.target.value)
                                    }
                                  >
                                    {volumes.map((v) => (
                                      <option key={v.id} value={v.id}>
                                        {v.title}
                                      </option>
                                    ))}
                                  </select>
                                </label>
                                <button
                                  type="button"
                                  className="mini-btn toc-fs-btn"
                                  onClick={() => openForeshadowing(c.id)}
                                  title="打开伏笔管理，查看或记录本章伏笔"
                                >
                                  本章伏笔
                                  {countChapterForeshadowings(c.id) > 0
                                    ? `（${countChapterForeshadowings(c.id)}）`
                                    : ""}
                                </button>
                              </div>
                            ) : null}
                          </div>
                        );
                      })
                    )}
                  </section>
                );
              })}
              <button
                type="button"
                className="toc-add-volume"
                onClick={promptAddVolume}
              >
                ＋ 新建卷
              </button>
              <button
                type="button"
                className="toc-delete-work"
                onClick={() => setDeleteWorkConfirm(true)}
              >
                删除这部作品
              </button>
            </div>
          </div>
        </div>
      ) : null}

      <ToolsSheet
        open={toolsOpen}
        presentation={wideSidebar ? "page" : "sheet"}
        initialView={toolEntry.view}
        initialCreationMode={toolEntry.mode}
        busy={bulkBusy}
        onWorkingChange={setToolBusy}
        workId={workId}
        workTitle={work?.title ?? ""}
        workIntro={work?.intro ?? ""}
        genres={work?.genres ?? []}
        assets={assets}
        outlineNodes={outlineNodes}
        inspirations={inspirations}
        foreshadowings={foreshadowings}
        chapterCount={chapters.length}
        activeChapterId={activeChapterId}
        activeChapterTitle={titleInput.trim() || activeChapter?.title || ""}
        getChapters={getSearchableChapters}
        getCreationChapters={getCreationChapters}
        getChapterCatalog={getChapterCatalog}
        getCurrentHtml={getCurrentEditorHtml}
        onClose={() => setToolsOpen(false)}
        onViewChange={(view, mode) => setToolEntry(mode ? { view, mode } : { view })}
        onToast={onToast}
        onJump={handleSearchJump}
        onTypesetCurrent={runTypesetCurrent}
        onRequestTypesetAll={() =>
          setBulkConfirm({ kind: "typeset", chapterCount: chaptersRef.current.length })
        }
        onRequestReplace={handleReplaceRequest}
        onApplyChapter={handleApplyCreation}
        onSaveOutline={handleSaveCreationOutline}
        onAddAsset={handleAddCreationAsset}
        onRestoreSnapshot={handleRestoreSnapshot}
      />

      {assetsOpen ? (
        <WorkCenterSheet
          key={
            centerInitial
              ? `${centerInitial.tab}-${centerInitial.inspoGlobal ? "global" : "work"}-${centerInitial.foreshadowChapterId ?? ""}-${centerInitial.foreshadowFocusId ?? ""}`
              : "default"
          }
          presentation={wideSidebar ? "page" : "sheet"}
          initialTab={centerInitial?.tab}
          initialInspoGlobal={centerInitial?.inspoGlobal}
          initialForeshadowChapterId={centerInitial?.foreshadowChapterId ?? null}
          initialForeshadowFocusId={centerInitial?.foreshadowFocusId ?? null}
          workId={workId}
          workTitle={work?.title ?? ""}
          workIntro={work?.intro ?? ""}
          assets={assets}
          onAssetsChange={setAssets}
          outlineNodes={outlineNodes}
          onOutlineNodesChange={setOutlineNodes}
          volumes={volumes}
          chapters={chapters}
          activeChapterId={activeChapterId}
          foreshadowings={foreshadowings}
          onSaveForeshadowing={handleSaveForeshadowing}
          onDeleteForeshadowing={handleDeleteForeshadowing}
          inspirationCount={inspirations.length}
          onInspirationsChanged={reloadInspirations}
          onOpenChapter={handleOpenChapterFromWorkCenter}
          onCreateChapterFromOutline={handleCreateChapterFromOutline}
          onOpenForeshadowing={(chapterId) => openForeshadowing(chapterId)}
          onAppendToChapter={handleAppendInspiration}
          onClose={() => {
            setAssetsOpen(false);
            setCenterInitial(null);
          }}
          onToast={onToast}
        />
      ) : null}

      {quickInspOpen ? (
        <InspirationCreatePage
          workId={workId}
          workTitle={work?.title ?? ""}
          outlineNodes={outlineNodes}
          onClose={() => setQuickInspOpen(false)}
          onSaved={(saved) => {
            if (saved.workId === workId) {
              setInspirations((prev) => [saved, ...prev.filter((it) => it.id !== saved.id)]);
            }
          }}
          onToast={onToast}
        />
      ) : null}

      {prompt ? <PromptDialog state={prompt} onClose={() => setPrompt(null)} /> : null}

      {bulkConfirm ? (
        <ConfirmDialog
          title={bulkConfirm.kind === "typeset" ? "应用到全书" : "全书替换"}
          message={
            bulkConfirm.kind === "typeset"
              ? `确定对全书 ${bulkConfirm.chapterCount} 章统一排版吗？普通正文段落会改为首行缩进 2 字符、段后间距 1 行，并清理空段落和段首手打空格。当前章可以撤销；其他章节批量修改后无法用编辑器撤销，但修改前会自动保存历史快照，可在「工具 → 历史快照」恢复。`
              : `确定在全书替换吗？将在 ${bulkConfirm.chapterCount} 章中替换 ${bulkConfirm.matchCount} 处「${bulkConfirm.query}」${bulkConfirm.replacement ? `为「${bulkConfirm.replacement}」` : "（删除）"}。当前章可以撤销；其他章节批量修改后无法用编辑器撤销，但修改前会自动保存历史快照，可在「工具 → 历史快照」恢复。`
          }
          confirmText={bulkConfirm.kind === "typeset" ? "应用到全书" : "确认替换"}
          busyText="处理中…"
          busy={bulkBusy}
          onCancel={() => {
            if (!bulkBusy) setBulkConfirm(null);
          }}
          onConfirm={() => {
            if (bulkConfirm.kind === "typeset") void runTypesetAll();
            else void runReplaceAll(bulkConfirm);
          }}
        />
      ) : null}

      {deleteTarget ? (
        <ConfirmDialog
          title="删除章节"
          message={`确定删除「${deleteTarget.title}」吗？章节会移入回收站保留 30 天，期间可在「设置 → 回收站」恢复。`}
          confirmText="删除"
          busy={deleting}
          onCancel={() => setDeleteTarget(null)}
          onConfirm={() => void confirmDeleteChapter()}
        />
      ) : null}

      {deleteWorkConfirm ? (
        <ConfirmDialog
          title="删除作品"
          message={`确定删除《${work.title}》吗？作品、分卷和章节会一起移入回收站保留 30 天，期间可在「设置 → 回收站」恢复；这本书的专属灵感会回到全局灵感库保留。`}
          confirmText="删除作品"
          busy={deletingWork}
          onCancel={() => setDeleteWorkConfirm(false)}
          onConfirm={() => void confirmDeleteWork()}
        />
      ) : null}
      </div>
    </div>
  );
}