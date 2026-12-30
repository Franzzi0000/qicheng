import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import type { Work } from "./db";

type CoverEditorDialogProps = {
  work: Work;
  tone: number;
  onClose: () => void;
  onSave: (coverImage: string) => Promise<void>;
};

const COVER_WIDTH = 600;
const COVER_HEIGHT = 800;
const MAX_FILE_BYTES = 25 * 1024 * 1024;

function loadImage(file: File): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const image = new Image();
    image.decoding = "async";
    image.onload = () => {
      URL.revokeObjectURL(url);
      resolve(image);
    };
    image.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("图片读取失败，请换一张图片重试。"));
    };
    image.src = url;
  });
}

/** 按 3:4 居中裁切并压缩成 600×800 的 JPEG，避免把原图直接塞进数据库与同步包。 */
async function compressCoverImage(file: File): Promise<string> {
  if (!file.type.startsWith("image/")) {
    throw new Error("请选择图片文件（JPG、PNG 或 WebP）。");
  }
  if (file.size > MAX_FILE_BYTES) {
    throw new Error("图片超过 25 MB，请换一张更小的图片。");
  }
  const image = await loadImage(file);
  const width = image.naturalWidth || image.width;
  const height = image.naturalHeight || image.height;
  if (!width || !height) {
    throw new Error("没有读取到有效的图片尺寸，请换一张图片重试。");
  }
  const targetRatio = COVER_WIDTH / COVER_HEIGHT;
  const sourceRatio = width / height;
  let sourceX = 0;
  let sourceY = 0;
  let sourceWidth = width;
  let sourceHeight = height;
  if (sourceRatio > targetRatio) {
    sourceWidth = height * targetRatio;
    sourceX = (width - sourceWidth) / 2;
  } else {
    sourceHeight = width / targetRatio;
    sourceY = (height - sourceHeight) / 2;
  }
  const canvas = document.createElement("canvas");
  canvas.width = COVER_WIDTH;
  canvas.height = COVER_HEIGHT;
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    throw new Error("当前环境无法处理图片，请稍后重试。");
  }
  ctx.fillStyle = "#efe9df";
  ctx.fillRect(0, 0, COVER_WIDTH, COVER_HEIGHT);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(image, sourceX, sourceY, sourceWidth, sourceHeight, 0, 0, COVER_WIDTH, COVER_HEIGHT);
  const dataUrl = canvas.toDataURL("image/jpeg", 0.84);
  if (!dataUrl.startsWith("data:image/jpeg;base64,") || dataUrl.length > 1_800_000) {
    throw new Error("图片压缩失败，请换一张图片重试。");
  }
  return dataUrl;
}

export default function CoverEditorDialog({
  work,
  tone,
  onClose,
  onSave,
}: CoverEditorDialogProps) {
  const [cover, setCover] = useState(work.coverImage);
  const [processing, setProcessing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  const busy = processing || saving;
  const changed = cover !== work.coverImage;
  const firstChar = Array.from(work.title.trim())[0] ?? "书";

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.isComposing || e.keyCode === 229 || busy) return;
      e.preventDefault();
      onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [busy, onClose]);

  async function handleFile(file: File | undefined) {
    if (!file || busy) return;
    setError("");
    setProcessing(true);
    try {
      const compressed = await compressCoverImage(file);
      setCover(compressed);
    } catch (err) {
      setError(err instanceof Error ? err.message : "图片处理失败，请换一张图片重试。");
    } finally {
      setProcessing(false);
    }
  }

  async function handleSave() {
    if (busy || !changed) return;
    setSaving(true);
    setError("");
    try {
      await onSave(cover);
      onClose();
    } catch (err) {
      console.error("save cover failed", err);
      setError("封面保存失败，请重试。");
      setSaving(false);
    }
  }

  return createPortal(
    <div className="dialog-overlay cover-dialog-overlay" onClick={busy ? undefined : onClose}>
      <div
        className="dialog cover-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="cover-dialog-title"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="cover-dialog-head">
          <h3 id="cover-dialog-title">更换封面</h3>
          <p>《{work.title}》的封面会保存在本机，并随备份与局域网同步一起带走。</p>
        </div>
        <div className="cover-dialog-body">
          <div className="cover-edit-preview" aria-label="封面预览">
            <div
              className={`cover cover-lg cover-preview${cover ? " has-image" : ""}`}
              data-tone={tone}
            >
              {cover ? (
                <img src={cover} alt="" draggable={false} />
              ) : (
                <span>{firstChar}</span>
              )}
            </div>
          </div>
          <div className="cover-dialog-side">
            <div className="cover-dialog-copy">
              <p className="cover-dialog-lead">
                {cover ? "当前使用自定义封面" : "当前使用默认封面"}
              </p>
              <p className="cover-dialog-tip">
                支持 JPG、PNG、WebP 图片。选择后会自动按 3:4 居中裁切并压缩保存，原图不会被修改。
              </p>
            </div>
            <div className="cover-dialog-buttons">
              <label className={`wc-btn cover-pick-btn${busy ? " disabled" : ""}`}>
                <input
                  type="file"
                  accept="image/*"
                  disabled={busy}
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    e.currentTarget.value = "";
                    void handleFile(file);
                  }}
                />
                <span>{processing ? "正在处理图片…" : cover ? "重新选择图片" : "选择图片"}</span>
              </label>
              {cover ? (
                <button
                  type="button"
                  className="wc-btn"
                  disabled={busy}
                  onClick={() => {
                    setCover("");
                    setError("");
                  }}
                >
                  恢复默认封面
                </button>
              ) : null}
            </div>
          </div>
        </div>
        {error ? (
          <p className="asset-error cover-dialog-error" role="alert">
            {error}
          </p>
        ) : null}
        <div className="dialog-actions">
          <button type="button" className="ghost" disabled={busy} onClick={onClose}>
            取消
          </button>
          <button
            type="button"
            className="primary"
            disabled={busy || !changed}
            onClick={() => void handleSave()}
          >
            {saving ? "保存中…" : "保存封面"}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}