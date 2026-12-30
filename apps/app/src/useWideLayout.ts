import { useEffect, useState } from "react";

/** 与 App.css 中宽屏左侧栏断点保持一致：≥1000px，或 900–999px 且精细指针，或触屏手机横屏。 */
export const TOUCH_LANDSCAPE_SIDEBAR_QUERY =
  "(orientation: landscape) and (min-width: 720px) and (pointer: coarse)";
export const WIDE_SIDEBAR_QUERY =
  `(min-width: 1000px), (min-width: 900px) and (pointer: fine), ${TOUCH_LANDSCAPE_SIDEBAR_QUERY}`;
/** ≥1000px 或触屏手机横屏允许手动折叠/展开；900–999px 精细指针固定为图标栏。 */
export const COLLAPSIBLE_SIDEBAR_QUERY =
  `(min-width: 1000px), ${TOUCH_LANDSCAPE_SIDEBAR_QUERY}`;
/** 设置页内部侧栏：宽屏/平板，以及手机横屏（宽度 ≥720px）都使用双栏。 */
export const SETTINGS_SIDEBAR_QUERY = "(min-width: 1000px), (orientation: landscape) and (min-width: 720px)";

function matchesQuery(query: string): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false;
  return window.matchMedia(query).matches;
}

export function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(() => matchesQuery(query));

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const media = window.matchMedia(query);
    const update = () => setMatches(media.matches);
    update();
    if (typeof media.addEventListener === "function") {
      media.addEventListener("change", update);
      return () => media.removeEventListener("change", update);
    }
    media.addListener(update);
    return () => media.removeListener(update);
  }, [query]);

  return matches;
}

export function useWideSidebar(): boolean {
  return useMediaQuery(WIDE_SIDEBAR_QUERY);
}

export function useCanCollapseSidebar(): boolean {
  return useMediaQuery(COLLAPSIBLE_SIDEBAR_QUERY);
}