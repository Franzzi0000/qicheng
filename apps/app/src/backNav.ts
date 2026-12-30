import { useEffect, useRef } from "react";

export type AndroidBackHandler = () => boolean;

const handlers: AndroidBackHandler[] = [];
let bridgeInstalled = false;

function installBridge() {
  if (bridgeInstalled) return;
  bridgeInstalled = true;
  (window as unknown as { __nwHandleBack?: () => boolean }).__nwHandleBack = () => {
    for (let i = handlers.length - 1; i >= 0; i -= 1) {
      try {
        if (handlers[i]()) return true;
      } catch (err) {
        console.error("android back handler failed", err);
      }
    }
    return false;
  };
}

/**
 * 注册 Android 系统返回（手势 / 返回键）处理。
 * 返回 true 表示已消费该次返回（关闭弹层或返回上一页），返回 false 则交给系统退出应用。
 * 后挂载的处理器优先级更高（弹层 > 页面）。
 */
export function useAndroidBack(handler: AndroidBackHandler, enabled = true) {
  const handlerRef = useRef(handler);
  handlerRef.current = handler;

  useEffect(() => {
    if (!enabled) return;
    installBridge();
    const wrapped: AndroidBackHandler = () => handlerRef.current();
    handlers.push(wrapped);
    return () => {
      const idx = handlers.lastIndexOf(wrapped);
      if (idx >= 0) handlers.splice(idx, 1);
    };
  }, [enabled]);
}