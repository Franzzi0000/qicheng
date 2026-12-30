import { useEffect, useRef, useState } from "react";
import { useAndroidBack } from "./backNav";
import type { Theme } from "./preferences";
import type { BackupFileData } from "./db";
import ModelSettingsSection from "./ModelSettingsSection";
import TypographySection from "./TypographySection";
import PromptLibrarySection from "./PromptLibrarySection";
import StylePreferencesPage, { StylePreferencesEntry } from "./StylePreferencesPage";
import FeatureGuidePage, { FeatureGuideEntry } from "./FeatureGuidePage";
import LanSyncPage, { LanSyncEntry } from "./LanSyncPage";
import TrashPage from "./TrashPage";
import { SidebarIcon, type SidebarIconName } from "./SidebarIcon";
import { SETTINGS_SIDEBAR_QUERY, useMediaQuery } from "./useWideLayout";
import {
  backupRestoreModes,
  exportBackupToFile,
  listRollingBackups,
  parseBackupText,
  pickBackupText,
  readRollingBackup,
  restoreBackupFile,
  runRollingBackup,
  type RollingBackupMeta,
} from "./backup";

type SettingsProps = {
  theme: Theme;
  onThemeChange: (theme: Theme) => void;
  onBack: () => void;
  backLabel?: string;
};

type SettingsSectionId =
  | "appearance"
  | "typography"
  | "data"
  | "rolling"
  | "models"
  | "prompts"
  | "style"
  | "sync"
  | "guide"
  | "about";

const SETTINGS_NAV_GROUPS: {
  label: string;
  items: { id: SettingsSectionId; label: string; icon: SidebarIconName }[];
}[] = [
  {
    label: "界面",
    items: [
      { id: "appearance", label: "外观", icon: "sun" },
      { id: "typography", label: "排版与专注", icon: "format" },
    ],
  },
  {
    label: "内容与数据",
    items: [
      { id: "data", label: "写作与数据", icon: "brief" },
      { id: "rolling", label: "自动滚动备份", icon: "history" },
    ],
  },
  {
    label: "AI",
    items: [
      { id: "models", label: "AI 与模型", icon: "sparkles" },
      { id: "prompts", label: "提示词库", icon: "center" },
      { id: "style", label: "行文偏好", icon: "write" },
    ],
  },
  {
    label: "连接与帮助",
    items: [
      { id: "sync", label: "局域网同步", icon: "wifi" },
      { id: "guide", label: "功能说明", icon: "guide" },
      { id: "about", label: "关于", icon: "info" },
    ],
  },
];

