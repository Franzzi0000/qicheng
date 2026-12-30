import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FocusEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { invoke } from "@tauri-apps/api/core";
import Workspace from "./Workspace";
import Settings from "./Settings";
import { ShelfSidebar } from "./AppSidebar";
import { guardEditorPages } from "./EditorPageShell";
import GlobalInspirationSheet from "./GlobalInspirationSheet";
import GlobalSearchSheet from "./GlobalSearchSheet";
import Toast from "./Toast";
import ConfirmDialog from "./ConfirmDialog";
import CoverEditorDialog from "./CoverEditorDialog";
import { useSwipeDismiss } from "./useSwipeDismiss";
import { useAndroidBack } from "./backNav";
import { applyTheme, loadSidebarCollapsed, loadTheme, saveSidebarCollapsed, saveTheme, type Theme } from "./preferences";
import { useCanCollapseSidebar, useWideSidebar } from "./useWideLayout";
import {
  createWork,
  deleteWork,
  initDatabase,
  listWorks,
  renameWork,
  updateWorkCover,
  saveInspiration,
  setLastChapter,
  type GlobalSearchResult,
  type InspirationRecord,
  type Work,
} from "./db";
import type { WorkCenterTab } from "./WorkCenterSheet";
import { runRollingBackup } from "./backup";
import "./App.css";

const QUICK_GENRES = ["玄幻", "仙侠", "都市", "科幻", "悬疑", "言情"];
const SHELF_LONG_PRESS_MS = 480;
const SHELF_LONG_PRESS_MOVE_PX = 10;
const ALL_GENRES = [
  "玄幻",
  "仙侠",
  "奇幻",
  "科幻",
  "都市",
  "现实",
  "悬疑",
  "推理",
  "历史",
  "军事",
  "言情",
  "古言",
  "青春",
  "校园",
  "游戏",
  "体育",
  "灵异",
  "恐怖",
  "末世",
  "无限流",
  "轻小说",
  "同人",
  "短篇",
  "其他",
];

