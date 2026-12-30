import type { CreationMode } from "./aiCreation";
import type { Theme } from "./preferences";
import type { ToolView } from "./ToolsSheet";
import { SidebarIcon, type SidebarIconName } from "./SidebarIcon";

type ShelfSidebarProps = {
  theme: Theme;
  activePage: "shelf" | "inspiration" | "settings";
  collapsible: boolean;
  collapsed: boolean;
  rail: boolean;
  onToggleCollapse: () => void;
  onOpenShelf: () => void;
  onNewWork: () => void;
  onOpenInspiration: () => void;
  onOpenSearch: () => void;
  onOpenSettings: () => void;
  onToggleTheme: () => void;
};

function SidebarToggle({
  collapsible,
  collapsed,
  onToggleCollapse,
}: {
  collapsible: boolean;
  collapsed: boolean;
  onToggleCollapse: () => void;
}) {
  if (!collapsible) return null;
  const label = collapsed ? "展开侧栏" : "折叠侧栏";
  return (
    <button
      type="button"
      className="sidebar-toggle"
      onClick={onToggleCollapse}
      title={label}
      aria-label={label}
      aria-expanded={!collapsed}
      aria-controls="app-sidebar"
    >
      <SidebarIcon name={collapsed ? "panelOpen" : "panelClose"} />
    </button>
  );
}

function ThemeFootButton({ theme, onToggleTheme }: { theme: Theme; onToggleTheme: () => void }) {
  return (
    <button
      type="button"
      className="sidebar-foot-btn"
      onClick={onToggleTheme}
      title={theme === "dark" ? "切换到浅色主题" : "切换到深色主题"}
    >
      <SidebarIcon name={theme === "dark" ? "sun" : "moon"} />
      <span className="sidebar-label">{theme === "dark" ? "浅色主题" : "深色主题"}</span>
    </button>
  );
}

function SettingsFootButton({
  onOpenSettings,
  active,
}: {
  onOpenSettings: () => void;
  active: boolean;
}) {
  return (
    <button
      type="button"
      className={`sidebar-foot-btn${active ? " on" : ""}`}
      onClick={onOpenSettings}
      title="设置"
      aria-current={active ? "page" : undefined}
    >
      <SidebarIcon name="settings" />
      <span className="sidebar-label">设置</span>
    </button>
  );
}

export function ShelfSidebar({
  theme,
  activePage,
  collapsible,
  collapsed,
  rail,
  onToggleCollapse,
  onOpenShelf,
  onNewWork,
  onOpenInspiration,
  onOpenSearch,
  onOpenSettings,
  onToggleTheme,
}: ShelfSidebarProps) {
  return (
    <aside
      id="app-sidebar"
      className={`app-sidebar shelf-sidebar${rail ? " rail" : ""}`}
      aria-label="书架导航"
    >
      <div className="sidebar-inner">
        <div className="sidebar-brand">
          <span className="sidebar-logo" aria-hidden="true">
            <svg viewBox="0 0 512 512" focusable="false">
              <rect width="512" height="512" rx="116" fill="#183A32" />
              <path d="M256 184 C222 154 174 146 132 156 C116 159 108 171 108 188 L108 324 C108 339 119 348 134 345 C174 337 220 344 256 368 Z" fill="#F4ECDD" />
              <path d="M256 184 C290 154 338 146 380 156 C396 159 404 171 404 188 L404 324 C404 339 393 348 378 345 C338 337 292 344 256 368 Z" fill="#F4ECDD" />
              <path d="M256 178 C226 208 286 240 256 274 C226 308 286 340 256 370" fill="none" stroke="#D85B36" strokeWidth="16" strokeLinecap="round" />
            </svg>
          </span>
          <div className="sidebar-brand-text">
            <strong>起承</strong>
            <span>起于灵感，承以章法</span>
          </div>
          <SidebarToggle collapsible={collapsible} collapsed={collapsed} onToggleCollapse={onToggleCollapse} />
        </div>

        <button type="button" className="sidebar-new" onClick={onNewWork} title="新建作品">
          <span className="sidebar-new-plus" aria-hidden="true"><SidebarIcon name="plus" /></span>
          <span className="sidebar-new-label">新建作品</span>
        </button>

        <nav className="sidebar-scroll" aria-label="主功能">
          <div className="sidebar-section">
            <button
              type="button"
              className={`sidebar-item sidebar-item-primary${activePage === "shelf" ? " on" : ""}`}
              onClick={onOpenShelf}
              title="书架"
            >
              <span className="sidebar-icon" aria-hidden="true"><SidebarIcon name="book" /></span>
              <span className="sidebar-label">书架</span>
            </button>
            <button
              type="button"
              className={`sidebar-item sidebar-item-primary${activePage === "inspiration" ? " on" : ""}`}
              onClick={onOpenInspiration}
              title="灵感库"
            >
              <span className="sidebar-icon" aria-hidden="true"><SidebarIcon name="sparkles" /></span>
              <span className="sidebar-label">灵感库</span>
            </button>
            <button
              type="button"
              className="sidebar-item sidebar-item-primary"
              onClick={onOpenSearch}
              title="全局搜索"
            >
              <span className="sidebar-icon" aria-hidden="true"><SidebarIcon name="search" /></span>
              <span className="sidebar-label">全局搜索</span>
            </button>
          </div>
        </nav>

        <div className="sidebar-foot">
          <div className="sidebar-foot-actions">
            <ThemeFootButton theme={theme} onToggleTheme={onToggleTheme} />
            <SettingsFootButton onOpenSettings={onOpenSettings} active={activePage === "settings"} />
          </div>
        </div>
      </div>
    </aside>
  );
}