const THEME_OPTIONS: { value: Theme; name: string; desc: string }[] = [
  { value: "dark", name: "深色", desc: "暗色柔和，适合夜间或弱光环境写作" },
  { value: "light", name: "浅色", desc: "明亮通透，适合白天或光线充足时写作" },
];

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 KB";
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatExportedAt(ts: number): string {
  if (!ts) return "未知时间";
  const d = new Date(ts);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

export default function Settings({ theme, onThemeChange, onBack, backLabel = "书架" }: SettingsProps) {
  const settingsWide = useMediaQuery(SETTINGS_SIDEBAR_QUERY);
  const [page, setPage] = useState<"main" | "style" | "guide" | "trash" | "sync">("main");
  const [activeSection, setActiveSection] = useState<SettingsSectionId>("appearance");
  const paneRef = useRef<HTMLElement | null>(null);
  const navRef = useRef<HTMLElement | null>(null);
  const prevWideRef = useRef(settingsWide);
  const [importPreview, setImportPreview] = useState<BackupFileData | null>(null);
  const [importSource, setImportSource] = useState("");
  const [busyAction, setBusyAction] = useState<
    "" | "export" | "pick" | "import" | "rolling" | "rolling-restore"
  >("");
  const [rollingBackups, setRollingBackups] = useState<RollingBackupMeta[]>([]);
  const [rollingLoading, setRollingLoading] = useState(true);
  const [notice, setNotice] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [rollingNotice, setRollingNotice] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [includeApiKey, setIncludeApiKey] = useState(false);
  const [dataRevision, setDataRevision] = useState(0);
  const settingsScrollRef = useRef(0);

  useEffect(() => {
    if (page !== "main") {
      window.scrollTo(0, 0);
      return;
    }
    if (settingsScrollRef.current > 0) {
      const y = settingsScrollRef.current;
      settingsScrollRef.current = 0;
      window.setTimeout(() => window.scrollTo(0, y), 0);
    }
  }, [page]);

  function openSubPage(next: "style" | "guide" | "trash" | "sync") {
    settingsScrollRef.current = window.scrollY;
    setPage(next);
  }

  function selectSection(next: SettingsSectionId) {
    setActiveSection(next);
    setPage("main");
  }

  // 竖屏二级页 ↔ 宽屏/横屏分类之间旋转屏幕时，保持当前所在内容。
  useEffect(() => {
    const prev = prevWideRef.current;
    prevWideRef.current = settingsWide;
    if (settingsWide && !prev) {
      if (page === "style" || page === "guide" || page === "sync") {
        setActiveSection(page);
        setPage("main");
      } else if (page === "trash") {
        setActiveSection("data");
      }
      return;
    }
    if (!settingsWide && prev) {
      if (page === "trash") return;
      if (activeSection === "style" || activeSection === "guide" || activeSection === "sync") {
        setPage(activeSection);
      } else if (activeSection !== "appearance") {
        const section = activeSection;
        window.setTimeout(() => {
          document
            .querySelector<HTMLElement>(`[data-settings-pane="${section}"]`)
            ?.scrollIntoView({ block: "start" });
        }, 0);
      }
    }
  }, [settingsWide, page, activeSection]);

  useEffect(() => {
    if (!settingsWide) return;
    paneRef.current?.scrollTo({ top: 0 });
  }, [settingsWide, activeSection, page]);

  useEffect(() => {
    if (!settingsWide) return;
    const revealActive = (behavior: ScrollBehavior) => {
      const nav = navRef.current;
      const item = nav?.querySelector<HTMLElement>(`[data-settings-section="${activeSection}"]`);
      if (!nav || !item) return;
      const navRect = nav.getBoundingClientRect();
      const itemRect = item.getBoundingClientRect();
      const itemTop = itemRect.top - navRect.top + nav.scrollTop;
      const target = itemTop - nav.clientHeight / 2 + item.clientHeight / 2;
      nav.scrollTo({ top: Math.max(0, target), behavior });
    };
    const onResize = () => revealActive("auto");
    const raf = window.requestAnimationFrame(() => revealActive("smooth"));
    window.addEventListener("resize", onResize);
    return () => {
      window.cancelAnimationFrame(raf);
      window.removeEventListener("resize", onResize);
    };
  }, [settingsWide, activeSection]);

  const refreshRollingBackups = async () => {
    try {
      setRollingBackups(await listRollingBackups());
    } finally {
      setRollingLoading(false);
    }
  };

  useEffect(() => {
    void refreshRollingBackups();
  }, [dataRevision]);

  useAndroidBack(() => {
    if (importPreview) {
      if (busyAction !== "import") setImportPreview(null);
      return true;
    }
    if (page !== "main") {
      setPage("main");
      return true;
    }
    onBack();
    return true;
  });

  async function handleExport() {
    if (busyAction) return;
    setBusyAction("export");
    setNotice(null);
    try {
      const out = await exportBackupToFile({ includeApiKey });
      const extras = [
        out.assets ? `${out.assets} 条作品资料` : "",
        `提示词库 ${out.promptCount} 条`,
        `行文偏好 ${out.styleRuleCount} 条`,
        `模型配置 ${out.modelProfileCount} 套${out.apiKeyIncluded ? "（含 API Key）" : "（不含 API Key）"}`,
      ].filter(Boolean);
      setNotice({
        kind: "ok",
        text: `已导出 ${out.works} 部作品、${out.chapters} 章，以及${extras.join("、")}：${out.location}`,
      });
    } catch (err) {
      setNotice({
        kind: "error",
        text: err instanceof Error ? err.message : "导出失败，请重试。",
      });
    } finally {
      setBusyAction("");
    }
  }

  async function handlePickImport() {
    if (busyAction) return;
    setBusyAction("pick");
    setNotice(null);
    try {
      const text = await pickBackupText();
      if (!text) return;
      const parsed = parseBackupText(text);
      if (!parsed.file) {
        setNotice({ kind: "error", text: parsed.error ?? "备份文件格式不正确。" });
        return;
      }
      setImportSource("手动备份文件");
      setImportPreview(parsed.file);
    } catch (err) {
      setNotice({
        kind: "error",
        text: err instanceof Error ? err.message : "读取备份文件失败。",
      });
    } finally {
      setBusyAction("");
    }
  }

  async function handleRollingBackupNow() {
    if (busyAction) return;
    setBusyAction("rolling");
    setRollingNotice(null);
    try {
      const result = await runRollingBackup({ force: true });
      if (result.written) {
        await refreshRollingBackups();
        setRollingNotice({ kind: "ok", text: `已生成自动备份 #${result.slot}` });
      } else if (result.reason === "unavailable") {
        setRollingNotice({ kind: "error", text: "当前环境不支持本地自动备份（Android / 桌面安装版可用）。" });
      } else {
        setRollingNotice({ kind: "error", text: result.message ? `自动备份失败：${result.message}` : "自动备份失败，请重试。" });
      }
    } catch (err) {
      setRollingNotice({
        kind: "error",
        text: err instanceof Error ? err.message : "自动备份失败，请重试。",
      });
    } finally {
      setBusyAction("");
    }
  }

  async function handleRestoreRolling(slot: number) {
    if (busyAction) return;
    setBusyAction("rolling-restore");
    setRollingNotice(null);
    try {
      const text = await readRollingBackup(slot);
      const parsed = parseBackupText(text);
      if (!parsed.file) {
        setRollingNotice({ kind: "error", text: parsed.error ?? "自动备份文件格式不正确。" });
        return;
      }
      setImportSource(`自动备份 #${slot}`);
      setImportPreview(parsed.file);
    } catch (err) {
      setRollingNotice({
        kind: "error",
        text: err instanceof Error ? err.message : "读取自动备份失败，请重试。",
      });
    } finally {
      setBusyAction("");
    }
  }

  async function confirmImport() {
    if (!importPreview || busyAction) return;
    setBusyAction("import");
    try {
      const result = await restoreBackupFile(importPreview);
      const apiKeyIncluded = importPreview.modelApiKeyIncluded === true;
      setImportPreview(null);
      const w = result.works;
      const parts: string[] = [];
      if (w.importedWorks > 0) {
        parts.push(`导入 ${w.importedWorks} 部作品、${w.importedChapters} 章`);
      } else if (importPreview.works.length === 0) {
        parts.push("备份中没有作品");
      } else {
        parts.push("没有导入新作品（可能都已存在）");
      }
      if (w.skippedWorks) parts.push(`跳过已存在作品 ${w.skippedWorks} 部`);
      if (w.importedAssets || w.skippedAssets) {
        parts.push(`作品资料新增 ${w.importedAssets} 条${w.skippedAssets ? `、跳过 ${w.skippedAssets} 条` : ""}`);
      }
      if (w.importedForeshadowings) parts.push(`伏笔新增 ${w.importedForeshadowings} 条`);
      if (result.prompts) {
        const p = result.prompts;
        if (p.mode === "fresh") {
          const edits = p.importedBuiltinEdits ? `（含 ${p.importedBuiltinEdits} 个改过的内置动作）` : "";
          parts.push(`提示词库已恢复：自定义 ${p.importedCustom} 个${edits}`);
        } else if (p.importedCustom) {
          parts.push(`提示词库新增自定义 ${p.importedCustom} 个`);
        } else {
          parts.push("提示词库保留本机设置");
        }
      }
      if (result.style) {
        const st = result.style;
        if (st.mode === "fresh") {
          parts.push(`行文偏好已恢复（${st.importedRules} 条）`);
        } else if (st.importedRules) {
          parts.push(`行文偏好新增自定义 ${st.importedRules} 条`);
        } else {
          parts.push("行文偏好保留本机设置");
        }
      }
      if (result.models) {
        const m = result.models;
        if (m.mode === "fresh") {
          const keyNote = apiKeyIncluded ? "" : "，未含 API Key，请到「AI 与模型」补填";
          parts.push(`模型配置已恢复 ${m.importedProfiles} 套（当前：${m.activeProfileName}${keyNote}）`);
        } else if (m.importedProfiles) {
          parts.push(`模型配置新增 ${m.importedProfiles} 套，当前仍为「${m.activeProfileName}」`);
        } else {
          parts.push(`模型配置保留本机设置（当前：${m.activeProfileName}）`);
        }
      }
      setDataRevision((v) => v + 1);
      setNotice({ kind: "ok", text: `${parts.join("；")}。` });
    } catch (err) {
      setNotice({
        kind: "error",
        text: err instanceof Error ? err.message : "导入失败，请重试。",
      });
    } finally {
      setBusyAction("");
    }
  }

  const previewChapters = importPreview
    ? importPreview.works.reduce((sum, w) => sum + w.chapters.length, 0)
    : 0;
  const previewAssets = importPreview
    ? importPreview.works.reduce((sum, w) => sum + (w.assets?.length ?? 0), 0)
    : 0;
  const previewForeshadowings = importPreview
    ? importPreview.works.reduce((sum, w) => sum + (w.foreshadowings?.length ?? 0), 0)
    : 0;
  const previewAiSessions = importPreview
    ? importPreview.works.reduce((sum, w) => sum + (w.aiSessions?.length ?? 0), 0)
    : 0;
  const previewOutlines = importPreview
    ? importPreview.works.reduce((sum, w) => sum + (w.outlineNodes?.length ?? 0), 0)
    : 0;
  const previewInspirations = importPreview?.inspirations?.length ?? 0;
  const previewCustomPrompts = importPreview?.prompts
    ? importPreview.prompts.filter((p) => !p.builtin).length
    : 0;
  const previewPromptCount = importPreview?.prompts?.length ?? 0;
  const previewStyleCount = importPreview?.stylePreferences?.rules.length ?? 0;
  const previewProfiles = importPreview?.modelSettings?.profiles.length ?? 0;
  const restoreModes = backupRestoreModes();

  if (!settingsWide && page === "style") {
    return <StylePreferencesPage onBack={() => setPage("main")} />;
  }

  if (!settingsWide && page === "guide") {
    return <FeatureGuidePage onBack={() => setPage("main")} />;
  }

  if (!settingsWide && page === "trash") {
    return <TrashPage onBack={() => setPage("main")} />;
  }

  if (!settingsWide && page === "sync") {
    return <LanSyncPage onBack={() => setPage("main")} />;
  }

  const settingsMain = (
    <main className="settings-body">
        <div
          className="settings-pane-section"
          data-settings-pane="appearance"
          hidden={settingsWide && activeSection !== "appearance"}
        >
        <section>
          <h2 className="settings-section-title">外观</h2>
          <div className="settings-card">
            <div className="setting-row column">
              <div>
                <div className="setting-name">主题</div>
                <div className="setting-desc">
                  切换深色或浅色界面，立即生效并自动保存到本机。
                </div>
              </div>
              <div className="theme-options" role="radiogroup" aria-label="主题">
                {THEME_OPTIONS.map((opt) => {
                  const selected = theme === opt.value;
                  return (
                    <button
                      type="button"
                      key={opt.value}
                      role="radio"
                      aria-checked={selected}
                      className={`theme-option${selected ? " on" : ""}`}
                      onClick={() => onThemeChange(opt.value)}
                    >
                      <span className={`theme-preview ${opt.value}`} aria-hidden>
                        <span className="theme-preview-head" />
                        <span className="theme-preview-card" />
                      </span>
                      <span className="theme-option-head">
                        <span className="theme-option-name">{opt.name}</span>
                        <span className="theme-radio" aria-hidden>
                          {selected ? "✓" : ""}
                        </span>
                      </span>
                      <span className="theme-option-desc">{opt.desc}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        </section>
        </div>

        <div
          className="settings-pane-section"
          data-settings-pane="typography"
          hidden={settingsWide && activeSection !== "typography"}
        >
          <TypographySection />
        </div>

        <div
          className="settings-pane-section"
          data-settings-pane="data"
          hidden={settingsWide && activeSection !== "data"}
        >
        <section>
          <h2 className="settings-section-title">写作与数据</h2>
          <div className="settings-card">
            <div className="setting-row">
              <div>
                <div className="setting-name">本地保存</div>
                <div className="setting-desc">作品、分卷、章节保存在本机 SQLite 数据库，不依赖账号和网络。</div>
              </div>
              <span className="setting-badge on">已开启</span>
            </div>
            <div className="setting-row">
              <div>
                <div className="setting-name">自动保存</div>
                <div className="setting-desc">正文输入后 500ms 防抖保存；切章、返回书架、切后台时会补存。</div>
              </div>
              <span className="setting-badge on">已开启</span>
            </div>
            <div className="setting-row column">
              <div>
                <div className="setting-name">手动备份与导出</div>
                <div className="setting-desc">
                  将全部作品、分卷、正文、人物与世界观、章节大纲、伏笔、灵感、AI 创作草稿、提示词库、行文偏好和模型配置导出为一个 JSON 备份文件，默认保存到“下载/起承”，方便换机或重装后恢复。
                </div>
              </div>
              <div className="setting-actions">
                <button
                  type="button"
                  className="primary setting-action-btn"
                  disabled={!!busyAction}
                  onClick={() => void handleExport()}
                >
                  {busyAction === "export" ? "正在导出…" : "导出备份"}
                </button>
                <button
                  type="button"
                  className="ghost setting-action-btn"
                  disabled={!!busyAction}
                  onClick={() => void handlePickImport()}
                >
                  {busyAction === "pick" ? "选择文件中…" : "导入备份"}
                </button>
              </div>
              <label className="backup-option">
                <input
                  type="checkbox"
                  checked={includeApiKey}
                  onChange={(e) => setIncludeApiKey(e.target.checked)}
                />
                <span className="backup-option-text">
                  <b>备份中明文包含 API Key</b>
                  <small>
                    默认关闭。开启后备份文件会保存各 OpenAI 兼容配置的 API Key，拿到文件的任何人都能看到，请妥善保管。
                  </small>
                </span>
              </label>
              {notice ? (
                <p className={`backup-notice ${notice.kind}`} role="status">
                  {notice.text}
                </p>
              ) : null}
              <p className="backup-hint">
                导入采用非破坏性合并：本机已存在的作品正文会跳过，不覆盖现有内容；人物、世界观、章节大纲、伏笔、灵感与 AI 创作草稿按 ID 去重补充；本机从未保存过的提示词库 / 行文偏好 / 模型配置会直接采用备份，已有设置时只补充缺失项。
              </p>
            </div>
            <div className="setting-row divider">
              <button type="button" className="style-entry setting-row-link" onClick={() => openSubPage("trash")}>
                <span className="style-entry-text">
                  <span className="setting-name">回收站</span>
                  <span className="setting-desc">已删除的作品、章节、人物与设定资料、灵感保留 30 天，可恢复或彻底删除</span>
                </span>
                <span className="style-entry-arrow">查看 ›</span>
              </button>
            </div>
          </div>
        </section>
        </div>

        <div
          className="settings-pane-section"
          data-settings-pane="rolling"
          hidden={settingsWide && activeSection !== "rolling"}
        >
        <section>
          <h2 className="settings-section-title">自动滚动备份</h2>
          <div className="settings-card">
            <div className="setting-row column">
              <div>
                <div className="setting-name">最近 3 份本地备份</div>
                <div className="setting-desc">
                  离开写作页时，如果距上次自动备份已满 24 小时，会自动把整库备份写入本机并轮换保存最近 3 份；自动备份不包含 API Key。可从任意一份预览并合并恢复。
                </div>
              </div>
              <div className="rolling-list">
                {rollingLoading ? (
                  <p className="rolling-empty">正在读取自动备份…</p>
                ) : rollingBackups.length === 0 ? (
                  <p className="rolling-empty">还没有自动备份。退出写作页时满足 24 小时间隔会自动生成，也可以点下方「立即备份」。</p>
                ) : (
                  rollingBackups.map((b) => (
                    <div className="rolling-item" key={b.slot}>
                      <div className="rolling-item-info">
                        <strong>备份 #{b.slot}</strong>
                        <span>
                          {formatExportedAt(b.modifiedAt)} · {formatBytes(b.size)}
                        </span>
                      </div>
                      <button
                        type="button"
                        className="ghost rolling-restore-btn"
                        disabled={!!busyAction}
                        onClick={() => void handleRestoreRolling(b.slot)}
                      >
                        {busyAction === "rolling-restore" ? "读取中…" : "从此恢复"}
                      </button>
                    </div>
                  ))
                )}
              </div>
              <div className="setting-actions">
                <button
                  type="button"
                  className="primary setting-action-btn"
                  disabled={!!busyAction}
                  onClick={() => void handleRollingBackupNow()}
                >
                  {busyAction === "rolling" ? "备份中…" : "立即备份"}
                </button>
              </div>
              {rollingNotice ? (
                <p className={`backup-notice ${rollingNotice.kind}`} role="status">
                  {rollingNotice.text}
                </p>
              ) : null}
            </div>
          </div>
        </section>
        </div>

        <div
          className="settings-pane-section"
          data-settings-pane="models"
          hidden={settingsWide && activeSection !== "models"}
        >
          <ModelSettingsSection key={`models-${dataRevision}`} />
        </div>

        <div
          className="settings-pane-section"
          data-settings-pane="prompts"
          hidden={settingsWide && activeSection !== "prompts"}
        >
          <PromptLibrarySection key={`prompts-${dataRevision}`} />
        </div>

        {!settingsWide ? (
          <>
            <StylePreferencesEntry key={`style-${dataRevision}`} onOpen={() => openSubPage("style")} />

            <LanSyncEntry onOpen={() => openSubPage("sync")} />

            <FeatureGuideEntry onOpen={() => openSubPage("guide")} />
          </>
        ) : null}

        <div
          className="settings-pane-section"
          data-settings-pane="about"
          hidden={settingsWide && activeSection !== "about"}
        >
        <section>
          <h2 className="settings-section-title">关于</h2>
          <div className="settings-card">
            <div className="setting-row">
              <div className="setting-name">版本</div>
              <span className="setting-badge">v0.13.2</span>
            </div>
            <div className="setting-row">
              <div className="setting-name">数据存储</div>
              <span className="setting-badge">本机 SQLite</span>
            </div>
            <div className="setting-row">
              <div className="setting-name">技术栈</div>
              <span className="setting-badge">Tauri 2 · React 19 · TipTap</span>
            </div>
          </div>
        </section>

        <p className="settings-note">
          更多设置项会在后续版本陆续加入，这里会作为统一的配置入口。
        </p>
        </div>
      </main>
  );

  const importDialog = importPreview ? (
        <div
          className="dialog-overlay"
          onClick={() => {
            if (busyAction !== "import") setImportPreview(null);
          }}
        >
          <div className="dialog" onClick={(e) => e.stopPropagation()}>
            <h3>导入备份</h3>
            {importSource ? <p className="dialog-source">来源：{importSource}</p> : null}
            <p className="dialog-message">
              备份包含 {importPreview.works.length} 部作品、{previewChapters} 章
              {previewAssets ? `、${previewAssets} 条人物与设定` : ""}
              {previewOutlines ? `、${previewOutlines} 条大纲` : ""}
              {previewForeshadowings ? `、${previewForeshadowings} 条伏笔` : ""}
              {previewInspirations ? `、${previewInspirations} 条灵感` : ""}
              {previewAiSessions ? `、${previewAiSessions} 份 AI 创作草稿` : ""}
              {importPreview.exportedAt ? `，导出于 ${formatExportedAt(importPreview.exportedAt)}` : ""}。
            </p>
            {importPreview.schemaVersion >= 2 ? (
              <div className="backup-preview-list">
                <div className="backup-preview-row">
                  <span>提示词库</span>
                  <span>
                    {previewPromptCount
                      ? `${previewPromptCount} 条（自定义 ${previewCustomPrompts} 个）· ${
                          restoreModes.promptsFresh ? "采用备份" : "合并：保留本机，仅补缺失自定义动作"
                        }`
                      : "备份未包含，保留本机"}
                  </span>
                </div>
                <div className="backup-preview-row">
                  <span>行文偏好</span>
                  <span>
                    {previewStyleCount
                      ? `${previewStyleCount} 条 · ${
                          restoreModes.styleFresh ? "采用备份" : "合并：保留本机，仅补缺失自定义条目"
                        }`
                      : "备份未包含，保留本机"}
                  </span>
                </div>
                <div className="backup-preview-row">
                  <span>模型配置</span>
                  <span>
                    {previewProfiles
                      ? `${previewProfiles} 套${importPreview.modelApiKeyIncluded ? "（含 API Key）" : "（不含 API Key）"} · ${
                          restoreModes.modelsFresh ? "采用备份" : "合并：保留本机当前配置，仅补新配置"
                        }`
                      : "备份未包含，保留本机"}
                  </span>
                </div>
              </div>
            ) : (
              <p className="backup-preview-hint">
                这是旧版备份，只包含作品、分卷和正文（以及该版本已有的拓展内容）；未包含的伏笔、提示词库、行文偏好与模型配置会保留本机当前内容。
              </p>
            )}
            <p className="backup-preview-hint">
              导入会合并到当前书架：本机已存在的作品正文会跳过；设定资料、大纲、伏笔、灵感和 AI 创作草稿按 ID 去重补充。作品被删除后回到全局的灵感也会一并恢复。模型配置若未包含 API Key，导入后需要到「AI 与模型」补填。
            </p>
            <div className="dialog-actions">
              <button
                type="button"
                className="ghost"
                disabled={busyAction === "import"}
                onClick={() => setImportPreview(null)}
              >
                取消
              </button>
              <button
                type="button"
                className="primary setting-action-btn"
                disabled={busyAction === "import"}
                onClick={() => void confirmImport()}
              >
                {busyAction === "import" ? "正在导入…" : "开始导入"}
              </button>
            </div>
          </div>
        </div>
      ) : null;

  if (!settingsWide) {
    return (
      <div className="screen settings-screen">
        <header className="settings-top">
          <button type="button" className="ws-back" onClick={onBack}>
            ← {backLabel}
          </button>
          <h1>设置</h1>
          <span className="ws-top-spacer" />
        </header>
        {settingsMain}
        {importDialog}
      </div>
    );
  }

  const embeddedPane =
    page === "trash" ? (
      <TrashPage
        embedded
        backLabel="写作与数据"
        onBack={() => setPage("main")}
      />
    ) : activeSection === "style" ? (
      <StylePreferencesPage embedded onBack={() => selectSection("prompts")} />
    ) : activeSection === "sync" ? (
      <LanSyncPage embedded onBack={() => selectSection("appearance")} />
    ) : activeSection === "guide" ? (
      <FeatureGuidePage embedded onBack={() => selectSection("appearance")} />
    ) : null;

  return (
    <div className="settings-layout">
      <aside className="settings-nav" aria-label="设置分类">
        <header className="settings-nav-head">
          <button type="button" className="settings-nav-back" onClick={onBack}>
            <SidebarIcon name="arrowLeft" />
            <span>{backLabel}</span>
          </button>
          <h1>设置</h1>
        </header>
        <nav className="settings-nav-groups" ref={navRef}>
          {SETTINGS_NAV_GROUPS.map((group) => (
            <div className="settings-nav-group" key={group.label}>
              <div className="settings-nav-group-label">{group.label}</div>
              {group.items.map((item) => {
                const active = item.id === activeSection && page !== "trash" || item.id === "data" && page === "trash";
                return (
                  <button
                    key={item.id}
                    type="button"
                    data-settings-section={item.id}
                    className={`settings-nav-item${active ? " on" : ""}`}
                    aria-current={active ? "page" : undefined}
                    onClick={() => selectSection(item.id)}
                  >
                    <SidebarIcon name={item.icon} />
                    <span>{item.label}</span>
                  </button>
                );
              })}
            </div>
          ))}
        </nav>
        <div className="settings-nav-foot" aria-hidden="true">
          <span>起承</span>
          <span>设置保存在本机</span>
        </div>
      </aside>

      <main className="settings-pane" ref={paneRef}>
        {embeddedPane ?? <div className="settings-pane-inner">{settingsMain}</div>}
        {importDialog}
      </main>
    </div>
  );
}