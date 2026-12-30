import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useAndroidBack } from "./backNav";
import ConfirmDialog from "./ConfirmDialog";
import { useWideSidebar } from "./useWideLayout";

type EditorPageGuardEntry = {
  requestClose: (after?: () => void) => void;
};

const editorPageStack: EditorPageGuardEntry[] = [];

/**
 * 侧栏等全局导航在切换前调用：若当前有打开的二级编辑页（尤其是还没保存的草稿），
 * 先走该页的未保存确认流程，确认关闭后再执行导航动作，避免宽屏侧栏可见时误点直接丢内容。
 */
export function guardEditorPages(action: () => void) {
  const top = editorPageStack[editorPageStack.length - 1];
  if (!top) {
    action();
    return;
  }
  top.requestClose(() => guardEditorPages(action));
}

type EditorPageShellProps = {
  title: string;
  backLabel: string;
  context?: string;
  dirty: boolean;
  blocked?: boolean;
  onClose: () => void;
  footerStart?: ReactNode;
  footerActions: ReactNode;
  /** 底栏左侧「取消」按钮文案；取消和返回键走同一套未保存确认。 */
  cancelLabel?: string;
  children: ReactNode;
};

/**
 * 内容编辑用二级页。
 * - 手机/窄屏：通过 portal 全屏覆盖整页，底部弹层保持挂载，返回后列表滚动位置与筛选条件不丢；
 * - 宽屏（存在左侧栏）：在主工作区内以覆盖层呈现，保留左侧栏可见可操作。
 */
export default function EditorPageShell({
  title,
  backLabel,
  context,
  dirty,
  blocked = false,
  onClose,
  footerStart,
  footerActions,
  cancelLabel = "取消",
  children,
}: EditorPageShellProps) {
  const inline = useWideSidebar();
  const [inlineHost, setInlineHost] = useState<HTMLElement | null>(null);
  const [discardOpen, setDiscardOpen] = useState(false);
  const layerRef = useRef<HTMLDivElement | null>(null);
  const pendingAfterRef = useRef<(() => void) | null>(null);
  const requestCloseRef = useRef<(after?: () => void) => void>(() => {});
  const guardEntryRef = useRef<EditorPageGuardEntry | null>(null);
  if (!guardEntryRef.current) {
    guardEntryRef.current = { requestClose: (after) => requestCloseRef.current(after) };
  }

  useEffect(() => {
    const entry = guardEntryRef.current;
    if (!entry) return;
    editorPageStack.push(entry);
    return () => {
      const idx = editorPageStack.lastIndexOf(entry);
      if (idx >= 0) editorPageStack.splice(idx, 1);
    };
  }, []);

  // 宽屏下把二级页挂到主区域（或全局灵感整页）本身，而不是留在列表面板内部：
  // 面板滚动容器、入场动画的 transform 都可能成为绝对定位包含块，导致页面高度塌成列表高度。
  useLayoutEffect(() => {
    if (!inline) {
      setInlineHost(null);
      return;
    }
    setInlineHost(document.querySelector<HTMLElement>(".ws-main, .global-insp-page"));
  }, [inline]);

  useEffect(() => {
    if (inline) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = prev;
    };
  }, [inline]);

  function removeGuardEntry() {
    const entry = guardEntryRef.current;
    if (!entry) return;
    const idx = editorPageStack.lastIndexOf(entry);
    if (idx >= 0) editorPageStack.splice(idx, 1);
  }

  function finishClose(after?: () => void) {
    // 先把自己从守卫栈里拿掉，后续 after 里若继续调用 guardEditorPages 不会再次命中自己
    removeGuardEntry();
    onClose();
    after?.();
  }

  function requestClose(after?: () => void) {
    if (blocked) return;
    if (dirty) {
      pendingAfterRef.current = after ?? null;
      setDiscardOpen(true);
      return;
    }
    finishClose(after);
  }
  requestCloseRef.current = requestClose;

  function resolveDiscard(confirm: boolean) {
    setDiscardOpen(false);
    const after = pendingAfterRef.current;
    pendingAfterRef.current = null;
    if (confirm) finishClose(after ?? undefined);
  }

  useAndroidBack(() => {
    if (blocked) return true;
    if (discardOpen) {
      resolveDiscard(false);
      return true;
    }
    requestClose();
    return true;
  });

  // 桌面 Esc 与返回键同义：有未保存内容先弹确认，不会直接关掉弹层导致丢字。
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.isComposing || e.keyCode === 229) return;
      const layers = document.querySelectorAll(".editor-page-layer");
      if (layers.length && layers[layers.length - 1] !== layerRef.current) return;
      e.preventDefault();
      if (discardOpen) {
        resolveDiscard(false);
        return;
      }
      requestClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dirty, blocked, discardOpen, onClose]);

  const content = (
    <div
      ref={layerRef}
      className={`editor-page-layer${inline ? " editor-page-layer-inline" : ""}`}
      role="dialog"
      aria-modal={inline ? undefined : true}
      aria-label={title}
      onClick={(e) => e.stopPropagation()}
    >
      <div className="editor-page">
        <header className="editor-page-head">
          <div className="editor-head-inner">
            <button
              type="button"
              className="editor-back-btn"
              disabled={blocked}
              onClick={() => requestClose()}
            >
              ← {backLabel}
            </button>
            <div className="editor-page-titles">
              <h1>{title}</h1>
              {context ? <p>{context}</p> : null}
            </div>
            <span className="editor-head-spacer" aria-hidden="true" />
          </div>
        </header>

        <div className="editor-page-body">
          <div className="editor-page-content">{children}</div>
        </div>

        <footer className="editor-page-foot">
          <div className="editor-foot-inner">
            <div className="editor-foot-start">{footerStart}</div>
            <div className="editor-foot-actions">
              <button
                type="button"
                className="ghost editor-cancel-btn"
                disabled={blocked}
                onClick={() => requestClose()}
              >
                {cancelLabel}
              </button>
              {footerActions}
            </div>
          </div>
        </footer>
      </div>

      {discardOpen ? (
        <ConfirmDialog
          title="放弃修改？"
          message="当前修改还没有保存，返回后会丢失。"
          confirmText="放弃修改"
          cancelText="继续编辑"
          portal
          busy={false}
          onCancel={() => resolveDiscard(false)}
          onConfirm={() => resolveDiscard(true)}
        />
      ) : null}
    </div>
  );

  if (!inline) return createPortal(content, document.body);
  return inlineHost ? createPortal(content, inlineHost) : null;
}