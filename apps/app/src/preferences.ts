export type Theme = "dark" | "light";

type AppSettings = {
  theme: Theme;
  sidebarCollapsed: boolean;
};

const STORAGE_KEY = "novel-workbench.settings.v1";
const DEFAULT_SETTINGS: AppSettings = { theme: "dark", sidebarCollapsed: false };

export function loadSettings(): AppSettings {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...DEFAULT_SETTINGS };
    const parsed = JSON.parse(raw) as Partial<AppSettings> | null;
    const theme: Theme = parsed?.theme === "light" ? "light" : "dark";
    const sidebarCollapsed = parsed?.sidebarCollapsed === true;
    return { ...DEFAULT_SETTINGS, ...parsed, theme, sidebarCollapsed };
  } catch (err) {
    console.warn("load settings failed", err);
    return { ...DEFAULT_SETTINGS };
  }
}

export function saveSettings(patch: Partial<AppSettings>) {
  try {
    const next = { ...loadSettings(), ...patch };
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch (err) {
    console.warn("save settings failed", err);
  }
}

export function loadTheme(): Theme {
  return loadSettings().theme;
}

export function saveTheme(theme: Theme) {
  saveSettings({ theme });
}

export function loadSidebarCollapsed(): boolean {
  return loadSettings().sidebarCollapsed;
}

export function saveSidebarCollapsed(sidebarCollapsed: boolean) {
  saveSettings({ sidebarCollapsed });
}

export function applyTheme(theme: Theme) {
  const root = document.documentElement;
  root.dataset.theme = theme;
  root.style.colorScheme = theme;
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) {
    meta.setAttribute("content", theme === "light" ? "#f4f6f9" : "#111418");
  }
  const bridge = (
    window as unknown as {
      AndroidTheme?: { setLightTheme?: (light: boolean) => void };
    }
  ).AndroidTheme;
  try {
    bridge?.setLightTheme?.(theme === "light");
  } catch (err) {
    console.warn("sync android system bar theme failed", err);
  }
}