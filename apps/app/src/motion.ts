import { waapi } from "animejs/waapi";

export type MotionHandle = {
  cancel: () => void;
};

export const MOTION = {
  fast: 140,
  base: 180,
  panel: 160,
  listItem: 200,
  listStagger: 28,
  listMax: 8,
  toastHold: 2000,
} as const;

const WAAPI_EASE = "cubic-bezier(0.22, 1, 0.36, 1)";
const NOOP_HANDLE: MotionHandle = { cancel: () => {} };

export function prefersReducedMotion(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false;
  try {
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  } catch {
    return false;
  }
}

function safeRevert(handle: { revert?: () => unknown } | null | undefined) {
  if (!handle || typeof handle.revert !== "function") return;
  try {
    handle.revert();
  } catch {
    // 动画已被取消或节点已卸载时忽略清理异常
  }
}

function clearMotionStyles(el: HTMLElement) {
  el.style.removeProperty("opacity");
  el.style.removeProperty("transform");
}

type EnterOptions = {
  /** 入场起点距离，单位 px；正数表示从下方升起，负数表示从上方落下 */
  y?: number;
  /** 传入后附带 scale 入场（起点缩放值） */
  scale?: number;
  duration?: number;
  delay?: number;
  onComplete?: () => void;
};

/** 单元素入场：优先走 WAAPI 路径，只动画 opacity 和 transform。 */
export function animateIn(el: HTMLElement | null | undefined, options: EnterOptions = {}): MotionHandle {
  if (!el) return NOOP_HANDLE;
  const { y = 6, scale, duration = MOTION.base, delay = 0, onComplete } = options;
  if (prefersReducedMotion()) {
    onComplete?.();
    return NOOP_HANDLE;
  }
  const fromTransform = `translate3d(0, ${y}px, 0)${scale != null ? ` scale(${scale})` : ""}`;
  const toTransform = `translate3d(0, 0, 0)${scale != null ? " scale(1)" : ""}`;
  let done = false;
  const anim = waapi.animate(el, {
    opacity: [0, 1],
    transform: [fromTransform, toTransform],
    duration,
    delay,
    ease: WAAPI_EASE,
    onComplete: () => {
      done = true;
      clearMotionStyles(el);
      onComplete?.();
    },
  });
  return {
    cancel: () => {
      if (done) return;
      safeRevert(anim);
    },
  };
}

type ExitOptions = {
  y?: number;
  duration?: number;
  onComplete?: () => void;
};

/** 单元素退场；完成回调里再卸载节点。 */
export function animateOut(el: HTMLElement | null | undefined, options: ExitOptions = {}): MotionHandle {
  const { y = -4, duration = MOTION.fast, onComplete } = options;
  if (!el || prefersReducedMotion()) {
    onComplete?.();
    return NOOP_HANDLE;
  }
  let done = false;
  const anim = waapi.animate(el, {
    opacity: [1, 0],
    transform: ["translate3d(0, 0, 0)", `translate3d(0, ${y}px, 0)`],
    duration,
    ease: WAAPI_EASE,
    onComplete: () => {
      done = true;
      onComplete?.();
    },
  });
  return {
    cancel: () => {
      if (done) return;
      safeRevert(anim);
    },
  };
}

type ListOptions = {
  y?: number;
  duration?: number;
  staggerMs?: number;
  max?: number;
};

/** 列表错峰入场：只动画前 N 项，通过 WAAPI delay 函数逐项错开。 */
export function animateListIn(
  targets: ArrayLike<HTMLElement> | null | undefined,
  options: ListOptions = {},
): MotionHandle {
  const all = targets ? Array.from(targets) : [];
  const list = all.slice(0, options.max ?? MOTION.listMax);
  if (!list.length || prefersReducedMotion()) return NOOP_HANDLE;
  const y = options.y ?? 8;
  const anim = waapi.animate(list, {
    opacity: [0, 1],
    transform: [`translate3d(0, ${y}px, 0)`, "translate3d(0, 0, 0)"],
    duration: options.duration ?? MOTION.listItem,
    delay: (_el, index) => index * (options.staggerMs ?? MOTION.listStagger),
    ease: WAAPI_EASE,
    onComplete: () => {
      list.forEach(clearMotionStyles);
    },
  });
  return {
    cancel: () => safeRevert(anim),
  };
}