type WorkspaceSidebarProps = {
  workTitle: string;
  chapterCount: number;
  foreshadowingPendingCount: number;
  saveState: "saved" | "saving" | "dirty" | "error";
  saveLabel: string;
  theme: Theme;
  activePanel: "write" | "toc" | "center" | "creation" | "tool" | "inspiration";
  activeCreationMode: CreationMode | null;
  activeToolView: ToolView | null;
  collapsible: boolean;
  collapsed: boolean;
  rail: boolean;
  onToggleCollapse: () => void;
  onBackToShelf: () => void;
  onRenameWork: () => void;
  onOpenWrite: () => void;
  onToggleToc: () => void;
  onOpenCenter: () => void;
  onOpenCreation: (mode: CreationMode) => void;
  onOpenTool: (view: ToolView) => void;
  onQuickInspiration: () => void;
  onOpenSettings: () => void;
  onToggleTheme: () => void;
};

const CREATION_ITEMS: {
  mode: CreationMode;
  icon: SidebarIconName;
  label: string;
  title: string;
}[] = [
  { mode: "idea", icon: "idea", label: "灵感成文", title: "一句话灵感，扩写成章节方案和正文" },
  { mode: "guide", icon: "guide", label: "跟着 AI 想", title: "没思路时，AI 一次问一个问题带你构思" },
  { mode: "brief", icon: "brief", label: "按剧情写章", title: "已有本章粗纲，直接扩写成完整正文" },
  { mode: "naming", icon: "naming", label: "AI 起名", title: "角色、地名、宗门、武器、功法" },
];

const TOOL_ITEMS: {
  view: ToolView;
  icon: SidebarIconName;
  label: string;
  title: string;
}[] = [
  { view: "home", icon: "tools", label: "工具首页", title: "查看全部 AI 创作与编辑工具" },
  { view: "format", icon: "format", label: "一键排版", title: "首行缩进、段后空行，支持本章或全书" },
  { view: "search", icon: "search", label: "搜索", title: "本章 / 全书搜索，定位并高亮命中" },
  { view: "replace", icon: "replace", label: "替换", title: "本章 / 全书替换，支持逐处处理" },
  { view: "snapshots", icon: "history", label: "历史快照", title: "查看、对照、固定并恢复 AI 改写、排版、替换前的旧版本" },
  { view: "export", icon: "export", label: "导出正文", title: "按整本、分卷、起止章节或多选章节导出 TXT / Markdown" },
];