function parseCustomGenres(raw: string): string[] {
  return raw
    .split(/[，,、;；\n]/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function formatWords(n: number): string {
  if (n >= 10000) return `${(n / 10000).toFixed(1)} 万字`;
  return `${n} 字`;
}

function formatTime(ts: number): string {
  const d = new Date(ts);
  const pad = (x: number) => String(x).padStart(2, "0");
  return `${d.getMonth() + 1}月${d.getDate()}日 ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** 同一部作品的封面配色保持稳定，同时让书架上的书封有自然区分。 */
function coverTone(seed: string): number {
  let hash = 2166136261;
  for (let i = 0; i < seed.length; i += 1) {
    hash ^= seed.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0) % 5;
}

/** 输入法弹起时 visualViewport 会缩小；算出被键盘占住的高度（px）。 */
function useKeyboardInset(active: boolean): number {
  const [inset, setInset] = useState(0);

  useEffect(() => {
    if (!active) {
      setInset(0);
      return;
    }
    const vv = window.visualViewport;
    if (!vv) return;
    let raf = 0;
    const update = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        const hidden = window.innerHeight - vv.height - vv.offsetTop;
        setInset(hidden > 80 ? Math.round(hidden) : 0);
      });
    };
    vv.addEventListener("resize", update);
    vv.addEventListener("scroll", update);
    window.addEventListener("resize", update);
    update();
    return () => {
      cancelAnimationFrame(raf);
      vv.removeEventListener("resize", update);
      vv.removeEventListener("scroll", update);
      window.removeEventListener("resize", update);
    };
  }, [active]);

  return inset;
}

function keepFieldVisible(e: FocusEvent<HTMLInputElement | HTMLTextAreaElement>) {
  const el = e.currentTarget;
  window.setTimeout(() => {
    el.scrollIntoView({ block: "center", behavior: "smooth" });
  }, 300);
}

function RenameWorkDialog({
  initialValue,
  busy,
  onCancel,
  onSubmit,
}: {
  initialValue: string;
  busy: boolean;
  onCancel: () => void;
  onSubmit: (value: string) => void;
}) {
  const [value, setValue] = useState(initialValue);
  const trimmed = value.trim();

  function submit() {
    if (!trimmed || busy) return;
    onSubmit(trimmed);
  }

  return (
    <div className="dialog-overlay" onClick={busy ? undefined : onCancel}>
      <div
        className="dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="rename-work-title"
        onClick={(e) => e.stopPropagation()}
      >
        <h3 id="rename-work-title">重命名作品</h3>
        <label>
          <span>作品名</span>
          <input
            autoFocus
            value={value}
            disabled={busy}
            onChange={(e) => setValue(e.target.value)}
            placeholder="输入新的作品名"
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                submit();
              } else if (e.key === "Escape" && !busy) {
                e.preventDefault();
                onCancel();
              }
            }}
          />
        </label>
        <div className="dialog-actions">
          <button type="button" className="ghost" disabled={busy} onClick={onCancel}>
            取消
          </button>
          <button type="button" className="primary" disabled={busy || !trimmed} onClick={submit}>
            {busy ? "保存中…" : "保存"}
          </button>
        </div>
      </div>
    </div>
  );
}

export default function App() {
  const [works, setWorks] = useState<Work[]>([]);
  const [dbLoading, setDbLoading] = useState(true);
  const [dbError, setDbError] = useState("");
  const [sheetOpen, setSheetOpen] = useState(false);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [inspOpen, setInspOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [shelfManaging, setShelfManaging] = useState(false);
  const [selectedWorkIds, setSelectedWorkIds] = useState<Set<string>>(() => new Set());
  const [batchDeleteOpen, setBatchDeleteOpen] = useState(false);
  const [batchDeleting, setBatchDeleting] = useState(false);
  const [shelfMenu, setShelfMenu] = useState<{ workId: string; x: number; y: number } | null>(null);
  const [renameTarget, setRenameTarget] = useState<Work | null>(null);
  const [coverTargetId, setCoverTargetId] = useState<string | null>(null);
  const [renameBusy, setRenameBusy] = useState(false);
  const [pendingCenter, setPendingCenter] = useState<{
    workId: string;
    tab: WorkCenterTab;
    inspoGlobal?: boolean;
  } | null>(null);
  const [pendingForeshadow, setPendingForeshadow] = useState<{
    workId: string;
    chapterId: string | null;
    itemId: string | null;
  } | null>(null);
  const [pendingInspiration, setPendingInspiration] = useState<InspirationRecord | null>(null);
  const [theme, setTheme] = useState<Theme>(() => loadTheme());
  const [sidebarCollapsedPref, setSidebarCollapsedPref] = useState<boolean>(() => loadSidebarCollapsed());
  const wideSidebar = useWideSidebar();
  const canCollapseSidebar = useCanCollapseSidebar();
  const sidebarCollapsed = canCollapseSidebar && sidebarCollapsedPref;
  const sidebarRail = !canCollapseSidebar || sidebarCollapsed;
  const [title, setTitle] = useState("");
  const [intro, setIntro] = useState("");
  const [genres, setGenres] = useState<string[]>([]);
  const [customGenre, setCustomGenre] = useState("");
  const [genreExpanded, setGenreExpanded] = useState(false);
  const [creating, setCreating] = useState(false);
  const [bridge, setBridge] = useState<"loading" | "ok" | "fail">("loading");
  const [bridgeMsg, setBridgeMsg] = useState("");
  const [toast, setToast] = useState<{ id: number; message: string } | null>(null);
  const toastSeqRef = useRef(0);
  const longPressRef = useRef<{
    id: string;
    x: number;
    y: number;
    pointerId: number;
    timer: number;
  } | null>(null);
  const suppressWorkClickRef = useRef<string | null>(null);
  const suppressClickTimerRef = useRef<number | null>(null);
  const sheetRef = useRef<HTMLDivElement | null>(null);
  const { dragY, dragging } = useSwipeDismiss(sheetRef, sheetOpen, closeSheet);

  const keyboardInset = useKeyboardInset(sheetOpen);

  const showToast = useCallback((msg: string) => {
    toastSeqRef.current += 1;
    setToast({ id: toastSeqRef.current, message: msg });
  }, []);

  const refreshWorks = useCallback(() => {
    listWorks()
      .then(setWorks)
      .catch((err) => console.error("refresh works failed", err));
  }, []);

  const closeSettings = useCallback(() => {
    setSettingsOpen(false);
    refreshWorks();
  }, [refreshWorks]);

  const loadAll = useCallback(async () => {
    setDbLoading(true);
    setDbError("");
    try {
      await initDatabase();
      const list = await listWorks();
      setWorks(list);
    } catch (err) {
      console.error("database init failed", err);
      setDbError("本地数据库初始化失败，请重试");
    } finally {
      setDbLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  useEffect(() => {
    applyTheme(theme);
    saveTheme(theme);
  }, [theme]);

  useEffect(() => {
    saveSidebarCollapsed(sidebarCollapsedPref);
  }, [sidebarCollapsedPref]);

  useEffect(
    () => () => {
      if (longPressRef.current) window.clearTimeout(longPressRef.current.timer);
      if (suppressClickTimerRef.current) window.clearTimeout(suppressClickTimerRef.current);
    },
    [],
  );

  useAndroidBack(() => {
    if (inspOpen) {
      setInspOpen(false);
      return true;
    }
    if (searchOpen) {
      setSearchOpen(false);
      return true;
    }
    if (sheetOpen) {
      closeSheet();
      return true;
    }
    if (coverTargetId) {
      setCoverTargetId(null);
      return true;
    }
    if (renameTarget) {
      if (!renameBusy) setRenameTarget(null);
      return true;
    }
    if (batchDeleteOpen) {
      if (!batchDeleting) setBatchDeleteOpen(false);
      return true;
    }
    if (shelfManaging) {
      if (!batchDeleting) exitShelfManage();
      return true;
    }
    if (settingsOpen) {
      closeSettings();
      return true;
    }
    return false;
  });

  useEffect(() => {
    invoke<string>("greet", { name: "安卓端" })
      .then((msg) => {
        setBridge("ok");
        setBridgeMsg(msg);
      })
      .catch(() => setBridge("fail"));
  }, []);

  // 键盘弹出 / 视口变化时，把正在输入的控件滚到可见区域
  useEffect(() => {
    if (!sheetOpen) return;
    const vv = window.visualViewport;
    const onResize = () => {
      const el = document.activeElement as HTMLElement | null;
      if (el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA")) {
        window.setTimeout(() => {
          el.scrollIntoView({ block: "center", behavior: "smooth" });
        }, 120);
      }
    };
    vv?.addEventListener("resize", onResize);
    window.addEventListener("resize", onResize);
    return () => {
      vv?.removeEventListener("resize", onResize);
      window.removeEventListener("resize", onResize);
    };
  }, [sheetOpen]);

  useEffect(() => {
    if (!shelfMenu) return;
    const close = () => setShelfMenu(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    window.addEventListener("pointerdown", close);
    window.addEventListener("keydown", onKey);
    window.addEventListener("resize", close);
    window.addEventListener("scroll", close, true);
    return () => {
      window.removeEventListener("pointerdown", close);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("resize", close);
      window.removeEventListener("scroll", close, true);
    };
  }, [shelfMenu]);

  const totalWords = useMemo(
    () => works.reduce((sum, w) => sum + w.words, 0),
    [works],
  );

  const extraSelected = useMemo(
    () => genres.filter((g) => !ALL_GENRES.includes(g)),
    [genres],
  );

  function closeSheet() {
    setPendingInspiration(null);
    setSheetOpen(false);
  }

  function openSheet() {
    setPendingInspiration(null);
    setGenreExpanded(false);
    setSheetOpen(true);
  }

  function useInspirationForNewWork(item: InspirationRecord) {
    const firstLine = item.content
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find(Boolean) ?? "";
    const suggestedTitle =
      item.title.trim() ||
      (firstLine.length > 16 ? `${firstLine.slice(0, 16)}…` : firstLine) ||
      "未命名作品";
    setTitle(suggestedTitle);
    setIntro(item.content.trim());
    setGenres([]);
    setCustomGenre("");
    setGenreExpanded(false);
    setPendingInspiration(item);
    setInspOpen(false);
    setSheetOpen(true);
  }

  function toggleGenre(g: string) {
    setGenres((prev) =>
      prev.includes(g) ? prev.filter((x) => x !== g) : [...prev, g],
    );
  }

  function addCustomGenres() {
    const parts = parseCustomGenres(customGenre);
    if (!parts.length) return;
    setGenres((prev) => {
      const next = [...prev];
      for (const p of parts) {
        if (!next.includes(p)) next.push(p);
      }
      return next;
    });
    setCustomGenre("");
  }

  async function submitCreateWork() {
    if (creating) return;
    const t = title.trim();
    if (!t) {
      showToast("先给作品起个名字");
      return;
    }
    if (!dbReady()) {
      showToast("本地数据库还没准备好");
      return;
    }
    const finalGenres = [...genres];
    for (const g of parseCustomGenres(customGenre)) {
      if (!finalGenres.includes(g)) finalGenres.push(g);
    }
    setCreating(true);
    try {
      const work = await createWork({
        title: t,
        intro: intro.trim(),
        genres: finalGenres.length ? finalGenres : ["未分类"],
      });
      setWorks((prev) => [work, ...prev]);
      if (pendingInspiration) {
        const used = { ...pendingInspiration, status: "used" as const };
        void saveInspiration(used).catch((err) => console.error("mark inspiration used failed", err));
      }
      setTitle("");
      setIntro("");
      setGenres([]);
      setCustomGenre("");
      setGenreExpanded(false);
      closeSheet();
      showToast("作品已创建（本地 SQLite 保存）");
    } catch (err) {
      console.error(err);
      showToast("创建失败，请重试");
    } finally {
      setCreating(false);
    }
  }

  function dbReady(): boolean {
    return !dbLoading && !dbError;
  }

  const handleBackToShelf = useCallback(() => {
    setPendingCenter(null);
    setActiveId(null);
    refreshWorks();
    // 退出写作页后按 24 小时间隔自动轮换备份（浏览器环境会安全跳过）
    void runRollingBackup();
  }, [refreshWorks]);

  const handleOpenSearchResult = useCallback(async (result: GlobalSearchResult) => {
    setSearchOpen(false);
    if (result.kind === "inspiration" && result.globalInspo) {
      setPendingCenter(null);
      setPendingForeshadow(null);
      setInspOpen(true);
      return;
    }
    setInspOpen(false);
    if (!result.workId) return;
    if (result.kind === "foreshadowing") {
      setPendingCenter(null);
      setPendingForeshadow({
        workId: result.workId,
        chapterId: result.foreshadowingChapterId ?? null,
        itemId: result.foreshadowingId ?? null,
      });
      setActiveId(result.workId);
      return;
    }
    setPendingForeshadow(null);
    if (result.chapterId) {
      try {
        await setLastChapter(result.workId, result.chapterId);
      } catch (err) {
        console.error("set last chapter from search failed", err);
      }
      setPendingCenter(null);
      setActiveId(result.workId);
      return;
    }
    if (result.centerTab) {
      setPendingCenter({
        workId: result.workId,
        tab: result.centerTab,
        inspoGlobal: result.globalInspo,
      });
      setActiveId(result.workId);
      return;
    }
    setPendingCenter(null);
    setActiveId(result.workId);
  }, []);

  const selectedWorks = useMemo(
    () => works.filter((w) => selectedWorkIds.has(w.id)),
    [works, selectedWorkIds],
  );
  const allWorksSelected = works.length > 0 && selectedWorks.length === works.length;

  function enterShelfManage(initialId?: string) {
    setSelectedWorkIds(initialId ? new Set([initialId]) : new Set());
    setBatchDeleteOpen(false);
    setShelfManaging(true);
  }

  function clearLongPress() {
    if (longPressRef.current) {
      window.clearTimeout(longPressRef.current.timer);
      longPressRef.current = null;
    }
  }

  function beginCardPress(e: ReactPointerEvent<HTMLElement>, id: string) {
    if (shelfManaging || batchDeleting) return;
    if (!e.isPrimary) return;
    if (e.pointerType === "mouse" && e.button !== 0) return;
    // 新的一次按下：清掉上一次长按遗留的点击抑制，避免影响正常点按
    if (suppressClickTimerRef.current) {
      window.clearTimeout(suppressClickTimerRef.current);
      suppressClickTimerRef.current = null;
    }
    suppressWorkClickRef.current = null;
    clearLongPress();
    const x = e.clientX;
    const y = e.clientY;
    const pointerId = e.pointerId;
    const timer = window.setTimeout(() => {
      const cur = longPressRef.current;
      if (!cur || cur.id !== id || cur.pointerId !== pointerId) return;
      longPressRef.current = null;
      // 松手后浏览器还会补发一次 click，需要吞掉，避免又切回作品或取消勾选
      suppressWorkClickRef.current = id;
      suppressClickTimerRef.current = window.setTimeout(() => {
        if (suppressWorkClickRef.current === id) suppressWorkClickRef.current = null;
        suppressClickTimerRef.current = null;
      }, 800);
      enterShelfManage(id);
    }, SHELF_LONG_PRESS_MS);
    longPressRef.current = { id, x, y, pointerId, timer };
  }

  function moveCardPress(e: ReactPointerEvent<HTMLElement>) {
    const cur = longPressRef.current;
    if (!cur || cur.pointerId !== e.pointerId) return;
    if (Math.hypot(e.clientX - cur.x, e.clientY - cur.y) > SHELF_LONG_PRESS_MOVE_PX) {
      clearLongPress();
    }
  }

  function endCardPress(e: ReactPointerEvent<HTMLElement>) {
    const cur = longPressRef.current;
    if (cur && cur.pointerId === e.pointerId) clearLongPress();
  }

  function exitShelfManage() {
    if (batchDeleting) return;
    setShelfManaging(false);
    setSelectedWorkIds(new Set());
    setBatchDeleteOpen(false);
    setShelfMenu(null);
  }

  function openShelfMenu(e: ReactMouseEvent, workId: string) {
    e.preventDefault();
    e.stopPropagation();
    const width = 188;
    const height = 194;
    let x = e.clientX;
    let y = e.clientY;
    if (e.type === "click" && e.currentTarget instanceof HTMLElement) {
      // 点击卡片上的「⋯」时贴在按钮下方展开；键盘触发或鼠标点击都适用
      const rect = e.currentTarget.getBoundingClientRect();
      x = rect.right - width;
      y = rect.bottom + 6;
    }
    setShelfMenu({
      workId,
      x: Math.max(8, Math.min(x, window.innerWidth - width - 8)),
      y: Math.max(8, Math.min(y, window.innerHeight - height - 8)),
    });
  }

  function requestDeleteWork(workId: string) {
    setShelfMenu(null);
    setSelectedWorkIds(new Set([workId]));
    setBatchDeleteOpen(true);
  }

  function openRenameWorkDialog(work: Work) {
    setShelfMenu(null);
    setRenameTarget(work);
  }

  function openCoverDialog(workId: string) {
    setShelfMenu(null);
    setCoverTargetId(workId);
  }

  async function saveWorkCover(workId: string, coverImage: string) {
    if (dbLoading || dbError) {
      throw new Error("本地资料库还没准备好");
    }
    await updateWorkCover(workId, coverImage);
    const now = Date.now();
    setWorks((prev) =>
      prev
        .map((w) => (w.id === workId ? { ...w, coverImage, updatedAt: now } : w))
        .sort((a, b) => b.updatedAt - a.updatedAt),
    );
    const target = works.find((w) => w.id === workId);
    showToast(
      coverImage
        ? `已更换《${target?.title ?? "作品"}》的封面`
        : `已恢复《${target?.title ?? "作品"}》的默认封面`,
    );
  }

  async function submitRenameWork(value: string) {
    if (!renameTarget || renameBusy) return;
    const next = value.trim();
    if (!next) return;
    if (next === renameTarget.title) {
      setRenameTarget(null);
      return;
    }
    if (dbLoading || dbError) {
      showToast("本地资料库还没准备好");
      return;
    }
    setRenameBusy(true);
    try {
      await renameWork(renameTarget.id, next);
      setRenameTarget(null);
      refreshWorks();
      showToast(`已重命名为《${next}》`);
    } catch (err) {
      console.error("rename work failed", err);
      showToast("重命名失败，请重试");
    } finally {
      setRenameBusy(false);
    }
  }

  function toggleWorkSelect(id: string) {
    setSelectedWorkIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function toggleSelectAllWorks() {
    if (allWorksSelected) {
      setSelectedWorkIds(new Set());
    } else {
      setSelectedWorkIds(new Set(works.map((w) => w.id)));
    }
  }

  async function confirmBatchDeleteWorks() {
    if (batchDeleting) return;
    const targets = works.filter((w) => selectedWorkIds.has(w.id));
    if (!targets.length) {
      setBatchDeleteOpen(false);
      return;
    }
    setBatchDeleting(true);
    try {
      for (const work of targets) {
        await deleteWork(work.id);
      }
      const list = await listWorks();
      setWorks(list);
      setSelectedWorkIds(new Set());
      setShelfManaging(false);
      setBatchDeleteOpen(false);
      showToast(
        targets.length === 1
          ? `已删除《${targets[0].title}》，可在 设置 → 回收站 恢复`
          : `已删除 ${targets.length} 部作品，可在 设置 → 回收站 恢复`,
      );
    } catch (err) {
      console.error("delete works failed", err);
      try {
        const list = await listWorks();
        setWorks(list);
        const alive = new Set(list.map((w) => w.id));
        setSelectedWorkIds((prev) => new Set([...prev].filter((id) => alive.has(id))));
      } catch (refreshErr) {
        console.error("refresh works after delete failure failed", refreshErr);
      }
      setBatchDeleteOpen(false);
      showToast("删除失败，请重试");
    } finally {
      setBatchDeleting(false);
    }
  }

  const toastNode = toast ? (
    <Toast
      key={toast.id}
      message={toast.message}
      onDone={() => setToast((cur) => (cur && cur.id === toast.id ? null : cur))}
    />
  ) : null;

  if (settingsOpen) {
    return (
      <>
        <Settings
          theme={theme}
          onThemeChange={setTheme}
          onBack={closeSettings}
          backLabel={activeId ? "返回作品" : "书架"}
        />
        {toastNode}
      </>
    );
  }

  if (activeId) {
    return (
      <>
        <Workspace
          key={activeId}
          workId={activeId}
          onBack={handleBackToShelf}
          onToast={showToast}
          onOpenSettings={() => setSettingsOpen(true)}
          theme={theme}
          onThemeChange={setTheme}
          initialCenter={
            pendingCenter && pendingCenter.workId === activeId
              ? { tab: pendingCenter.tab, inspoGlobal: pendingCenter.inspoGlobal }
              : null
          }
          onInitialCenterConsumed={() => setPendingCenter(null)}
          initialForeshadowing={
            pendingForeshadow && pendingForeshadow.workId === activeId
              ? { chapterId: pendingForeshadow.chapterId, itemId: pendingForeshadow.itemId }
              : null
          }
          onInitialForeshadowingConsumed={() => setPendingForeshadow(null)}
          sidebarCollapsed={sidebarCollapsed}
          onToggleSidebarCollapsed={() => setSidebarCollapsedPref((cur) => !cur)}
        />
        {toastNode}
      </>
    );
  }

  return (
    <div className={`shelf-shell${sidebarCollapsed ? " sidebar-collapsed" : ""}`}>
      <ShelfSidebar
        theme={theme}
        activePage={wideSidebar && inspOpen ? "inspiration" : "shelf"}
        collapsible={canCollapseSidebar}
        collapsed={sidebarCollapsed}
        rail={sidebarRail}
        onToggleCollapse={() => setSidebarCollapsedPref((cur) => !cur)}
        onOpenShelf={() => {
          guardEditorPages(() => {
            setInspOpen(false);
            setSearchOpen(false);
          });
        }}
        onNewWork={() => {
          guardEditorPages(() => {
            setInspOpen(false);
            openSheet();
          });
        }}
        onOpenInspiration={() => guardEditorPages(() => setInspOpen(true))}
        onOpenSearch={() => guardEditorPages(() => setSearchOpen(true))}
        onOpenSettings={() => {
          guardEditorPages(() => {
            setInspOpen(false);
            setSettingsOpen(true);
          });
        }}
        onToggleTheme={() => setTheme((cur) => (cur === "dark" ? "light" : "dark"))}
      />
      <div className="screen">
      <header className="hero">
        <div>
          <h1>我的书架</h1>
          <p className="sub">
            {dbLoading
              ? "正在读取本地资料库…"
              : `${works.length} 部作品 · ${formatWords(totalWords)} · 本地保存`}
          </p>
        </div>
        <div className="hero-side">
          <div className={`bridge ${bridge}`} title={bridgeMsg}>
            <span className="dot" />
            {bridge === "ok" ? "本地存储已就绪" : bridge === "fail" ? "浏览器预览模式" : "正在初始化本地存储"}
          </div>
          <div className="hero-actions">
            <button
              type="button"
              className="hero-settings hero-search-btn"
              onClick={() => setSearchOpen(true)}
            >
              搜索
            </button>
            <button
              type="button"
              className="hero-settings hero-insp-btn"
              onClick={() => setInspOpen(true)}
            >
              灵感
            </button>
            <button
              type="button"
              className="hero-settings"
              onClick={() => setSettingsOpen(true)}
            >
              设置
            </button>
          </div>
        </div>
      </header>

      <main className="shelf">
        {dbError ? (
          <section className="empty">
            <div className="empty-icon">!</div>
            <h2>资料库没打开</h2>
            <p>{dbError}</p>
            <button className="primary" onClick={() => void loadAll()}>
              重试
            </button>
          </section>
        ) : dbLoading ? (
          <section className="empty">
            <div className="empty-icon">…</div>
            <h2>正在打开书架</h2>
            <p>首次启动会在本机创建 SQLite 资料库。</p>
          </section>
        ) : works.length === 0 ? (
          <section className="empty">
            <div className="empty-icon">✎</div>
            <h2>从第一本书开始</h2>
            <p>作品、分卷和章节都会保存在本机数据库，不依赖账号和网络。</p>
            <button className="primary" onClick={openSheet}>
              新建作品
            </button>
          </section>
        ) : (
          <>
            <div className={`shelf-toolbar${shelfManaging ? " managing" : ""}`}>
              {shelfManaging ? (
                <>
                  <div className="shelf-tb-left">
                    <button
                      type="button"
                      className="shelf-tb-btn"
                      disabled={batchDeleting}
                      onClick={exitShelfManage}
                    >
                      完成
                    </button>
                    <span className="shelf-tb-count">已选 {selectedWorks.length} 部</span>
                  </div>
                  <div className="shelf-tb-right">
                    <button
                      type="button"
                      className="shelf-tb-btn"
                      disabled={batchDeleting}
                      onClick={toggleSelectAllWorks}
                    >
                      {allWorksSelected ? "取消全选" : "全选"}
                    </button>
                    {selectedWorks.length === 1 ? (
                      <>
                        <button
                          type="button"
                          className="shelf-tb-btn"
                          disabled={batchDeleting}
                          onClick={() => openRenameWorkDialog(selectedWorks[0])}
                        >
                          重命名
                        </button>
                        <button
                          type="button"
                          className="shelf-tb-btn"
                          disabled={batchDeleting}
                          onClick={() => openCoverDialog(selectedWorks[0].id)}
                        >
                          换封面
                        </button>
                      </>
                    ) : null}
                    <button
                      type="button"
                      className="shelf-tb-delete"
                      disabled={selectedWorks.length === 0 || batchDeleting}
                      onClick={() => setBatchDeleteOpen(true)}
                    >
                      删除{selectedWorks.length > 0 ? ` ${selectedWorks.length}` : ""}
                    </button>
                  </div>
                </>
              ) : (
                <>
                  <span className="shelf-toolbar-hint shelf-hint-touch">长按书籍也可管理</span>
                  <span className="shelf-toolbar-hint shelf-hint-desktop">右键或悬浮 ⋯ 管理书籍</span>
                  <button type="button" className="shelf-manage-btn" onClick={() => enterShelfManage()}>
                    管理书架
                  </button>
                </>
              )}
            </div>
            <div className="grid">
              {works.map((w) => {
                const selected = shelfManaging && selectedWorkIds.has(w.id);
                return (
                  <div
                    key={w.id}
                    role="button"
                    tabIndex={0}
                    className={`card${shelfManaging ? " selecting" : ""}${selected ? " selected" : ""}`}
                    aria-pressed={shelfManaging ? selected : undefined}
                    aria-label={shelfManaging ? `选择《${w.title}》` : `打开《${w.title}》`}
                    onPointerDown={(e) => beginCardPress(e, w.id)}
                    onPointerMove={moveCardPress}
                    onPointerUp={endCardPress}
                    onPointerCancel={endCardPress}
                    onPointerLeave={endCardPress}
                    onContextMenu={(e) => openShelfMenu(e, w.id)}
                    onClick={(e) => {
                      if (e.detail > 0 && suppressWorkClickRef.current === w.id) {
                        suppressWorkClickRef.current = null;
                        return;
                      }
                      if (shelfManaging) toggleWorkSelect(w.id);
                      else setActiveId(w.id);
                    }}
                    onKeyDown={(e) => {
                      if (e.key !== "Enter" && e.key !== " ") return;
                      e.preventDefault();
                      if (shelfManaging) toggleWorkSelect(w.id);
                      else setActiveId(w.id);
                    }}
                  >
                    {shelfManaging ? (
                      <span className="card-select-mark" aria-hidden="true">
                        {selected ? "✓" : ""}
                      </span>
                    ) : (
                      <button
                        type="button"
                        className="card-more"
                        aria-label={`管理《${w.title}》`}
                        title="管理书籍"
                        aria-haspopup="menu"
                        onPointerDown={(e) => e.stopPropagation()}
                        onClick={(e) => {
                          e.stopPropagation();
                          openShelfMenu(e, w.id);
                        }}
                      >
                        ⋯
                      </button>
                    )}
                    <div
                      className={`cover${w.coverImage ? " has-image" : ""}`}
                      data-tone={coverTone(`${w.id}:${w.title}`)}
                      aria-hidden="true"
                    >
                      {w.coverImage ? (
                        <img src={w.coverImage} alt="" draggable={false} />
                      ) : (
                        <span>{Array.from(w.title.trim())[0] ?? "书"}</span>
                      )}
                    </div>
                    <div className="card-info">
                      <h3 className="card-title">{w.title}</h3>
                      <p className="card-meta card-genres" title={w.genres.join(" / ")}>
                        {w.genres.join(" / ")} · {w.chapters} 章
                      </p>
                      <p className="card-meta">
                        {formatWords(w.words)} · {formatTime(w.updatedAt)}
                      </p>
                    </div>
                  </div>
                );
              })}
            </div>
          </>
        )}
      </main>

      {!dbLoading && !dbError && works.length > 0 && !shelfManaging ? (
        <button className="fab" onClick={openSheet} aria-label="新建作品">
          ＋ 新建作品
        </button>
      ) : null}

      {sheetOpen ? (
        <div
          className="overlay"
          style={{ paddingBottom: keyboardInset }}
          onClick={closeSheet}
        >
          <div
            ref={sheetRef}
            className={`sheet ${dragging ? "dragging" : ""}`}
            style={{ transform: `translateY(${dragY}px)` }}
            onClick={(e) => e.stopPropagation()}
            onPointerDown={(e) => {
              if ((e.target as HTMLElement).closest("button")) e.preventDefault();
            }}
            onMouseDown={(e) => {
              if ((e.target as HTMLElement).closest("button")) e.preventDefault();
            }}
          >
            <div className="sheet-handle" />
            <h2>新建作品</h2>
            <label>
              <span>书名</span>
              <input
                autoFocus
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                onFocus={keepFieldVisible}
                placeholder="填写作品名称"
              />
            </label>
            <div className="field-block">
              <span className="field-label">
                题材
                <em>
                  {genres.length > 0 ? `已选 ${genres.length} 个` : "可多选"}
                </em>
              </span>
              {!genreExpanded ? (
                <div className="chips">
                  {QUICK_GENRES.map((g) => (
                    <button
                      type="button"
                      key={g}
                      className={`chip ${genres.includes(g) ? "on" : ""}`}
                      onClick={() => toggleGenre(g)}
                    >
                      {g}
                    </button>
                  ))}
                  {extraSelected.map((g) => (
                    <button
                      type="button"
                      key={g}
                      className="chip on"
                      onClick={() => toggleGenre(g)}
                    >
                      {g}
                    </button>
                  ))}
                  <button
                    type="button"
                    className="chip chip-more"
                    onClick={() => setGenreExpanded(true)}
                  >
                    更多题材 ▾
                  </button>
                </div>
              ) : (
                <>
                  <div className="chips">
                    {ALL_GENRES.map((g) => (
                      <button
                        type="button"
                        key={g}
                        className={`chip ${genres.includes(g) ? "on" : ""}`}
                        onClick={() => toggleGenre(g)}
                      >
                        {g}
                      </button>
                    ))}
                    {extraSelected.map((g) => (
                      <button
                        type="button"
                        key={g}
                        className="chip on"
                        onClick={() => toggleGenre(g)}
                      >
                        {g}
                      </button>
                    ))}
                  </div>
                  <div className="custom-genre-row">
                    <input
                      value={customGenre}
                      onChange={(e) => setCustomGenre(e.target.value)}
                      onFocus={keepFieldVisible}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          addCustomGenres();
                        }
                      }}
                      placeholder="自定义题材，多个用逗号分隔"
                    />
                    <button
                      type="button"
                      className="custom-genre-add"
                      onClick={addCustomGenres}
                    >
                      添加
                    </button>
                  </div>
                  <button
                    type="button"
                    className="genre-toggle"
                    onClick={() => setGenreExpanded(false)}
                  >
                    收起题材 ▴
                  </button>
                </>
              )}
            </div>
            <label>
              <span>简介（可选）</span>
              <textarea
                rows={3}
                value={intro}
                onChange={(e) => setIntro(e.target.value)}
                onFocus={keepFieldVisible}
                placeholder="一句话灵感也行"
              />
            </label>
            <div className="sheet-actions">
              <button className="ghost" onClick={closeSheet} disabled={creating}>
                取消
              </button>
              <button className="primary" onClick={() => void submitCreateWork()} disabled={creating}>
                {creating ? "创建中…" : "创建"}
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {searchOpen ? (
        <GlobalSearchSheet
          onClose={() => setSearchOpen(false)}
          onOpenResult={(result) => void handleOpenSearchResult(result)}
        />
      ) : null}

      {inspOpen ? (
        <GlobalInspirationSheet
          presentation={wideSidebar ? "page" : "sheet"}
          works={works}
          onClose={() => {
            setInspOpen(false);
            refreshWorks();
          }}
          onCreateWorkFromInspiration={useInspirationForNewWork}
          onToast={showToast}
        />
      ) : null}

      {batchDeleteOpen ? (
        <ConfirmDialog
          title="删除作品"
          message={
            selectedWorks.length === 1
              ? `确定删除《${selectedWorks[0].title}》吗？作品、分卷和章节会一起移入回收站保留 30 天，期间可在「设置 → 回收站」恢复；这本书的专属灵感会回到全局灵感库保留。`
              : `确定删除选中的 ${selectedWorks.length} 部作品吗？作品、分卷和章节会一起移入回收站保留 30 天，期间可在「设置 → 回收站」恢复；这些作品的专属灵感会回到全局灵感库保留。`
          }
          confirmText={selectedWorks.length === 1 ? "删除作品" : `删除 ${selectedWorks.length} 部`}
          busy={batchDeleting}
          onCancel={() => {
            if (!batchDeleting) setBatchDeleteOpen(false);
          }}
          onConfirm={() => void confirmBatchDeleteWorks()}
        />
      ) : null}

      {renameTarget ? (
        <RenameWorkDialog
          key={renameTarget.id}
          initialValue={renameTarget.title}
          busy={renameBusy}
          onCancel={() => {
            if (!renameBusy) setRenameTarget(null);
          }}
          onSubmit={(value) => void submitRenameWork(value)}
        />
      ) : null}

      {toastNode}
      </div>
      {coverTargetId ? (() => {
        const coverWork = works.find((w) => w.id === coverTargetId);
        if (!coverWork) return null;
        return (
          <CoverEditorDialog
            key={coverWork.id}
            work={coverWork}
            tone={coverTone(`${coverWork.id}:${coverWork.title}`)}
            onClose={() => setCoverTargetId(null)}
            onSave={(coverImage) => saveWorkCover(coverWork.id, coverImage)}
          />
        );
      })() : null}
      {shelfMenu ? (() => {
        const menuWork = works.find((w) => w.id === shelfMenu.workId);
        if (!menuWork) return null;
        return (
          <div
            className="shelf-context-menu"
            role="menu"
            style={{ left: shelfMenu.x, top: shelfMenu.y }}
            onPointerDown={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setShelfMenu(null);
                setActiveId(menuWork.id);
              }}
            >
              打开作品
            </button>
            <button
              type="button"
              role="menuitem"
              onClick={() => openRenameWorkDialog(menuWork)}
            >
              重命名作品
            </button>
            <button
              type="button"
              role="menuitem"
              onClick={() => openCoverDialog(menuWork.id)}
            >
              更换封面
            </button>
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setShelfMenu(null);
                enterShelfManage(menuWork.id);
              }}
            >
              管理书架
            </button>
            <span className="shelf-context-sep" />
            <button
              type="button"
              role="menuitem"
              className="danger"
              onClick={() => requestDeleteWork(menuWork.id)}
            >
              删除作品
            </button>
          </div>
        );
      })() : null}
    </div>
  );
}