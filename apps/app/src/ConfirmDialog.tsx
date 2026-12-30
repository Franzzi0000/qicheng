import { createPortal } from "react-dom";
import { useAndroidBack } from "./backNav";

export default function ConfirmDialog({
  title,
  message,
  confirmText,
  cancelText = "取消",
  busyText = "删除中…",
  busy,
  portal = false,
  onCancel,
  onConfirm,
}: {
  title: string;
  message: string;
  confirmText: string;
  cancelText?: string;
  busyText?: string;
  busy: boolean;
  /** 渲染到 body，避免被带 transform 的弹层限制定位或压住层级。 */
  portal?: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  useAndroidBack(() => {
    if (!busy) onCancel();
    return true;
  });

  const content = (
    <div
      className="dialog-overlay"
      onClick={(e) => {
        e.stopPropagation();
        if (!busy) onCancel();
      }}
    >
      <div className="dialog" onClick={(e) => e.stopPropagation()}>
        <h3>{title}</h3>
        <p className="dialog-message">{message}</p>
        <div className="dialog-actions">
          <button type="button" className="ghost" disabled={busy} onClick={onCancel}>
            {cancelText}
          </button>
          <button type="button" className="danger-solid" disabled={busy} onClick={onConfirm}>
            {busy ? busyText : confirmText}
          </button>
        </div>
      </div>
    </div>
  );
  return portal ? createPortal(content, document.body) : content;
}