export function WorkspaceSidebar({
  workTitle,
  chapterCount,
  foreshadowingPendingCount,
  saveState,
  saveLabel,
  theme,
  activePanel,
  activeCreationMode,
  activeToolView,
  collapsible,
  collapsed,
  rail,
  onToggleCollapse,
  onBackToShelf,
  onRenameWork,
  onOpenWrite,
  onToggleToc,
  onOpenCenter,
  onOpenCreation,
  onOpenTool,
  onQuickInspiration,
  onOpenSettings,
  onToggleTheme,
}: WorkspaceSidebarProps) {
  return (
    <aside
      id="app-sidebar"
      className={`app-sidebar workspace-sidebar${rail ? " rail" : ""}`}
      aria-label="作品导航"
    >
      <div className="sidebar-inner">
        <div className="sidebar-work-head">
          <div className="sidebar-work-title" title={workTitle}>
            <span className="sidebar-work-mark" aria-hidden="true">{workTitle.slice(0, 1) || "书"}</span>
            <button
              type="button"
              className="sidebar-brand-text sidebar-work-title-btn"
              onClick={onRenameWork}
              title="重命名作品"
              aria-label={`重命名作品：${workTitle || "未命名作品"}`}
            >
              <strong>{workTitle || "未命名作品"}</strong>
              <span className={`sidebar-work-meta ${saveState}`} title={saveLabel}>
                <span className="sidebar-work-dot" aria-hidden="true" />
                <span>{chapterCount} 章 · {saveLabel}</span>
              </span>
            </button>
            <SidebarToggle collapsible={collapsible} collapsed={collapsed} onToggleCollapse={onToggleCollapse} />
          </div>
          <div className="sidebar-work-actions">
            <button
              type="button"
              className="sidebar-work-action"
              onClick={onBackToShelf}
              title="返回书架"
            >
              <SidebarIcon name="arrowLeft" />
              <span className="sidebar-label">返回书架</span>
            </button>
            <button
              type="button"
              className={`sidebar-work-action sidebar-work-action-accent${activePanel === "inspiration" ? " on" : ""}`}
              onClick={onQuickInspiration}
              title="记灵感"
              aria-pressed={activePanel === "inspiration"}
            >
              <SidebarIcon name="sparkles" />
              <span className="sidebar-label">记灵感</span>
            </button>
          </div>
        </div>

        <nav className="sidebar-scroll" aria-label="作品功能">
          <div className="sidebar-section">
            <button
              type="button"
              className={`sidebar-item sidebar-item-primary${activePanel === "write" ? " on" : ""}`}
              onClick={onOpenWrite}
              title="写作"
            >
              <span className="sidebar-icon" aria-hidden="true"><SidebarIcon name="write" /></span>
              <span className="sidebar-label">写作</span>
            </button>
            <button
              type="button"
              className={`sidebar-item sidebar-item-primary${activePanel === "toc" ? " on" : ""}`}
              onClick={onToggleToc}
              title="目录"
            >
              <span className="sidebar-icon" aria-hidden="true"><SidebarIcon name="toc" /></span>
              <span className="sidebar-label">目录</span>
              <span className="sidebar-badge">{chapterCount}</span>
            </button>
            <button
              type="button"
              className={`sidebar-item sidebar-item-primary${activePanel === "center" ? " on" : ""}`}
              onClick={onOpenCenter}
              title={
                foreshadowingPendingCount > 0
                  ? `作品中心：大纲、伏笔、人物、世界观、灵感、资料（${foreshadowingPendingCount} 条伏笔待回收）`
                  : "作品中心：大纲、伏笔、人物、世界观、灵感、资料"
              }
            >
              <span className="sidebar-icon" aria-hidden="true"><SidebarIcon name="center" /></span>
              <span className="sidebar-label">作品中心</span>
              {foreshadowingPendingCount > 0 ? (
                <span
                  className="sidebar-badge fs-sidebar-badge"
                  title={`${foreshadowingPendingCount} 条伏笔待回收`}
                >
                  {foreshadowingPendingCount > 99 ? "99+" : foreshadowingPendingCount}
                </span>
              ) : null}
            </button>
          </div>

          <div className="sidebar-section">
            <p className="sidebar-section-title">AI 创作</p>
            {CREATION_ITEMS.map((item) => (
              <button
                key={item.mode}
                type="button"
                className={`sidebar-item${activePanel === "creation" && activeCreationMode === item.mode ? " on" : ""}`}
                onClick={() => onOpenCreation(item.mode)}
                title={item.title}
              >
                <span className="sidebar-icon" aria-hidden="true"><SidebarIcon name={item.icon} /></span>
                <span className="sidebar-label">{item.label}</span>
              </button>
            ))}
          </div>

          <div className="sidebar-section">
            <p className="sidebar-section-title">编辑工具</p>
            {TOOL_ITEMS.map((item) => {
              const active =
                activePanel === "tool" &&
                (item.view === "home"
                  ? activeToolView === null || activeToolView === "home"
                  : activeToolView === item.view);
              return (
                <button
                  key={item.view}
                  type="button"
                  className={`sidebar-item${active ? " on" : ""}`}
                  onClick={() => onOpenTool(item.view)}
                  title={item.title}
                >
                  <span className="sidebar-icon" aria-hidden="true"><SidebarIcon name={item.icon} /></span>
                  <span className="sidebar-label">{item.label}</span>
                </button>
              );
            })}
          </div>
        </nav>

        <div className="sidebar-foot">
          <div className="sidebar-foot-actions">
            <ThemeFootButton theme={theme} onToggleTheme={onToggleTheme} />
            <SettingsFootButton onOpenSettings={onOpenSettings} active={false} />
          </div>
        </div>
      </div>
    </aside>
  );
}